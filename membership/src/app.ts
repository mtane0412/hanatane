/**
 * 連携ページ（theme/page-connect.hbs）が使う API
 *
 * | メソッドとパス | 内容 |
 * |---|---|
 * | GET /connect/api/status | 連携の状態 |
 * | POST /connect/api/{provider}/start | 認可画面の URL を返し、連携を始めた会員を Cookie に保存する |
 * | GET /connect/api/{provider}/callback | 認可画面からの戻り先。連携して連携ページへ戻す |
 * | DELETE /connect/api/{provider} | 連携の解除 |
 * | GET /connect/api/broadcaster/start | 配信者の Twitch 認可を始める |
 * | GET /connect/api/broadcaster/callback | 配信者の認可を保存する |
 *
 * 本人確認: 会員の操作では、Ghost のログインの Cookie を Ghost に渡し、誰がログイン中かを尋ねる。
 * Cookie は他サイトからの呼び出しにも付き得るため、X-Connect-Request ヘッダーがある呼び出しだけを受け付ける
 * （他サイトからはこのヘッダーを付けられない）。
 * callback は認可画面からの遷移でヘッダーを付けられないため、start で保存した署名付き Cookie を使う。
 * Cookie と URL の state が一致するときだけ連携し、他人が作った URL で別人のアカウントが
 * 連携されるのを防ぐ。
 * 配信者の認可は誰でも始められるが、認可したアカウントが配信者本人でなければ保存しない。
 *
 * 連携と解除は会員ごとに1つずつ処理し、終わったらその会員をすぐに同期する。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { jwtVerify, SignJWT } from "jose";
import { createDiscordClient } from "./discord";
import type { RunExclusive } from "./exclusive";
import { createGhostClient } from "./ghost";
import type { Fetch } from "./http";
import { createLinkStore, type LinkResult, type Provider } from "./link-store";
import { createOAuthClients, type OAuthConfig } from "./oauth";
import { createSync, type SyncConfig } from "./sync";
import { createTwitchBroadcaster } from "./twitch-broadcaster";

const API_PATH = "/connect/api";

/** Cookie 名の先頭。別のタブで始めた連携と混ざらないよう、後ろに state を付けて分ける */
const COOKIE_PREFIX = "__Secure-connect-";

/** crypto.randomUUID() の形式 */
const STATE_PATTERN = /^[0-9a-f-]{36}$/;

/** 認可画面で操作を終えるまでの制限時間（秒） */
const CONNECT_TIMEOUT_SECONDS = 600;

export interface AppConfig extends OAuthConfig, SyncConfig {
	/** Cookie の署名に使う、十分に長いランダムな文字列 */
	STATE_SECRET: string;
}

interface AppDependencies {
	config: AppConfig;
	db: D1Database;
	fetch: Fetch;
	runExclusive: RunExclusive;
	/** 応答を返した後も処理を続ける */
	waitUntil(promise: Promise<unknown>): void;
}

/** 配信者の認可で、Cookie の用途（audience）と会員 ID の代わりに使う値 */
const BROADCASTER = "broadcaster";

/** 連携ページに伝える結果。theme/page-connect.hbs の data-connect-result と一致させる */
type ConnectResult = LinkResult | "cancelled" | "failed";

export function createApp({
	config,
	db,
	fetch,
	runExclusive,
	waitUntil,
}: AppDependencies): (request: Request) => Promise<Response> {
	const store = createLinkStore(db);
	const ghost = createGhostClient(config, fetch);
	const discord = createDiscordClient(config, fetch);
	const sync = createSync({ config, db, fetch, runExclusive });
	const broadcaster = createTwitchBroadcaster({
		config,
		db,
		fetch,
		runExclusive,
	});
	const broadcasterRedirectUri = `${config.GHOST_URL}${API_PATH}/${BROADCASTER}/callback`;
	const oauth = createOAuthClients(
		config,
		fetch,
		(provider) => `${config.GHOST_URL}${API_PATH}/${provider}/callback`,
	);
	const stateKey = new TextEncoder().encode(config.STATE_SECRET);

	/** 連携や解除の結果を、次の定期同期を待たずに反映する。失敗しても定期同期でやり直される */
	const syncInBackground = (memberId: string) => {
		waitUntil(
			sync.syncMember(memberId).catch((error: unknown) => {
				console.error("連携直後の同期に失敗しました", error);
			}),
		);
	};

	/** 認可を始めた人を記録する Cookie を作る。用途が違う認可には使えない */
	const createSession = async (
		subject: string,
		audience: Provider | typeof BROADCASTER,
	) => {
		const state = crypto.randomUUID();
		const session = await new SignJWT({ state })
			.setProtectedHeader({ alg: "HS256" })
			.setSubject(subject)
			.setAudience(audience)
			.setExpirationTime(`${CONNECT_TIMEOUT_SECONDS}s`)
			.sign(stateKey);
		return {
			state,
			cookie: createCookie(state, session, CONNECT_TIMEOUT_SECONDS),
		};
	};

	/** 認可画面から戻った人が、認可を始めた本人であることを確かめる */
	const verifySession = async (
		request: Request,
		audience: Provider | typeof BROADCASTER,
	) => {
		const { searchParams } = new URL(request.url);
		const state = searchParams.get("state") ?? "";
		const { payload } = await jwtVerify(readCookie(request, state), stateKey, {
			algorithms: ["HS256"],
			audience,
		});
		if (!payload.sub || payload.state !== state) {
			throw new Error("連携を始めたときの state と一致しません");
		}
		const code = searchParams.get("code");
		const cancelled = searchParams.get("error") === "access_denied";
		if (!code && !cancelled) throw new Error("認可コードがありません");
		return { subject: payload.sub, code: cancelled ? null : code };
	};

	const start = async (memberId: string, provider: Provider) => {
		const { state, cookie } = await createSession(memberId, provider);
		return Response.json(
			{ authorizeUrl: oauth[provider].createAuthorizeUrl(state) },
			{
				headers: {
					"Cache-Control": "no-store",
					"Set-Cookie": cookie,
				},
			},
		);
	};

	const connect = async (
		request: Request,
		provider: Provider,
	): Promise<ConnectResult> => {
		const { subject: memberId, code } = await verifySession(request, provider);
		if (!code) return "cancelled";

		const accounts = await oauth[provider].fetchAccounts(code);
		const result = await runExclusive(memberId, async () => {
			const linked = await store.linkAccount(
				memberId,
				provider,
				accounts.accountId,
			);
			if (linked === "linked" && accounts.connectedTwitchId) {
				// 本人が選んだ Twitch アカウントがあれば、そちらを優先する（linkAccount は置き換えない）
				await store.linkAccount(memberId, "twitch", accounts.connectedTwitchId);
			}
			return linked;
		});
		if (result === "linked") syncInBackground(memberId);
		return result;
	};

	const startBroadcaster = async () => {
		const { state, cookie } = await createSession(BROADCASTER, BROADCASTER);
		return new Response(null, {
			status: 302,
			headers: {
				Location: broadcaster.createAuthorizeUrl(state, broadcasterRedirectUri),
				"Cache-Control": "no-store",
				"Set-Cookie": cookie,
			},
		});
	};

	const finishBroadcaster = async (request: Request) => {
		const session = await verifySession(request, BROADCASTER).catch(() => null);
		if (!session?.code) {
			return respondText(
				400,
				"認可を確認できませんでした。最初からやり直してください。",
			);
		}
		const saved = await broadcaster.saveAuthorization(
			session.code,
			broadcasterRedirectUri,
		);
		return saved
			? respondText(
					200,
					"配信者の認可を保存しました。このページは閉じて構いません。",
				)
			: respondText(
					403,
					"配信者のアカウントではないため、保存しませんでした。",
				);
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
		await runExclusive(memberId, async () => {
			const link = await store.find(memberId);
			const accountId =
				provider === "twitch" ? link?.twitchUserId : link?.discordUserId;
			if (!accountId) return;
			// 先に連携を外すと、ロールを外す相手が分からなくなる
			if (provider === "discord") await discord.removeRole(accountId);
			await store.unlinkAccount(memberId, provider, accountId);
		});
		syncInBackground(memberId);
		return new Response(null, { status: 204 });
	};

	const handle = async (request: Request): Promise<Response> => {
		const { pathname } = new URL(request.url);
		const route = `${request.method} ${pathname.slice(API_PATH.length)}`;
		if (route === `GET /${BROADCASTER}/start`) return startBroadcaster();
		if (route === `GET /${BROADCASTER}/callback`) {
			return finishBroadcaster(request);
		}
		const [, method, provider, action] =
			route.match(/^(\w+) \/(twitch|discord)(?:\/(\w+))?$/) ?? [];

		if (isProvider(provider) && method === "GET" && action === "callback") {
			return callback(request, provider);
		}

		if (!request.headers.has("X-Connect-Request")) {
			return respondError(403, "連携ページから操作してください");
		}
		const memberId = await ghost.identifyMember(
			request.headers.get("Cookie") ?? "",
		);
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

function respondText(status: number, message: string): Response {
	return new Response(message, {
		status,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
		},
	});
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
