/**
 * 連携ページ（theme/page-connect.hbs）が使う API
 *
 * | メソッドとパス | 内容 |
 * |---|---|
 * | GET /connect/api/status | 連携の状態 |
 * | POST /connect/api/{provider}/start | 認可画面の URL を返し、連携を始めた会員を Cookie に保存する |
 * | GET /connect/api/{provider}/callback | 認可画面からの戻り先。連携して連携ページへ戻す |
 * | DELETE /connect/api/{provider} | 連携の解除 |
 *
 * 本人確認: callback 以外は、Ghost の本人確認トークンを Authorization ヘッダーで受け取る。
 * 他サイトからはこのヘッダーを付けられないため、CSRF の対策を兼ねる。
 * callback は認可画面からの遷移でヘッダーを付けられないため、start で保存した署名付き Cookie を使う。
 * Cookie と URL の state が一致するときだけ連携し、他人が作った URL で別人のアカウントが
 * 連携されるのを防ぐ。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { jwtVerify, SignJWT } from "jose";
import { type DiscordRoleConfig, removeSubscriberRole } from "./discord-role";
import { createGhostClient, type GhostConfig } from "./ghost";
import type { Fetch } from "./http";
import { createLinkStore, type LinkResult, type Provider } from "./link-store";
import { createOAuthClients, type OAuthConfig } from "./oauth";

const API_PATH = "/connect/api";

/** Cookie 名の先頭。別のタブで始めた連携と混ざらないよう、後ろに state を付けて分ける */
const COOKIE_PREFIX = "__Secure-connect-";

/** crypto.randomUUID() の形式 */
const STATE_PATTERN = /^[0-9a-f-]{36}$/;

/** 認可画面で操作を終えるまでの制限時間（秒） */
const CONNECT_TIMEOUT_SECONDS = 600;

export interface AppConfig extends GhostConfig, OAuthConfig, DiscordRoleConfig {
	/** Cookie の署名に使う、十分に長いランダムな文字列 */
	STATE_SECRET: string;
}

interface AppDependencies {
	config: AppConfig;
	db: D1Database;
	fetch: Fetch;
}

/** 連携ページに伝える結果。theme/page-connect.hbs の data-connect-result と一致させる */
type ConnectResult = LinkResult | "cancelled" | "failed";

export function createApp({
	config,
	db,
	fetch,
}: AppDependencies): (request: Request) => Promise<Response> {
	const store = createLinkStore(db);
	const ghost = createGhostClient(config, fetch);
	const oauth = createOAuthClients(
		config,
		fetch,
		(provider) => `${config.GHOST_URL}${API_PATH}/${provider}/callback`,
	);
	const stateKey = new TextEncoder().encode(config.STATE_SECRET);

	const start = async (memberId: string, provider: Provider) => {
		const state = crypto.randomUUID();
		const session = await new SignJWT({ state })
			.setProtectedHeader({ alg: "HS256" })
			.setSubject(memberId)
			.setAudience(provider)
			.setExpirationTime(`${CONNECT_TIMEOUT_SECONDS}s`)
			.sign(stateKey);
		return Response.json(
			{ authorizeUrl: oauth[provider].createAuthorizeUrl(state) },
			{
				headers: {
					"Cache-Control": "no-store",
					"Set-Cookie": createCookie(state, session, CONNECT_TIMEOUT_SECONDS),
				},
			},
		);
	};

	const connect = async (
		request: Request,
		provider: Provider,
	): Promise<ConnectResult> => {
		const { searchParams } = new URL(request.url);
		const state = searchParams.get("state") ?? "";
		const { payload } = await jwtVerify(readCookie(request, state), stateKey, {
			algorithms: ["HS256"],
			audience: provider,
		});
		if (!payload.sub || payload.state !== state) {
			throw new Error("連携を始めたときの state と一致しません");
		}
		if (searchParams.get("error") === "access_denied") return "cancelled";
		const code = searchParams.get("code");
		if (!code) throw new Error("認可コードがありません");

		const accounts = await oauth[provider].fetchAccounts(code);
		const result = await store.linkAccount(
			payload.sub,
			provider,
			accounts.accountId,
		);
		if (result === "linked" && accounts.connectedTwitchId) {
			// 本人が選んだ Twitch アカウントがあれば、そちらを優先する（linkAccount は置き換えない）
			await store.linkAccount(
				payload.sub,
				"twitch",
				accounts.connectedTwitchId,
			);
		}
		return result;
	};

	const callback = async (request: Request, provider: Provider) => {
		const result = await connect(request, provider).catch(
			(error: unknown): ConnectResult => {
				console.error(`${provider} の連携に失敗しました`, error);
				return "failed";
			},
		);
		const headers = new Headers({
			Location: `${config.GHOST_URL}/connect/?${new URLSearchParams({ provider, result })}`,
			"Cache-Control": "no-store",
		});
		const state = new URL(request.url).searchParams.get("state");
		// state は URL から来る値なので、自分が発行した形のときだけ Cookie 名に使う
		if (state && STATE_PATTERN.test(state)) {
			headers.set("Set-Cookie", createCookie(state, "", 0));
		}
		return new Response(null, { status: 302, headers });
	};

	const disconnect = async (memberId: string, provider: Provider) => {
		const link = await store.find(memberId);
		const accountId =
			provider === "twitch" ? link?.twitchUserId : link?.discordUserId;
		if (accountId) {
			// 先に連携を外すと、ロールを外す相手が分からなくなる
			if (provider === "discord") {
				await removeSubscriberRole(config, fetch, accountId);
			}
			await store.unlinkAccount(memberId, provider, accountId);
		}
		return new Response(null, { status: 204 });
	};

	const handle = async (request: Request): Promise<Response> => {
		const { pathname } = new URL(request.url);
		const route = `${request.method} ${pathname.slice(API_PATH.length)}`;
		const [, method, provider, action] =
			route.match(/^(\w+) \/(twitch|discord)(?:\/(\w+))?$/) ?? [];

		if (isProvider(provider) && method === "GET" && action === "callback") {
			return callback(request, provider);
		}

		const token = request.headers
			.get("Authorization")
			?.match(/^Bearer (.+)$/)?.[1];
		const memberId = token ? await ghost.identifyMember(token) : null;
		if (!memberId) return respondError(401, "ログインが必要です");

		if (route === "GET /status") {
			const link = await store.find(memberId);
			return Response.json(
				{
					twitch: Boolean(link?.twitchUserId),
					discord: Boolean(link?.discordUserId),
				},
				{ headers: { "Cache-Control": "no-store" } },
			);
		}
		if (isProvider(provider)) {
			if (method === "POST" && action === "start") {
				return start(memberId, provider);
			}
			if (method === "DELETE" && !action) {
				return disconnect(memberId, provider);
			}
		}
		return respondError(404, "見つかりません");
	};

	return async (request) => {
		try {
			return await handle(request);
		} catch (error) {
			console.error("連携ページの API でエラーが起きました", error);
			return respondError(500, "処理に失敗しました");
		}
	};
}

function isProvider(value: string | undefined): value is Provider {
	return value === "twitch" || value === "discord";
}

function respondError(status: number, message: string): Response {
	return Response.json(
		{ error: message },
		{ status, headers: { "Cache-Control": "no-store" } },
	);
}

/** 認可画面からの遷移（他サイトからの GET）でも送られるよう、SameSite は Lax にする */
function createCookie(
	state: string,
	value: string,
	maxAgeSeconds: number,
): string {
	return `${COOKIE_PREFIX}${state}=${value}; Path=${API_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(request: Request, state: string): string {
	const prefix = `${COOKIE_PREFIX}${state}=`;
	const cookie = request.headers
		.get("Cookie")
		?.split("; ")
		.find((pair) => pair.startsWith(prefix));
	if (!cookie) throw new Error("連携を始めた記録（Cookie）がありません");
	return cookie.slice(prefix.length);
}
