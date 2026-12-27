/**
 * Twitch と Discord の認可を受け、本人のアカウント ID を取得する
 *
 * アクセストークンは ID の取得にだけ使い、保存しない。
 */
import { z } from "zod";
import { type Fetch, fetchJson } from "./http";
import type { Provider } from "./link-store";

const DISCORD_API = "https://discord.com/api/v10";

const tokenSchema = z.object({ access_token: z.string() });
const twitchUsersSchema = z.object({
	data: z.tuple([z.object({ id: z.string() })]),
});
const discordUserSchema = z.object({ id: z.string() });
const discordConnectionsSchema = z.array(
	z.object({
		type: z.string(),
		id: z.string(),
		verified: z.boolean(),
		revoked: z.boolean().optional(),
	}),
);

export interface OAuthConfig {
	TWITCH_CLIENT_ID: string;
	TWITCH_CLIENT_SECRET: string;
	DISCORD_CLIENT_ID: string;
	DISCORD_CLIENT_SECRET: string;
}

/** 認可で確認できたアカウント */
export interface AuthorizedAccounts {
	accountId: string;
	/** Discord に接続済みの Twitch アカウント。1つに決まらない場合と Twitch の認可では null */
	connectedTwitchId: string | null;
}

export interface OAuthClient {
	createAuthorizeUrl(state: string): string;
	/** 認可コードをトークンに交換し、アカウントを確認する */
	fetchAccounts(code: string): Promise<AuthorizedAccounts>;
}

export function createOAuthClients(
	config: OAuthConfig,
	fetch: Fetch,
	getRedirectUri: (provider: Provider) => string,
): Record<Provider, OAuthClient> {
	return {
		twitch: createClient({
			authorizeUrl: "https://id.twitch.tv/oauth2/authorize",
			tokenUrl: "https://id.twitch.tv/oauth2/token",
			clientId: config.TWITCH_CLIENT_ID,
			clientSecret: config.TWITCH_CLIENT_SECRET,
			redirectUri: getRedirectUri("twitch"),
			// 自分の ID の取得に権限は要らない
			scope: "",
			fetch,
			readAccounts: async (accessToken) => {
				const { data } = await fetchJson(
					fetch,
					"https://api.twitch.tv/helix/users",
					twitchUsersSchema,
					{
						headers: {
							Authorization: `Bearer ${accessToken}`,
							"Client-Id": config.TWITCH_CLIENT_ID,
						},
					},
				);
				return { accountId: data[0].id, connectedTwitchId: null };
			},
		}),
		discord: createClient({
			authorizeUrl: "https://discord.com/oauth2/authorize",
			tokenUrl: "https://discord.com/api/oauth2/token",
			clientId: config.DISCORD_CLIENT_ID,
			clientSecret: config.DISCORD_CLIENT_SECRET,
			redirectUri: getRedirectUri("discord"),
			scope: "identify connections",
			fetch,
			readAccounts: async (accessToken) => {
				const init = { headers: { Authorization: `Bearer ${accessToken}` } };
				const user = await fetchJson(
					fetch,
					`${DISCORD_API}/users/@me`,
					discordUserSchema,
					init,
				);
				const connections = await fetchJson(
					fetch,
					`${DISCORD_API}/users/@me/connections`,
					discordConnectionsSchema,
					init,
				);
				const twitchConnections = connections.filter(
					(connection) =>
						connection.type === "twitch" &&
						connection.verified &&
						!connection.revoked,
				);
				return {
					accountId: user.id,
					// 複数あると、どれでサブスクしているか分からないため、本人に Twitch で選んでもらう
					connectedTwitchId:
						twitchConnections.length === 1
							? (twitchConnections[0]?.id ?? null)
							: null,
				};
			},
		}),
	};
}

function createClient(options: {
	authorizeUrl: string;
	tokenUrl: string;
	clientId: string;
	clientSecret: string;
	redirectUri: string;
	scope: string;
	fetch: Fetch;
	readAccounts(accessToken: string): Promise<AuthorizedAccounts>;
}): OAuthClient {
	return {
		createAuthorizeUrl(state) {
			const url = new URL(options.authorizeUrl);
			url.search = new URLSearchParams({
				client_id: options.clientId,
				redirect_uri: options.redirectUri,
				response_type: "code",
				scope: options.scope,
				state,
			}).toString();
			return url.href;
		},

		async fetchAccounts(code) {
			const { access_token } = await fetchJson(
				options.fetch,
				options.tokenUrl,
				tokenSchema,
				{
					method: "POST",
					body: new URLSearchParams({
						client_id: options.clientId,
						client_secret: options.clientSecret,
						code,
						grant_type: "authorization_code",
						redirect_uri: options.redirectUri,
					}),
				},
			);
			return options.readAccounts(access_token);
		},
	};
}
