/**
 * 配信者の認可を受けて、チャンネルのサブスク状態を取得する
 *
 * サブスクの一覧は配信者本人の許可が無いと取得できない。最初に1回だけ認可してもらい、
 * 更新用のトークン（refresh token）を D1 に保存する。アクセストークンも保存して、有効な間は使い回す。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import type { RunExclusive } from "./exclusive";
import { type Fetch, fetchJson, ResponseError } from "./http";

const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const API_URL = "https://api.twitch.tv/helix";
const SCOPE = "channel:read:subscriptions";

/** 更新用のトークンは使うと変わることがあるため、更新を1つずつ行うためのキー */
const LOCK_KEY = "twitch-broadcaster";

/** 取得の途中で期限が切れないよう、残りがこれより短いトークンは使わない */
const MIN_TOKEN_LIFETIME_MS = 5 * 60 * 1000;

const tokenSchema = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	/** 有効期間（秒） */
	expires_in: z.number(),
});
const usersSchema = z.object({ data: z.tuple([z.object({ id: z.string() })]) });
const subscriptionsSchema = z.object({
	data: z.array(z.object({ user_id: z.string() })),
	pagination: z.object({ cursor: z.string().optional() }).optional(),
});

interface AuthorizationRow {
	refresh_token: string;
	access_token: string | null;
	access_token_expires_at: string | null;
}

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

	const saveToken = async (token: z.infer<typeof tokenSchema>) => {
		await db
			.prepare(
				`INSERT INTO twitch_authorization
				 (broadcaster_id, refresh_token, access_token, access_token_expires_at) VALUES (?1, ?2, ?3, ?4)
				 ON CONFLICT (broadcaster_id) DO UPDATE SET
				 refresh_token = excluded.refresh_token, access_token = excluded.access_token,
				 access_token_expires_at = excluded.access_token_expires_at`,
			)
			.bind(
				config.TWITCH_BROADCASTER_ID,
				token.refresh_token,
				token.access_token,
				new Date(Date.now() + token.expires_in * 1000).toISOString(),
			)
			.run();
	};

	const getAccessToken = () =>
		runExclusive(LOCK_KEY, async () => {
			const saved = await db
				.prepare("SELECT * FROM twitch_authorization WHERE broadcaster_id = ?1")
				.bind(config.TWITCH_BROADCASTER_ID)
				.first<AuthorizationRow>();
			if (!saved) {
				throw new Error("配信者の Twitch 認可がまだ行われていません");
			}
			const expiresAtMs = Date.parse(saved.access_token_expires_at ?? "");
			if (
				saved.access_token &&
				expiresAtMs - Date.now() > MIN_TOKEN_LIFETIME_MS
			) {
				return saved.access_token;
			}
			const token = await requestToken({
				grant_type: "refresh_token",
				refresh_token: saved.refresh_token,
			});
			await saveToken(token);
			return token.access_token;
		});

	/** 期限前に無効になったトークンは捨て、次の取得で発行し直せるようにする */
	const withAccessToken = async <T>(
		task: (accessToken: string) => Promise<T>,
	): Promise<T> => {
		const accessToken = await getAccessToken();
		try {
			return await task(accessToken);
		} catch (error) {
			if (error instanceof ResponseError && error.status === 401) {
				await db
					.prepare(
						"UPDATE twitch_authorization SET access_token = NULL WHERE access_token = ?1",
					)
					.bind(accessToken)
					.run();
			}
			throw error;
		}
	};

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
			await runExclusive(LOCK_KEY, () => saveToken(token));
			return true;
		},

		listSubscriberIds: () =>
			withAccessToken(async (accessToken) => {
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
			}),

		findSubscriberId: (userId) =>
			withAccessToken(async (accessToken) => {
				const { data } = await fetchSubscriptions(accessToken, {
					user_id: userId,
				});
				return new Set(data.map((subscription) => subscription.user_id));
			}),
	};
}
