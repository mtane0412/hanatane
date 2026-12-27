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
	/** 1人分の連携情報を返す。無ければ null */
	find(ghostMemberId: string): Promise<MemberLink | null>;
	linkAccount(
		ghostMemberId: string,
		provider: Provider,
		accountId: string,
	): Promise<LinkResult>;
	/**
	 * 連携を外す。付与の記録は、次の同期で Ghost の付与を解除するために残す
	 *
	 * 注意: Discord の連携を外すときは、先に Ghost Subscriber ロールを外し、成功してから呼ぶこと。
	 * 先に呼ぶと Discord の ID が失われ、ロールを外す相手が分からなくなる。
	 *
	 * @param accountId 外すアカウント。別のアカウントに替わっていたら何もしない
	 */
	unlinkAccount(
		ghostMemberId: string,
		provider: Provider,
		accountId: string,
	): Promise<void>;
	/**
	 * Ghost に付与・延長する前に、新しい期限（next）を適用待ちとして記録する
	 *
	 * 今 Ghost に付いている期限（current）も適用済みとして記録し直す。前回の確定に失敗していると、
	 * その期限の記録は適用待ちの欄にしか無く、上書きすると同期の付与だと分からなくなるため。
	 */
	beginGrant(
		ghostMemberId: string,
		expiresAt: { current: Date | null; next: Date },
	): Promise<void>;
	/** Ghost の更新に成功した後に、その期限を適用済みにする。適用待ちの期限と違えばエラーにする */
	confirmGrant(ghostMemberId: string, expiresAt: Date): Promise<void>;
	/** 付与の記録を消す */
	clearGrant(ghostMemberId: string): Promise<void>;
	/** 連携情報をすべて消す。`unlinkAccount` と同じく、先に Discord のロールを外すこと */
	deleteLink(ghostMemberId: string): Promise<void>;
}

interface MemberLinkRow {
	ghost_member_id: string;
	twitch_user_id: string | null;
	discord_user_id: string | null;
	grant_expires_at: string | null;
	pending_grant_expires_at: string | null;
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
				.prepare("SELECT * FROM member_links ORDER BY ghost_member_id")
				.all<MemberLinkRow>();
			return results.map(toMemberLink);
		},

		async find(ghostMemberId) {
			const row = await db
				.prepare("SELECT * FROM member_links WHERE ghost_member_id = ?1")
				.bind(ghostMemberId)
				.first<MemberLinkRow>();
			return row && toMemberLink(row);
		},

		async linkAccount(ghostMemberId, provider, accountId) {
			const column = ACCOUNT_COLUMNS[provider];
			// 書き込みと失敗理由の確認を1つのトランザクションで行い、同時に連携・解除されても
			// 結果が食い違わないようにする。条件に合わないときは1行も書かれず、RETURNING が空になる
			const [linked, owner] = await db.batch([
				db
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
					.bind(ghostMemberId, accountId),
				db
					.prepare(
						`SELECT 1 FROM member_links WHERE ${column} = ?2 AND ghost_member_id <> ?1`,
					)
					.bind(ghostMemberId, accountId),
			]);
			if (linked.results.length > 0) return "linked";
			return owner.results.length > 0
				? "used-by-another-member"
				: "another-account-linked";
		},

		async unlinkAccount(ghostMemberId, provider, accountId) {
			const column = ACCOUNT_COLUMNS[provider];
			await db
				.prepare(
					`UPDATE member_links SET ${column} = NULL WHERE ghost_member_id = ?1 AND ${column} = ?2`,
				)
				.bind(ghostMemberId, accountId)
				.run();
		},

		async beginGrant(ghostMemberId, { current, next }) {
			const updated = await db
				.prepare(
					`UPDATE member_links SET grant_expires_at = ?2, pending_grant_expires_at = ?3
					 WHERE ghost_member_id = ?1 RETURNING ghost_member_id`,
				)
				.bind(ghostMemberId, current?.toISOString() ?? null, next.toISOString())
				.first();
			// 記録できないまま Ghost に付与すると、同期による付与だと分からなくなる
			if (!updated) {
				throw new Error(
					`連携情報が無いため、付与の期限を記録できません: ${ghostMemberId}`,
				);
			}
		},

		async confirmGrant(ghostMemberId, expiresAt) {
			const updated = await db
				.prepare(
					`UPDATE member_links
					 SET grant_expires_at = pending_grant_expires_at, pending_grant_expires_at = NULL
					 WHERE ghost_member_id = ?1 AND pending_grant_expires_at = ?2
					 RETURNING ghost_member_id`,
				)
				.bind(ghostMemberId, expiresAt.toISOString())
				.first();
			if (!updated) {
				throw new Error(
					`適用待ちの期限が、確定しようとした期限と一致しません: ${ghostMemberId}`,
				);
			}
		},

		async clearGrant(ghostMemberId) {
			await db
				.prepare(
					`UPDATE member_links SET grant_expires_at = NULL, pending_grant_expires_at = NULL
					 WHERE ghost_member_id = ?1`,
				)
				.bind(ghostMemberId)
				.run();
		},

		async deleteLink(ghostMemberId) {
			await db
				.prepare("DELETE FROM member_links WHERE ghost_member_id = ?1")
				.bind(ghostMemberId)
				.run();
		},
	};
}

function toMemberLink(row: MemberLinkRow): MemberLink {
	return {
		ghostMemberId: row.ghost_member_id,
		twitchUserId: row.twitch_user_id,
		discordUserId: row.discord_user_id,
		grantExpiresAt: toDate(row.grant_expires_at),
		pendingGrantExpiresAt: toDate(row.pending_grant_expires_at),
	};
}

function toDate(value: string | null): Date | null {
	return value === null ? null : new Date(value);
}
