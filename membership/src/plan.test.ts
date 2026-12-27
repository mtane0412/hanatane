/**
 * 同期内容の判定（planMemberSync）のテスト
 *
 * 1人分の「連携情報・Ghost の状態・Twitch と Discord の一覧」を渡し、何を変更すると判定するかを検証する。
 */
import { describe, expect, it } from "vitest";
import {
	type GhostMember,
	type MemberLink,
	planMemberSync,
	type SyncSnapshot,
} from "./plan";

const COFFEE_TIER_ID = "tier-coffee";
const GENAI_TIER_ID = "tier-genai";
const TWITCH_USER_ID = "twitch-山田";
const DISCORD_USER_ID = "discord-山田";

/** テストの現在時刻。期限はここから7日後になる */
const NOW = new Date("2027-01-01T00:00:00.000Z");
const SEVEN_DAYS_LATER = new Date("2027-01-08T00:00:00.000Z");

/** 山田さんの連携情報（既定: Twitch と Discord を連携済みで、同期による付与はまだ無い） */
const createLink = (overrides: Partial<MemberLink> = {}): MemberLink => ({
	ghostMemberId: "ghost-山田",
	twitchUserId: TWITCH_USER_ID,
	discordUserId: DISCORD_USER_ID,
	grantExpiresAt: null,
	pendingGrantExpiresAt: null,
	...overrides,
});

const freeMember: GhostMember = { status: "free", tiers: [], paidTierIds: [] };

/** Coffee Supporter を無償付与されているメンバー */
const createCompedMember = (expiresAt: Date | null): GhostMember => ({
	status: "comped",
	tiers: [{ id: COFFEE_TIER_ID, expiresAt }],
	paidTierIds: [],
});

/** 各サービスから取得した一覧（既定: Twitch サブスク中、Discord に参加中でロールは無い） */
const createSnapshot = (
	overrides: Partial<SyncSnapshot> = {},
): SyncSnapshot => ({
	twitchSubscriberIds: new Set([TWITCH_USER_ID]),
	discordRoleByUserId: new Map([[DISCORD_USER_ID, false]]),
	...overrides,
});

const plan = (
	link: MemberLink,
	member: GhostMember | null,
	snapshot = createSnapshot(),
) =>
	planMemberSync({
		link,
		member,
		snapshot,
		coffeeTierId: COFFEE_TIER_ID,
		now: NOW,
	});

const notSubscribed = createSnapshot({ twitchSubscriberIds: new Set() });
const twitchUnavailable = createSnapshot({ twitchSubscriberIds: null });

describe("Twitch サブスク中の人への付与", () => {
	it("無料メンバーには Coffee Supporter を7日の期限付きで付与する", () => {
		expect(plan(createLink(), freeMember).ghost).toEqual({
			kind: "grant",
			tiers: [{ id: COFFEE_TIER_ID, expiresAt: SEVEN_DAYS_LATER }],
			currentExpiresAt: null,
			grantExpiresAt: SEVEN_DAYS_LATER,
		});
	});

	it("期限はミリ秒を切り捨てる（Ghost の DB は秒までしか保存しないため）", () => {
		const result = planMemberSync({
			link: createLink(),
			member: freeMember,
			snapshot: createSnapshot(),
			coffeeTierId: COFFEE_TIER_ID,
			now: new Date("2027-01-01T00:00:00.789Z"),
		});
		expect(result.ghost).toMatchObject({ grantExpiresAt: SEVEN_DAYS_LATER });
	});

	it("残りが6日を切ったら期限を延長する", () => {
		const expiresAt = new Date("2027-01-06T23:59:59.000Z");
		expect(
			plan(
				createLink({ grantExpiresAt: expiresAt }),
				createCompedMember(expiresAt),
			).ghost,
		).toEqual({
			kind: "extend",
			tiers: [{ id: COFFEE_TIER_ID, expiresAt: SEVEN_DAYS_LATER }],
			currentExpiresAt: expiresAt,
			grantExpiresAt: SEVEN_DAYS_LATER,
		});
	});

	it("残りが6日以上あれば何もしない（毎時の更新を避ける）", () => {
		const expiresAt = new Date("2027-01-07T00:00:00.000Z");
		expect(
			plan(
				createLink({ grantExpiresAt: expiresAt }),
				createCompedMember(expiresAt),
			).ghost,
		).toEqual({ kind: "none" });
	});

	it("前回の延長が Ghost に届いていなければ、もう一度延長する", () => {
		// 1月8日への延長を始めたが、Ghost 側は適用済みの期限（1月3日）のまま
		const appliedExpiresAt = new Date("2027-01-03T00:00:00.000Z");
		const result = plan(
			createLink({
				grantExpiresAt: appliedExpiresAt,
				pendingGrantExpiresAt: SEVEN_DAYS_LATER,
			}),
			createCompedMember(appliedExpiresAt),
		);
		expect(result.ghost).toMatchObject({ kind: "extend" });
	});

	it("Ghost への付与後に記録の確定だけ失敗していても、同期の付与として扱う", () => {
		const link = createLink({ pendingGrantExpiresAt: SEVEN_DAYS_LATER });
		const member = createCompedMember(SEVEN_DAYS_LATER);
		expect(plan(link, member).ghost).toEqual({ kind: "none" });
		expect(plan(link, member, notSubscribed).ghost).toMatchObject({
			kind: "revoke",
		});
	});

	it("手動で無償付与した人は変更しない", () => {
		expect(plan(createLink(), createCompedMember(null)).ghost).toEqual({
			kind: "none",
		});
	});

	it("Ghost のギフトを使っている人は変更しない", () => {
		const giftMember: GhostMember = {
			...createCompedMember(new Date("2027-01-02T00:00:00.000Z")),
			status: "gift",
		};
		expect(plan(createLink(), giftMember).ghost).toEqual({ kind: "none" });
	});
});

describe("サブスクが終わった人の解除", () => {
	it("同期が付与した分はすぐに解除する", () => {
		expect(
			plan(
				createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
				createCompedMember(SEVEN_DAYS_LATER),
				notSubscribed,
			).ghost,
		).toEqual({ kind: "revoke", tiers: [] });
	});

	it("解除するときも、ほかのティアは残す", () => {
		const member: GhostMember = {
			status: "comped",
			tiers: [
				{ id: COFFEE_TIER_ID, expiresAt: SEVEN_DAYS_LATER },
				{ id: GENAI_TIER_ID, expiresAt: null },
			],
			paidTierIds: [],
		};
		const result = plan(
			createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
			member,
			createSnapshot({
				twitchSubscriberIds: new Set(),
				discordRoleByUserId: new Map([[DISCORD_USER_ID, true]]),
			}),
		);
		expect(result.ghost).toMatchObject({
			kind: "revoke",
			tiers: [{ id: GENAI_TIER_ID, expiresAt: null }],
		});
		// ほかのティアが残るので、Discord のロールも外さない
		expect(result.discord).toEqual({ kind: "none" });
	});

	it("手動で無償付与した人は解除しない", () => {
		expect(
			plan(createLink(), createCompedMember(null), notSubscribed).ghost,
		).toEqual({ kind: "none" });
	});

	it("同期が付与した後に手動で無期限へ変えた人は、解除せずに記録だけ消す", () => {
		expect(
			plan(
				createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
				createCompedMember(null),
				notSubscribed,
			).ghost,
		).toEqual({ kind: "release" });
	});

	it.each([
		["短縮", new Date("2027-01-05T00:00:00.000Z")],
		["延長", new Date("2027-02-01T00:00:00.000Z")],
	])(
		"同期が付与した後に手動で期限を%sした人は、解除せずに記録だけ消す",
		(_, expiresAt) => {
			expect(
				plan(
					createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
					createCompedMember(expiresAt),
					notSubscribed,
				).ghost,
			).toEqual({ kind: "release" });
		},
	);

	it("すでに無料へ戻っている人は、付与の記録だけ消す", () => {
		expect(
			plan(
				createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
				freeMember,
				notSubscribed,
			).ghost,
		).toEqual({ kind: "release" });
	});

	it("Twitch の連携を外した人は、Twitch の一覧が無くても解除する", () => {
		expect(
			plan(
				createLink({ twitchUserId: null, grantExpiresAt: SEVEN_DAYS_LATER }),
				createCompedMember(SEVEN_DAYS_LATER),
				twitchUnavailable,
			).ghost,
		).toMatchObject({ kind: "revoke" });
	});
});

describe("Twitch の一覧を取得できなかったとき", () => {
	it("付与中の人を解除も延長もしない", () => {
		const expiresAt = new Date("2027-01-02T00:00:00.000Z");
		expect(
			plan(
				createLink({ grantExpiresAt: expiresAt }),
				createCompedMember(expiresAt),
				twitchUnavailable,
			).ghost,
		).toEqual({ kind: "none" });
	});

	it("無料メンバーに付与しない", () => {
		expect(plan(createLink(), freeMember, twitchUnavailable).ghost).toEqual({
			kind: "none",
		});
	});
});

describe("Stripe で支払い中の人", () => {
	const paidWithLeftoverExpiry: GhostMember = {
		status: "paid",
		tiers: [{ id: COFFEE_TIER_ID, expiresAt: SEVEN_DAYS_LATER }],
		paidTierIds: [COFFEE_TIER_ID],
	};

	it("付与中に同じティアへ有料登録した人は、残った期限を消す", () => {
		expect(
			plan(
				createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
				paidWithLeftoverExpiry,
				twitchUnavailable,
			).ghost,
		).toEqual({
			kind: "clear-expiry",
			tiers: [{ id: COFFEE_TIER_ID, expiresAt: null }],
		});
	});

	it("手動で変えた期限は、有料になっていても消さない", () => {
		const link = createLink({
			grantExpiresAt: new Date("2027-01-05T00:00:00.000Z"),
		});
		expect(plan(link, paidWithLeftoverExpiry).ghost).toEqual({
			kind: "release",
		});
	});

	it("付与中に別のティアへ有料登録した人は、Coffee Supporter を期限で失効させる", () => {
		const member: GhostMember = {
			status: "paid",
			tiers: [
				{ id: COFFEE_TIER_ID, expiresAt: SEVEN_DAYS_LATER },
				{ id: GENAI_TIER_ID, expiresAt: null },
			],
			paidTierIds: [GENAI_TIER_ID],
		};
		expect(
			plan(createLink({ grantExpiresAt: SEVEN_DAYS_LATER }), member).ghost,
		).toEqual({ kind: "release" });
	});

	it("最初から有料の人は、サブスクの有無にかかわらず変更しない", () => {
		const member: GhostMember = {
			status: "paid",
			tiers: [{ id: COFFEE_TIER_ID, expiresAt: null }],
			paidTierIds: [COFFEE_TIER_ID],
		};
		expect(plan(createLink(), member).ghost).toEqual({ kind: "none" });
		expect(plan(createLink(), member, notSubscribed).ghost).toEqual({
			kind: "none",
		});
	});
});

describe("Discord の Ghost Subscriber ロール", () => {
	const withRole = new Map([[DISCORD_USER_ID, true]]);

	it("今回の同期で付与される人にはロールも付ける", () => {
		expect(plan(createLink(), freeMember).discord).toEqual({
			kind: "add-role",
			userId: DISCORD_USER_ID,
		});
	});

	it("今回の同期で解除される人からはロールも外す", () => {
		const result = plan(
			createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
			createCompedMember(SEVEN_DAYS_LATER),
			createSnapshot({
				twitchSubscriberIds: new Set(),
				discordRoleByUserId: withRole,
			}),
		);
		expect(result.discord).toEqual({
			kind: "remove-role",
			userId: DISCORD_USER_ID,
		});
	});

	it.each(["paid", "comped", "gift"] as const)(
		"Twitch を連携していなくても、Ghost の状態が %s ならロールを付ける",
		(status) => {
			const member: GhostMember = {
				status,
				tiers: [{ id: COFFEE_TIER_ID, expiresAt: null }],
				paidTierIds: status === "paid" ? [COFFEE_TIER_ID] : [],
			};
			expect(plan(createLink({ twitchUserId: null }), member).discord).toEqual({
				kind: "add-role",
				userId: DISCORD_USER_ID,
			});
		},
	);

	it("すでに正しい状態なら何もしない", () => {
		expect(
			plan(
				createLink(),
				createCompedMember(null),
				createSnapshot({ discordRoleByUserId: withRole }),
			).discord,
		).toEqual({ kind: "none" });
		expect(plan(createLink(), freeMember, notSubscribed).discord).toEqual({
			kind: "none",
		});
	});

	it("サーバーにいない人・Discord 未連携の人・一覧を取得できなかったときは何もしない", () => {
		const member = createCompedMember(null);
		expect(
			plan(
				createLink(),
				member,
				createSnapshot({ discordRoleByUserId: new Map() }),
			).discord,
		).toEqual({ kind: "none" });
		expect(plan(createLink({ discordUserId: null }), member).discord).toEqual({
			kind: "none",
		});
		expect(
			plan(createLink(), member, createSnapshot({ discordRoleByUserId: null }))
				.discord,
		).toEqual({ kind: "none" });
	});
});

describe("Ghost のメンバーが削除されていたとき", () => {
	it("ロールを外し、連携情報を削除する", () => {
		expect(
			plan(
				createLink({ grantExpiresAt: SEVEN_DAYS_LATER }),
				null,
				createSnapshot({
					discordRoleByUserId: new Map([[DISCORD_USER_ID, true]]),
				}),
			),
		).toEqual({
			ghost: { kind: "delete-link" },
			discord: { kind: "remove-role", userId: DISCORD_USER_ID },
		});
	});

	it("Discord の一覧を取得できなければ、ロールを外せるまで連携情報を残す", () => {
		expect(
			plan(createLink(), null, createSnapshot({ discordRoleByUserId: null })),
		).toEqual({ ghost: { kind: "none" }, discord: { kind: "none" } });
	});
});
