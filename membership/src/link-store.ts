/**
 * 連携情報を Cloudflare D1 に保存する
 *
 * member_links テーブル（migrations/）への読み書きは、すべてこのモジュールを通す。
 */
import type { D1Database } from "@cloudflare/workers-types";
import type { MemberLink } from "./plan";

export type Provider = "twitch" | "discord";

/**
 * 連携の結果
 *
 * - `linked`: 連携した（同じアカウントを連携済みの場合を含む）
 * - `used-by-another-member`: そのアカウントは、ほかの Ghost メンバーが連携している
 * - `another-account-linked`: このメンバーは別のアカウントを連携している。
 *   古い Discord アカウントにロールが残るのを防ぐため、自動では置き換えない
 */
export type LinkResult =
	| "linked"
	| "used-by-another-member"
	| "another-account-linked";

export interface LinkStore {
	list(): Promise<MemberLink[]>;
	linkAccount(
		ghostMemberId: string,
		provider: Provider,
		accountId: string,
	): Promise<LinkResult>;
	/** 連携を外す。付与の記録は、次の同期で Ghost の付与を解除するために残す */
	unlinkAccount(ghostMemberId: string, provider: Provider): Promise<void>;
	/** 同期が付与した期限を記録する。null を渡すと記録を消す */
	saveGrant(ghostMemberId: string, expiresAt: Date | null): Promise<void>;
	deleteLink(ghostMemberId: string): Promise<void>;
}

interface MemberLinkRow {
	ghost_member_id: string;
	twitch_user_id: string | null;
	discord_user_id: string | null;
	grant_expires_at: string | null;
}

/** SQL に埋め込む列名。値は固定で、外部の入力は入らない */
const ACCOUNT_COLUMNS = {
	twitch: "twitch_user_id",
	discord: "discord_user_id",
} as const satisfies Record<Provider, keyof MemberLinkRow>;

export function createLinkStore(db: D1Database): LinkStore {
	return {
		async list() {
			const { results } = await db
				.prepare(
					`SELECT ghost_member_id, twitch_user_id, discord_user_id, grant_expires_at
					 FROM member_links ORDER BY ghost_member_id`,
				)
				.all<MemberLinkRow>();
			return results.map((row) => ({
				ghostMemberId: row.ghost_member_id,
				twitchUserId: row.twitch_user_id,
				discordUserId: row.discord_user_id,
				grantExpiresAt: row.grant_expires_at
					? new Date(row.grant_expires_at)
					: null,
			}));
		},

		async linkAccount(ghostMemberId, provider, accountId) {
			const column = ACCOUNT_COLUMNS[provider];
			// 確認と書き込みを1文で行い、同時に連携されても重複しないようにする。
			// 条件に合わないときは1行も書かれず、RETURNING が空になる
			const linked = await db
				.prepare(
					`INSERT INTO member_links (ghost_member_id, ${column})
					 SELECT ?1, ?2
					 WHERE NOT EXISTS (
						SELECT 1 FROM member_links WHERE ${column} = ?2 AND ghost_member_id <> ?1
					 )
					 ON CONFLICT (ghost_member_id) DO UPDATE SET ${column} = excluded.${column}
					 WHERE ${column} IS NULL OR ${column} = excluded.${column}
					 RETURNING ghost_member_id`,
				)
				.bind(ghostMemberId, accountId)
				.first();
			if (linked) return "linked";

			const owner = await db
				.prepare(
					`SELECT 1 FROM member_links WHERE ${column} = ?1 AND ghost_member_id <> ?2`,
				)
				.bind(accountId, ghostMemberId)
				.first();
			return owner ? "used-by-another-member" : "another-account-linked";
		},

		async unlinkAccount(ghostMemberId, provider) {
			await db
				.prepare(
					`UPDATE member_links SET ${ACCOUNT_COLUMNS[provider]} = NULL WHERE ghost_member_id = ?1`,
				)
				.bind(ghostMemberId)
				.run();
		},

		async saveGrant(ghostMemberId, expiresAt) {
			const updated = await db
				.prepare(
					`UPDATE member_links SET grant_expires_at = ?2 WHERE ghost_member_id = ?1
					 RETURNING ghost_member_id`,
				)
				.bind(ghostMemberId, expiresAt?.toISOString() ?? null)
				.first();
			// 記録できないまま Ghost に付与すると、同期による付与だと分からなくなる
			if (!updated) {
				throw new Error(
					`連携情報が無いため、付与の期限を記録できません: ${ghostMemberId}`,
				);
			}
		},

		async deleteLink(ghostMemberId) {
			await db
				.prepare("DELETE FROM member_links WHERE ghost_member_id = ?1")
				.bind(ghostMemberId)
				.run();
		},
	};
}
