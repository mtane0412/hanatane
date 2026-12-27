/**
 * 配信者の認可を受けて、チャンネルのサブスク状態を取得する
 *
 * サブスクの一覧は配信者本人の許可が無いと取得できない。最初に1回だけ認可してもらい、
 * 更新用のトークン（refresh token）を D1 に保存して、取得のたびにアクセストークンを作る。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import type { RunExclusive } from "./exclusive";
import { type Fetch, fetchJson } from "./http";

const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const API_URL = "https://api.twitch.tv/helix";
const SCOPE = "channel:read:subscriptions";

/** 更新用のトークンは使うと変わることがあるため、更新を1つずつ行うためのキー */
const LOCK_KEY = "twitch-broadcaster";

const tokenSchema = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
});
const usersSchema = z.object({ data: z.tuple([z.object({ id: z.string() })]) });
const subscriptionsSchema = z.object({
	data: z.array(z.object({ user_id: z.string() })),
	pagination: z.object({ cursor: z.string().optional() }).optional(),
});

export interface TwitchBroadcasterConfig {
	TWITCH_CLIENT_ID: string;
	TWITCH_CLIENT_SECRET: string;
	/** 配信者のユーザー ID */
	TWITCH_BROADCASTER_ID: string;
}

export interface TwitchBroadcaster {
	createAuthorizeUrl(state: string, redirectUri: string): string;
	/** 認可を保存する。配信者以外のアカウントで認可されたら保存せず false を返す */
	saveAuthorization(code: string, redirectUri: string): Promise<boolean>;
	/** サブスク中の全ユーザーの ID */
	listSubscriberIds(): Promise<Set<string>>;
	/** 指定した1人がサブスク中なら、その ID だけを含む Set。違えば空の Set */
	findSubscriberId(userId: string): Promise<Set<string>>;
}

export function createTwitchBroadcaster({
	config,
	db,
	fetch,
	runExclusive,
}: {
	config: TwitchBroadcasterConfig;
	db: D1Database;
	fetch: Fetch;
	runExclusive: RunExclusive;
}): TwitchBroadcaster {
	const requestToken = (params: Record<string, string>) =>
		fetchJson(fetch, TOKEN_URL, tokenSchema, {
			method: "POST",
			body: new URLSearchParams({
				client_id: config.TWITCH_CLIENT_ID,
				client_secret: config.TWITCH_CLIENT_SECRET,
				...params,
			}),
		});

	const createInit = (accessToken: string): RequestInit => ({
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Client-Id": config.TWITCH_CLIENT_ID,
		},
	});

	const saveRefreshToken = async (refreshToken: string) => {
		await db
			.prepare(
				`INSERT INTO twitch_authorization (broadcaster_id, refresh_token) VALUES (?1, ?2)
				 ON CONFLICT (broadcaster_id) DO UPDATE SET refresh_token = excluded.refresh_token`,
			)
			.bind(config.TWITCH_BROADCASTER_ID, refreshToken)
			.run();
	};

	const createAccessToken = () =>
		runExclusive(LOCK_KEY, async () => {
			const saved = await db
				.prepare(
					"SELECT refresh_token FROM twitch_authorization WHERE broadcaster_id = ?1",
				)
				.bind(config.TWITCH_BROADCASTER_ID)
				.first<{ refresh_token: string }>();
			if (!saved) {
				throw new Error("配信者の Twitch 認可がまだ行われていません");
			}
			const token = await requestToken({
				grant_type: "refresh_token",
				refresh_token: saved.refresh_token,
			});
			if (token.refresh_token !== saved.refresh_token) {
				await saveRefreshToken(token.refresh_token);
			}
			return token.access_token;
		});

	const fetchSubscriptions = (
		accessToken: string,
		params: Record<string, string>,
	) =>
		fetchJson(
			fetch,
			`${API_URL}/subscriptions?${new URLSearchParams({
				broadcaster_id: config.TWITCH_BROADCASTER_ID,
				...params,
			})}`,
			subscriptionsSchema,
			createInit(accessToken),
		);

	return {
		createAuthorizeUrl(state, redirectUri) {
			return `https://id.twitch.tv/oauth2/authorize?${new URLSearchParams({
				client_id: config.TWITCH_CLIENT_ID,
				redirect_uri: redirectUri,
				response_type: "code",
				scope: SCOPE,
				state,
				// 別のアカウントでログイン中でも、アカウントを選び直せるようにする
				force_verify: "true",
			})}`;
		},

		async saveAuthorization(code, redirectUri) {
			const token = await requestToken({
				grant_type: "authorization_code",
				code,
				redirect_uri: redirectUri,
			});
			const { data } = await fetchJson(
				fetch,
				`${API_URL}/users`,
				usersSchema,
				createInit(token.access_token),
			);
			if (data[0].id !== config.TWITCH_BROADCASTER_ID) return false;
			await runExclusive(LOCK_KEY, () => saveRefreshToken(token.refresh_token));
			return true;
		},

		async listSubscriberIds() {
			const accessToken = await createAccessToken();
			const ids = new Set<string>();
			let cursor: string | undefined;
			do {
				const { data, pagination } = await fetchSubscriptions(accessToken, {
					first: "100",
					...(cursor && { after: cursor }),
				});
				for (const subscription of data) ids.add(subscription.user_id);
				// 途中に空のページがあり得るため、件数ではなくカーソルの有無で終わりを判断する
				cursor = pagination?.cursor;
			} while (cursor);
			return ids;
		},

		async findSubscriberId(userId) {
			const { data } = await fetchSubscriptions(await createAccessToken(), {
				user_id: userId,
			});
			return new Set(data.map((subscription) => subscription.user_id));
		},
	};
}
