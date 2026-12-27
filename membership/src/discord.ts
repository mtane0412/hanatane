/**
 * Discord サーバーの参加者と、Ghost Subscriber ロールを Bot で扱う
 */
import { z } from "zod";
import { createResponseError, type Fetch, fetchJson } from "./http";

/** Discord のエラーコード: サーバーに参加していない */
const UNKNOWN_MEMBER = 10007;

/** Discord が Bot に求める形式の User-Agent */
const USER_AGENT = "DiscordBot (https://hanatane.net, 1.0)";

/** 参加者一覧の1ページの件数（API の上限） */
const PAGE_SIZE = 1000;

const guildMemberSchema = z.object({
	user: z.object({ id: z.string() }),
	roles: z.array(z.string()),
});
const errorSchema = z.object({ code: z.number() });

export interface DiscordConfig {
	DISCORD_BOT_TOKEN: string;
	DISCORD_GUILD_ID: string;
	DISCORD_SUBSCRIBER_ROLE_ID: string;
}

export interface DiscordClient {
	/** 全参加者の ID と、ロールの有無 */
	listRoles(): Promise<Map<string, boolean>>;
	/** 1人分のロールの有無。参加していなければ空の Map */
	findRole(userId: string): Promise<Map<string, boolean>>;
	addRole(userId: string): Promise<void>;
	/** ロールを外す。もともと付いていない場合と、サーバーを抜けている場合も成功とする */
	removeRole(userId: string): Promise<void>;
}

export function createDiscordClient(
	config: DiscordConfig,
	fetch: Fetch,
): DiscordClient {
	const membersUrl = `https://discord.com/api/v10/guilds/${config.DISCORD_GUILD_ID}/members`;
	const headers = {
		Authorization: `Bot ${config.DISCORD_BOT_TOKEN}`,
		"User-Agent": USER_AGENT,
	};
	const toRoleEntry = (
		member: z.infer<typeof guildMemberSchema>,
	): [string, boolean] => [
		member.user.id,
		member.roles.includes(config.DISCORD_SUBSCRIBER_ROLE_ID),
	];

	const changeRole = (method: "PUT" | "DELETE", userId: string) =>
		fetch(
			`${membersUrl}/${userId}/roles/${config.DISCORD_SUBSCRIBER_ROLE_ID}`,
			{
				method,
				headers: {
					...headers,
					"X-Audit-Log-Reason": "hanatane.net membership",
				},
			},
		);

	return {
		async listRoles() {
			const roles = new Map<string, boolean>();
			let after = "0";
			while (true) {
				const page = await fetchJson(
					fetch,
					`${membersUrl}?limit=${PAGE_SIZE}&after=${after}`,
					z.array(guildMemberSchema),
					{ headers },
				);
				for (const member of page) {
					roles.set(...toRoleEntry(member));
					// 次のページは、これまでで最大の ID より後ろを取得する
					if (BigInt(member.user.id) > BigInt(after)) after = member.user.id;
				}
				if (page.length < PAGE_SIZE) return roles;
			}
		},

		async findRole(userId) {
			const url = `${membersUrl}/${userId}`;
			const response = await fetch(url, { headers });
			if (await isUnknownMember(response)) return new Map();
			if (!response.ok) throw await createResponseError(url, response);
			return new Map([
				toRoleEntry(guildMemberSchema.parse(await response.json())),
			]);
		},

		async addRole(userId) {
			const response = await changeRole("PUT", userId);
			if (!response.ok) throw await createResponseError(membersUrl, response);
		},

		async removeRole(userId) {
			const response = await changeRole("DELETE", userId);
			if (!response.ok && !(await isUnknownMember(response))) {
				throw await createResponseError(membersUrl, response);
			}
		},
	};
}

/** 404 には「ロールが無い」など設定の誤りもあるため、エラーコードで見分ける */
async function isUnknownMember(response: Response): Promise<boolean> {
	if (response.status !== 404) return false;
	const body = await response
		.clone()
		.json()
		.catch(() => null);
	return errorSchema.safeParse(body).data?.code === UNKNOWN_MEMBER;
}
