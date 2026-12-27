/**
 * 会員の状態を取得し、plan.ts の判定結果を Ghost・Discord・D1 に適用する
 *
 * - `syncAll`: 定期実行。一覧をまとめて取得して判定し、変更が要る人だけを1人ずつ処理する
 * - `syncMember`: 連携・解除の直後に、その1人だけを処理する
 *
 * 適用は、必ず会員ごとの排他（RunExclusive）の中で、連携情報と Ghost・Discord の状態を取得し直して判定してから行う。
 * 一覧の取得から適用までの間に、本人の解除や管理者の変更があり得るためである。
 */
import type { D1Database } from "@cloudflare/workers-types";
import {
	createDiscordClient,
	type DiscordClient,
	type DiscordConfig,
} from "./discord";
import type { RunExclusive } from "./exclusive";
import { createGhostClient, type GhostClient, type GhostConfig } from "./ghost";
import type { Fetch } from "./http";
import { createLinkStore, type LinkStore } from "./link-store";
import {
	type GhostMember,
	type MemberLink,
	type MemberSyncPlan,
	planMemberSync,
	type SyncSnapshot,
} from "./plan";
import {
	createTwitchBroadcaster,
	type TwitchBroadcasterConfig,
} from "./twitch-broadcaster";

export interface SyncConfig
	extends GhostConfig,
		DiscordConfig,
		TwitchBroadcasterConfig {
	/** `apply` なら変更を適用し、`log` なら変更内容をログに出すだけにする */
	SYNC_MODE: string;
	/** Coffee Supporter のティア ID */
	GHOST_COFFEE_TIER_ID: string;
}

export interface Sync {
	/** 1件でも失敗したら、残りを処理し終えてからエラーにする（定期実行を失敗として記録するため） */
	syncAll(): Promise<void>;
	syncMember(ghostMemberId: string): Promise<void>;
}

export function createSync({
	config,
	db,
	fetch,
	runExclusive,
}: {
	config: SyncConfig;
	db: D1Database;
	fetch: Fetch;
	runExclusive: RunExclusive;
}): Sync {
	const mode = config.SYNC_MODE;
	if (mode !== "log" && mode !== "apply") {
		throw new Error(`SYNC_MODE は log か apply にしてください: ${mode}`);
	}
	const store = createLinkStore(db);
	const ghost = createGhostClient(config, fetch);
	const discord = createDiscordClient(config, fetch);
	const twitch = createTwitchBroadcaster({ config, db, fetch, runExclusive });

	const plan = (
		link: MemberLink,
		member: GhostMember | null,
		snapshot: SyncSnapshot,
	) =>
		planMemberSync({
			link,
			member,
			snapshot,
			coffeeTierId: config.GHOST_COFFEE_TIER_ID,
			now: new Date(),
		});

	/** 会員ごとの排他の中で呼ぶこと */
	const syncLatest = async (
		ghostMemberId: string,
		getSnapshot: (link: MemberLink) => Promise<SyncSnapshot>,
	) => {
		const link = await store.find(ghostMemberId);
		if (!link) return;
		// Ghost の状態は、更新の直前に取得する
		const snapshot = await getSnapshot(link);
		const member = await ghost.findMember(ghostMemberId);
		const memberPlan = plan(link, member, snapshot);
		if (!hasChange(memberPlan)) return;
		if (mode === "apply") {
			await applyPlan({ store, ghost, discord }, ghostMemberId, memberPlan);
		}
		console.log({
			message: "会員の同期",
			mode,
			memberId: ghostMemberId,
			ghost: memberPlan.ghost.kind,
			discord: memberPlan.discord.kind,
		});
	};

	return {
		async syncAll() {
			const failures = createFailureCollector();
			const links = await store.list();
			const [twitchSubscriberIds, discordRoleByUserId, members] =
				await Promise.all([
					failures.catch("Twitch のサブスク一覧", twitch.listSubscriberIds()),
					failures.catch("Discord の参加者一覧", discord.listRoles()),
					ghost.listMembers(links.map((link) => link.ghostMemberId)),
				]);
			const snapshot: SyncSnapshot = {
				twitchSubscriberIds,
				discordRoleByUserId,
			};

			const targets = links.filter((link) =>
				hasChange(
					plan(link, members.get(link.ghostMemberId) ?? null, snapshot),
				),
			);
			for (const { ghostMemberId } of targets) {
				await failures.catch(
					`会員 ${ghostMemberId} の同期`,
					runExclusive(ghostMemberId, () =>
						syncLatest(ghostMemberId, async (link) => ({
							twitchSubscriberIds,
							// 順番を待つ間に、連携直後の同期がロールを変えていることがある
							discordRoleByUserId:
								discordRoleByUserId && link.discordUserId
									? await discord.findRole(link.discordUserId)
									: null,
						})),
					),
				);
			}
			console.log({
				message: "定期同期が終わりました",
				mode,
				links: links.length,
				twitchSubscribers: twitchSubscriberIds?.size ?? null,
				discordMembers: discordRoleByUserId?.size ?? null,
				targets: targets.length,
				failures: failures.count(),
			});
			failures.throwIfAny();
		},

		async syncMember(ghostMemberId) {
			await runExclusive(ghostMemberId, async () => {
				const failures = createFailureCollector();
				await syncLatest(ghostMemberId, async (link) => {
					const [twitchSubscriberIds, discordRoleByUserId] = await Promise.all([
						link.twitchUserId &&
							failures.catch(
								"Twitch のサブスク状態",
								twitch.findSubscriberId(link.twitchUserId),
							),
						link.discordUserId &&
							failures.catch(
								"Discord の参加状態",
								discord.findRole(link.discordUserId),
							),
					]);
					return {
						twitchSubscriberIds: twitchSubscriberIds || null,
						discordRoleByUserId: discordRoleByUserId || null,
					};
				});
				failures.throwIfAny();
			});
		},
	};
}

function hasChange(plan: MemberSyncPlan): boolean {
	return plan.ghost.kind !== "none" || plan.discord.kind !== "none";
}

/** 変更を適用する。順番の理由は plan.ts の GhostAction を参照 */
async function applyPlan(
	services: { store: LinkStore; ghost: GhostClient; discord: DiscordClient },
	ghostMemberId: string,
	plan: MemberSyncPlan,
): Promise<void> {
	const { store, ghost, discord } = services;
	const action = plan.ghost;
	switch (action.kind) {
		case "grant":
		case "extend":
			await store.beginGrant(ghostMemberId, {
				current: action.currentExpiresAt,
				next: action.grantExpiresAt,
			});
			await ghost.updateTiers(ghostMemberId, action.tiers);
			await store.confirmGrant(ghostMemberId, action.grantExpiresAt);
			break;
		case "revoke":
		case "clear-expiry":
			await ghost.updateTiers(ghostMemberId, action.tiers);
			await store.clearGrant(ghostMemberId);
			break;
		case "release":
			await store.clearGrant(ghostMemberId);
			break;
	}

	if (plan.discord.kind === "add-role") {
		await discord.addRole(plan.discord.userId);
	} else if (plan.discord.kind === "remove-role") {
		await discord.removeRole(plan.discord.userId);
	}

	// 先に消すと、ロールを外せなかったときに相手が分からなくなる
	if (action.kind === "delete-link") await store.deleteLink(ghostMemberId);
}

/** 失敗を記録して null を返し、ほかの処理を続けられるようにする */
function createFailureCollector() {
	const failed: string[] = [];
	return {
		async catch<T>(label: string, promise: Promise<T>): Promise<T | null> {
			try {
				return await promise;
			} catch (error) {
				failed.push(label);
				console.error(`${label}に失敗しました`, error);
				return null;
			}
		},
		count: () => failed.length,
		throwIfAny() {
			if (failed.length > 0) {
				throw new Error(`同期の一部に失敗しました: ${failed.join("、")}`);
			}
		},
	};
}
