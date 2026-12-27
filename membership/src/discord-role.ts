/**
 * Discord の Ghost Subscriber ロールを Bot で外す
 */
import { createResponseError, type Fetch } from "./http";

/** Discord のエラーコード: サーバーに参加していない */
const UNKNOWN_MEMBER = 10007;

/** Discord が Bot に求める形式の User-Agent */
const USER_AGENT = "DiscordBot (https://hanatane.net, 1.0)";

export interface DiscordRoleConfig {
	DISCORD_BOT_TOKEN: string;
	DISCORD_GUILD_ID: string;
	DISCORD_SUBSCRIBER_ROLE_ID: string;
}

/** ロールを外す。もともと付いていない場合と、サーバーを抜けている場合も成功とする */
export async function removeSubscriberRole(
	config: DiscordRoleConfig,
	fetch: Fetch,
	userId: string,
): Promise<void> {
	const url = `https://discord.com/api/v10/guilds/${config.DISCORD_GUILD_ID}/members/${userId}/roles/${config.DISCORD_SUBSCRIBER_ROLE_ID}`;
	const response = await fetch(url, {
		method: "DELETE",
		headers: {
			Authorization: `Bot ${config.DISCORD_BOT_TOKEN}`,
			"User-Agent": USER_AGENT,
			"X-Audit-Log-Reason": "hanatane.net account unlinked",
		},
	});
	if (response.ok) return;

	if (response.status === 404) {
		const body: unknown = await response.clone().json();
		if (
			typeof body === "object" &&
			body !== null &&
			"code" in body &&
			body.code === UNKNOWN_MEMBER
		) {
			return;
		}
	}
	throw await createResponseError(url, response);
}
