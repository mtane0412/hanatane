/**
 * 会員1人分の同期内容を判定する
 *
 * 連携情報と、Ghost・Twitch・Discord から取得した現在の状態を受け取り、何を変更すべきかを返す。
 * 通信も保存もしない純粋な関数で、実際の変更は呼び出し側が行う。
 *
 * 判定の方針:
 * - Twitch サブスク中の人に、Ghost の Coffee Supporter を期限付きで無償付与する
 * - 変更するのは同期が付与した分だけ。Stripe の支払い・手動の無償付与・Ghost のギフトには触れない
 * - サブスクが終わったらすぐ解除する。期限は、同期が止まったときに付与が残り続けないための保険である
 * - 一覧を取得できなかったサービスについては「対象者がいない」とみなさず、何も変更しない
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 付与・延長するときの期限までの長さ */
const GRANT_DURATION_MS = 7 * DAY_MS;

/** 残りがこれより短くなったら延長する（同期のたびに Ghost を更新しないための間隔） */
const EXTEND_THRESHOLD_MS = 6 * DAY_MS;

/** Ghost メンバーと外部アカウントの連携情報 */
export interface MemberLink {
	ghostMemberId: string;
	twitchUserId: string | null;
	discordUserId: string | null;
	/** 同期が付与し、Ghost への適用を確認した Coffee Supporter の期限。無ければ null */
	grantExpiresAt: Date | null;
	/** Ghost への適用を始めたが、まだ確認できていない期限。無ければ null */
	pendingGrantExpiresAt: Date | null;
}

/** メンバーに付いている Ghost のティア */
export interface MemberTier {
	id: string;
	/** 無償付与の期限。無期限または有料なら null */
	expiresAt: Date | null;
}

export interface GhostMember {
	status: "free" | "paid" | "comped" | "gift";
	tiers: MemberTier[];
	/** Stripe の有効なサブスクリプションがあるティアの ID */
	paidTierIds: string[];
}

/** 同期の開始時に外部サービスから取得した一覧。取得できなかったものは null にする */
export interface SyncSnapshot {
	/** Twitch サブスク中の全ユーザーの ID（途中までしか取得できなかった場合も null にする） */
	twitchSubscriberIds: ReadonlySet<string> | null;
	/** Discord サーバーの全参加者の ID と、Ghost Subscriber ロールの有無 */
	discordRoleByUserId: ReadonlyMap<string, boolean> | null;
}

/**
 * Ghost と付与の記録に対する変更
 *
 * `tiers` は変更後の全ティアで、Ghost の更新 API にそのまま渡す（API は渡したティアで全体を置き換えるため）。
 *
 * 注意: `grant` / `extend` は、期限を適用待ちとして記録し、Ghost を更新してから確定すること。
 * 先に記録しないと、途中で失敗したときに同期の付与を手動の付与と見分けられなくなる。
 * `revoke` / `clear-expiry` は、Ghost の更新に成功してから記録を消すこと（失敗したら次の同期でやり直すため）。
 */
export type GhostAction =
	| { kind: "none" }
	| {
			kind: "grant" | "extend";
			tiers: MemberTier[];
			/** 今 Ghost に付いている期限（新しく付与する場合は null） */
			currentExpiresAt: Date | null;
			grantExpiresAt: Date;
	  }
	| {
			kind: "revoke" | "clear-expiry";
			tiers: MemberTier[];
	  }
	/** Ghost は変更せず、付与の記録だけを消す */
	| { kind: "release" }
	/** Ghost のメンバーが削除済みのため、連携情報を消す（Discord の変更に成功した後に行うこと） */
	| { kind: "delete-link" };

export type DiscordAction =
	| { kind: "none" }
	| { kind: "add-role" | "remove-role"; userId: string };

export interface MemberSyncPlan {
	ghost: GhostAction;
	discord: DiscordAction;
}

interface PlanInput {
	link: MemberLink;
	/** Ghost に存在しない場合は null（取得に失敗した場合は、判定を呼ばずに同期を中止すること） */
	member: GhostMember | null;
	snapshot: SyncSnapshot;
	coffeeTierId: string;
	now: Date;
}

/** 会員1人分の Ghost と Discord の変更内容を判定する */
export function planMemberSync(input: PlanInput): MemberSyncPlan {
	const { link, member, snapshot } = input;

	if (!member) {
		// 先に連携情報を消すと、ロールを外す相手が分からなくなる
		const canCleanUpDiscord =
			link.discordUserId === null || snapshot.discordRoleByUserId !== null;
		return {
			ghost: { kind: canCleanUpDiscord ? "delete-link" : "none" },
			discord: planDiscord(link, snapshot, false),
		};
	}

	const ghost = planGhost(input, member);
	return {
		ghost,
		discord: planDiscord(link, snapshot, isSupporterAfter(ghost, member)),
	};
}

function planGhost(
	{ link, snapshot, coffeeTierId, now }: PlanInput,
	member: GhostMember,
): GhostAction {
	const hasGrantRecord =
		link.grantExpiresAt !== null || link.pendingGrantExpiresAt !== null;
	const releaseIfRecorded: GhostAction = {
		kind: hasGrantRecord ? "release" : "none",
	};
	const coffeeTier = member.tiers.find((tier) => tier.id === coffeeTierId);
	const otherTiers = member.tiers.filter((tier) => tier.id !== coffeeTierId);

	switch (member.status) {
		case "gift":
			return releaseIfRecorded;

		case "paid":
			// 付与中に同じティアへ有料登録すると、Ghost は無償付与の期限をティアに残す。
			// 放置すると期限切れの処理で支払い中のティアが外れるため、期限を消す
			if (
				coffeeTier &&
				isGrantedBySync(link, coffeeTier) &&
				member.paidTierIds.includes(coffeeTierId)
			) {
				return {
					kind: "clear-expiry",
					tiers: [...otherTiers, { id: coffeeTierId, expiresAt: null }],
				};
			}
			return releaseIfRecorded;

		case "comped": {
			if (!coffeeTier || !isGrantedBySync(link, coffeeTier)) {
				return releaseIfRecorded;
			}
			const subscribed = isTwitchSubscriber(link, snapshot);
			if (subscribed === null) return { kind: "none" };
			if (!subscribed) {
				return { kind: "revoke", tiers: otherTiers };
			}
			const remainingMs =
				(coffeeTier.expiresAt?.getTime() ?? 0) - now.getTime();
			return remainingMs < EXTEND_THRESHOLD_MS
				? createGrant("extend", otherTiers, coffeeTier, now)
				: { kind: "none" };
		}

		case "free": {
			const subscribed = isTwitchSubscriber(link, snapshot);
			if (subscribed === null) return { kind: "none" };
			return subscribed
				? createGrant(
						"grant",
						otherTiers,
						{ id: coffeeTierId, expiresAt: null },
						now,
					)
				: releaseIfRecorded;
		}

		default: {
			const _exhaustive: never = member.status;
			throw new Error(`未知の Ghost メンバー状態です: ${_exhaustive}`);
		}
	}
}

/**
 * Ghost に付いている Coffee Supporter が、同期の付与したものかを判定する
 *
 * 同期による付与なら、Ghost の期限は適用済みか適用待ちの記録と一致する。
 * どちらとも違う期限や無期限は、手動の変更とみなす。
 */
function isGrantedBySync(link: MemberLink, coffeeTier: MemberTier): boolean {
	const expiresAtMs = coffeeTier.expiresAt?.getTime();
	return (
		expiresAtMs !== undefined &&
		(expiresAtMs === link.grantExpiresAt?.getTime() ||
			expiresAtMs === link.pendingGrantExpiresAt?.getTime())
	);
}

/** サブスク中かどうか。一覧を取得できず判断できない場合は null を返す */
function isTwitchSubscriber(
	link: MemberLink,
	snapshot: SyncSnapshot,
): boolean | null {
	if (link.twitchUserId === null) return false;
	return snapshot.twitchSubscriberIds?.has(link.twitchUserId) ?? null;
}

function createGrant(
	kind: "grant" | "extend",
	otherTiers: MemberTier[],
	coffeeTier: MemberTier,
	now: Date,
): GhostAction {
	const grantExpiresAt = new Date(now.getTime() + GRANT_DURATION_MS);
	// Ghost の DB は秒までしか保存しないため、記録と比べられるように揃える
	grantExpiresAt.setUTCMilliseconds(0);
	return {
		kind,
		tiers: [...otherTiers, { id: coffeeTier.id, expiresAt: grantExpiresAt }],
		currentExpiresAt: coffeeTier.expiresAt,
		grantExpiresAt,
	};
}

/** Ghost の変更を適用した後に、有料・無償付与・ギフトのいずれかであるか */
function isSupporterAfter(action: GhostAction, member: GhostMember): boolean {
	if (action.kind === "grant") return true;
	if (action.kind === "revoke") return action.tiers.length > 0;
	return member.status !== "free";
}

function planDiscord(
	link: MemberLink,
	snapshot: SyncSnapshot,
	shouldHaveRole: boolean,
): DiscordAction {
	if (link.discordUserId === null) return { kind: "none" };
	const hasRole = snapshot.discordRoleByUserId?.get(link.discordUserId);
	// undefined は、一覧を取得できなかったか、サーバーに参加していない場合
	if (hasRole === undefined || hasRole === shouldHaveRole) {
		return { kind: "none" };
	}
	return {
		kind: shouldHaveRole ? "add-role" : "remove-role",
		userId: link.discordUserId,
	};
}
