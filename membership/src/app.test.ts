/**
 * 連携ページの API（createApp）のテスト
 *
 * Ghost・Twitch・Discord への通信だけを差し替え、署名の検証と D1 への保存は実物で動かす。
 * テストの会員は山田さん（ghost-山田）で、Ghost が発行するものと同じ形の本人確認トークンを使う。
 */
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { type AppConfig, createApp } from "./app";
import { createQueue } from "./exclusive";
import { createLinkStore, type LinkStore } from "./link-store";
import { createTestDatabase, type TestDatabase } from "./test-database";

const SITE = "https://hanatane.test";
const MEMBERS_API = `${SITE}/members/api`;
const YAMADA = { id: "ghost-山田", email: "yamada@example.com" };

const config: AppConfig = {
	GHOST_URL: SITE,
	GHOST_ADMIN_API_KEY: `key-id:${"ab".repeat(32)}`,
	STATE_SECRET: "state-secret-for-test-0123456789abcdef",
	SYNC_MODE: "apply",
	GHOST_COFFEE_TIER_ID: "tier-coffee",
	TWITCH_BROADCASTER_ID: "broadcaster-1",
	TWITCH_CLIENT_ID: "twitch-client",
	TWITCH_CLIENT_SECRET: "twitch-secret",
	DISCORD_CLIENT_ID: "discord-client",
	DISCORD_CLIENT_SECRET: "discord-secret",
	DISCORD_BOT_TOKEN: "bot-token",
	DISCORD_GUILD_ID: "guild-1",
	DISCORD_SUBSCRIBER_ROLE_ID: "role-1",
};

let database: TestDatabase;
let store: LinkStore;
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: { keys: object[] };

/** 差し替えた外部サービスが受け取ったリクエスト */
let requests: { method: string; url: string; body: string; headers: Headers }[];
/** 外部サービスの応答。キーは「メソッド URL（クエリを除く）」 */
let responses: Record<string, () => Response>;
let app: ReturnType<typeof createApp>;
/** 応答を返した後に続ける処理（連携直後の同期） */
let background: Promise<unknown>[];

beforeAll(async () => {
	database = await createTestDatabase();
	store = createLinkStore(database.db);
	keys = await generateKeyPair("RS512");
	jwks = { keys: [{ ...(await exportJWK(keys.publicKey)), kid: "ghost-key" }] };
});
afterAll(() => database.dispose());
// 連携直後の同期が残っていると、次のテストのデータを書き換えることがある
afterEach(() => Promise.all(background));

beforeEach(async () => {
	// 失敗を検証するテストのログで、テスト結果が読みにくくなるのを防ぐ
	vi.spyOn(console, "error").mockImplementation(() => {});
	await database.clear();
	requests = [];
	background = [];
	responses = {
		[`GET ${SITE}/members/.well-known/jwks.json`]: () => Response.json(jwks),
		[`GET ${SITE}/ghost/api/admin/members/`]: () =>
			Response.json({ members: [YAMADA] }),
		"POST https://id.twitch.tv/oauth2/token": () =>
			Response.json({ access_token: "twitch-token" }),
		"GET https://api.twitch.tv/helix/users": () =>
			Response.json({ data: [{ id: "tw-1" }] }),
		"POST https://discord.com/api/oauth2/token": () =>
			Response.json({ access_token: "discord-token" }),
		"GET https://discord.com/api/v10/users/@me": () =>
			Response.json({ id: "dc-1" }),
		"GET https://discord.com/api/v10/users/@me/connections": () =>
			Response.json([]),
	};
	const run = createQueue();
	app = createApp({
		config,
		db: database.db,
		// 連携直後の同期は会員の処理の中で Twitch の処理を待つため、会員の分だけを順番待ちにする
		runExclusive: (key, task) => (key === YAMADA.id ? run(task) : task()),
		waitUntil: (promise) => {
			background.push(promise);
		},
		fetch: async (input, init) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			requests.push({
				method: request.method,
				url: request.url,
				body: await request.text(),
				headers: request.headers,
			});
			const respond =
				responses[`${request.method} ${url.origin}${url.pathname}`];
			if (!respond) throw new Error(`想定外の通信: ${request.url}`);
			return respond();
		},
	});
});

/** Ghost の /members/api/session が返すものと同じ形のトークン */
const createMemberToken = (
	overrides: { scope?: string; audience?: string; expiresAt?: string } = {},
) =>
	new SignJWT({ scope: overrides.scope ?? "members:identity" })
		.setProtectedHeader({ alg: "RS512", kid: "ghost-key" })
		.setSubject(YAMADA.email)
		.setIssuer(MEMBERS_API)
		.setAudience(overrides.audience ?? MEMBERS_API)
		.setIssuedAt()
		.setExpirationTime(overrides.expiresAt ?? "10m")
		.sign(keys.privateKey);

const callApi = async (method: string, path: string, token?: string) =>
	app(
		new Request(`${SITE}/connect/api${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${token ?? (await createMemberToken())}`,
			},
		}),
	);

/** 連携を始め、認可画面の URL と、ブラウザに保存される Cookie を返す */
const startConnect = async (provider: "twitch" | "discord") => {
	const response = await callApi("POST", `/${provider}/start`);
	expect(response.status).toBe(200);
	const { authorizeUrl } = (await response.json()) as { authorizeUrl: string };
	const setCookie = response.headers.get("Set-Cookie") ?? "";
	return {
		authorizeUrl: new URL(authorizeUrl),
		setCookie,
		cookie: setCookie.split(";")[0] ?? "",
	};
};

/** 認可画面から戻ってきたときのアクセス */
const returnFrom = (
	provider: "twitch" | "discord",
	query: Record<string, string>,
	cookie = "",
) =>
	app(
		new Request(
			`${SITE}/connect/api/${provider}/callback?${new URLSearchParams(query)}`,
			{ headers: { Cookie: cookie } },
		),
	);

/** 連携の開始から戻りまでを通しで行う */
const connect = async (provider: "twitch" | "discord") => {
	const { authorizeUrl, cookie } = await startConnect(provider);
	const state = authorizeUrl.searchParams.get("state") ?? "";
	return returnFrom(provider, { code: "認可コード", state }, cookie);
};

const locationOf = (response: Response) => {
	expect(response.status).toBe(302);
	return response.headers.get("Location");
};

describe("本人確認", () => {
	it("ログイン中の会員には連携の状態を返す", async () => {
		await store.linkAccount(YAMADA.id, "twitch", "tw-1");
		const response = await callApi("GET", "/status");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ twitch: true, discord: false });
		expect(response.headers.get("Cache-Control")).toBe("no-store");
	});

	it("トークンが無ければ 401 を返す", async () => {
		const response = await app(new Request(`${SITE}/connect/api/status`));
		expect(response.status).toBe(401);
	});

	it.each([
		["期限切れ", { expiresAt: "-1m" }],
		["別サイト向け", { audience: "https://other.test/members/api" }],
		["読み取り専用（entitlement）", { scope: "members:entitlements:read" }],
	])("%sのトークンは 401 を返す", async (_, overrides) => {
		const token = await createMemberToken(overrides);
		expect((await callApi("GET", "/status", token)).status).toBe(401);
	});

	it("Ghost 以外の鍵で署名したトークンは 401 を返す", async () => {
		const attacker = await generateKeyPair("RS512");
		const forged = await new SignJWT({ scope: "members:identity" })
			.setProtectedHeader({ alg: "RS512", kid: "ghost-key" })
			.setSubject(YAMADA.email)
			.setIssuer(MEMBERS_API)
			.setAudience(MEMBERS_API)
			.setExpirationTime("10m")
			.sign(attacker.privateKey);
		expect((await callApi("GET", "/status", forged)).status).toBe(401);
	});

	it("Ghost が別のメンバーを返したら、連携の状態を返さない", async () => {
		responses[`GET ${SITE}/ghost/api/admin/members/`] = () =>
			Response.json({
				members: [{ id: "ghost-佐藤", email: "sato@example.com" }],
			});
		expect((await callApi("GET", "/status")).status).toBe(401);
	});

	it("Ghost に接続できなければ 500 を返す（未ログインと区別する）", async () => {
		responses[`GET ${SITE}/ghost/api/admin/members/`] = () =>
			new Response("メンテナンス中", { status: 503 });
		expect((await callApi("GET", "/status")).status).toBe(500);
	});
});

describe("連携の開始", () => {
	it("Twitch の認可画面の URL を返し、Cookie をスクリプトから読めない形で保存する", async () => {
		const { authorizeUrl, setCookie } = await startConnect("twitch");
		expect(authorizeUrl.origin + authorizeUrl.pathname).toBe(
			"https://id.twitch.tv/oauth2/authorize",
		);
		expect(authorizeUrl.searchParams.get("client_id")).toBe("twitch-client");
		expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(
			`${SITE}/connect/api/twitch/callback`,
		);
		expect(authorizeUrl.searchParams.get("state")).toMatch(/.{20,}/);
		expect(setCookie).toMatch(/HttpOnly/);
		expect(setCookie).toMatch(/Secure/);
		expect(setCookie).toMatch(/SameSite=Lax/);
	});

	it("Discord にはユーザー ID と接続済みアカウントの閲覧だけを求める", async () => {
		const { authorizeUrl } = await startConnect("discord");
		expect(authorizeUrl.searchParams.get("scope")).toBe("identify connections");
	});
});

describe("Twitch の連携", () => {
	it("認可されたアカウントを保存し、連携ページへ戻す", async () => {
		expect(locationOf(await connect("twitch"))).toBe(
			`${SITE}/connect/?provider=twitch&result=linked`,
		);
		expect(await store.find(YAMADA.id)).toMatchObject({ twitchUserId: "tw-1" });
	});

	it("認可コードを、開始時と同じ redirect_uri でトークンに交換する", async () => {
		await connect("twitch");
		const exchange = requests.find((r) => r.url.endsWith("/oauth2/token"));
		expect(Object.fromEntries(new URLSearchParams(exchange?.body))).toEqual({
			client_id: "twitch-client",
			client_secret: "twitch-secret",
			code: "認可コード",
			grant_type: "authorization_code",
			redirect_uri: `${SITE}/connect/api/twitch/callback`,
		});
	});

	it("ほかの会員が使っているアカウントは連携せず、理由を伝える", async () => {
		await store.linkAccount("ghost-佐藤", "twitch", "tw-1");
		expect(locationOf(await connect("twitch"))).toBe(
			`${SITE}/connect/?provider=twitch&result=used-by-another-member`,
		);
		expect(await store.find(YAMADA.id)).toBeNull();
	});
});

describe("Discord の連携", () => {
	const setConnections = (connections: object[]) => {
		responses["GET https://discord.com/api/v10/users/@me/connections"] = () =>
			Response.json(connections);
	};
	const twitchConnection = { type: "twitch", id: "tw-1", verified: true };

	it("Discord に接続済みの Twitch アカウントもまとめて連携する", async () => {
		setConnections([
			{ type: "github", id: "gh-1", verified: true },
			twitchConnection,
		]);
		expect(locationOf(await connect("discord"))).toBe(
			`${SITE}/connect/?provider=discord&result=linked`,
		);
		expect(await store.find(YAMADA.id)).toMatchObject({
			discordUserId: "dc-1",
			twitchUserId: "tw-1",
		});
	});

	it.each([
		["未確認の接続", [{ ...twitchConnection, verified: false }]],
		["取り消された接続", [{ ...twitchConnection, revoked: true }]],
		["2つの接続", [twitchConnection, { ...twitchConnection, id: "tw-2" }]],
	])("%sの場合は Discord だけを連携する", async (_, connections) => {
		setConnections(connections);
		await connect("discord");
		expect(await store.find(YAMADA.id)).toMatchObject({
			discordUserId: "dc-1",
			twitchUserId: null,
		});
	});

	it("連携済みの Twitch アカウントは、Discord 側の接続で置き換えない", async () => {
		await store.linkAccount(YAMADA.id, "twitch", "本人が選んだアカウント");
		setConnections([twitchConnection]);
		await connect("discord");
		expect(await store.find(YAMADA.id)).toMatchObject({
			discordUserId: "dc-1",
			twitchUserId: "本人が選んだアカウント",
		});
	});

	it("Discord を連携できなければ、Twitch も連携しない", async () => {
		await store.linkAccount("ghost-佐藤", "discord", "dc-1");
		setConnections([twitchConnection]);
		await connect("discord");
		expect(await store.find(YAMADA.id)).toBeNull();
	});
});

it("別々のタブで同時に始めても、それぞれ連携できる", async () => {
	const twitch = await startConnect("twitch");
	const discord = await startConnect("discord");
	// ブラウザは、名前が同じ Cookie を新しい値で上書きする
	const cookies = new Map(
		[twitch.cookie, discord.cookie].map((pair) => {
			const [name = "", value = ""] = pair.split("=");
			return [name, value];
		}),
	);
	const send = async (provider: "twitch" | "discord", authorizeUrl: URL) => {
		const response = await returnFrom(
			provider,
			{
				code: "認可コード",
				state: authorizeUrl.searchParams.get("state") ?? "",
			},
			[...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
		);
		// 使い終わった Cookie をブラウザから消す（Max-Age=0）
		const removed = response.headers.get("Set-Cookie")?.split("=")[0];
		if (removed) cookies.delete(removed);
	};
	await send("twitch", twitch.authorizeUrl);
	await send("discord", discord.authorizeUrl);

	expect(await store.find(YAMADA.id)).toMatchObject({
		twitchUserId: "tw-1",
		discordUserId: "dc-1",
	});
	expect(cookies.size).toBe(0);
});

describe("認可画面から不正に戻ってきたとき", () => {
	const FAILED = `${SITE}/connect/?provider=twitch&result=failed`;

	it("Cookie が無ければ連携しない（他人が作った URL を開かせる攻撃を防ぐ）", async () => {
		const { authorizeUrl } = await startConnect("twitch");
		const state = authorizeUrl.searchParams.get("state") ?? "";
		const response = await returnFrom("twitch", { code: "認可コード", state });
		expect(locationOf(response)).toBe(FAILED);
		expect(await store.find(YAMADA.id)).toBeNull();
	});

	it("state が Cookie と違えば連携しない", async () => {
		const { cookie } = await startConnect("twitch");
		const response = await returnFrom(
			"twitch",
			{ code: "認可コード", state: "攻撃者の state" },
			cookie,
		);
		expect(locationOf(response)).toBe(FAILED);
		expect(await store.find(YAMADA.id)).toBeNull();
	});

	it("別のサービス向けに始めた連携は受け付けない", async () => {
		const { authorizeUrl, cookie } = await startConnect("discord");
		const state = authorizeUrl.searchParams.get("state") ?? "";
		const response = await returnFrom(
			"twitch",
			{ code: "認可コード", state },
			cookie,
		);
		expect(locationOf(response)).toBe(FAILED);
		expect(await store.find(YAMADA.id)).toBeNull();
	});

	it("トークンの交換に失敗したら連携しない", async () => {
		responses["POST https://id.twitch.tv/oauth2/token"] = () =>
			Response.json({ message: "Invalid authorization code" }, { status: 400 });
		expect(locationOf(await connect("twitch"))).toBe(FAILED);
		expect(await store.find(YAMADA.id)).toBeNull();
	});

	it("本人が認可を断ったら、失敗ではなく取り消しとして戻す", async () => {
		const { authorizeUrl, cookie } = await startConnect("twitch");
		const state = authorizeUrl.searchParams.get("state") ?? "";
		const response = await returnFrom(
			"twitch",
			{ error: "access_denied", state },
			cookie,
		);
		expect(locationOf(response)).toBe(
			`${SITE}/connect/?provider=twitch&result=cancelled`,
		);
	});
});

describe("連携の解除", () => {
	const ROLE_URL =
		"https://discord.com/api/v10/guilds/guild-1/members/dc-1/roles/role-1";

	it("Twitch の連携を外す", async () => {
		await store.linkAccount(YAMADA.id, "twitch", "tw-1");
		expect((await callApi("DELETE", "/twitch")).status).toBe(204);
		expect(await store.find(YAMADA.id)).toMatchObject({ twitchUserId: null });
	});

	it("Discord はロールを外してから連携を外す", async () => {
		await store.linkAccount(YAMADA.id, "discord", "dc-1");
		responses[`DELETE ${ROLE_URL}`] = () => new Response(null, { status: 204 });

		expect((await callApi("DELETE", "/discord")).status).toBe(204);
		const removal = requests.find((r) => r.url === ROLE_URL);
		expect(removal?.headers.get("Authorization")).toBe("Bot bot-token");
		expect(await store.find(YAMADA.id)).toMatchObject({ discordUserId: null });
	});

	it("ロールを外せなければ、やり直せるように連携を残す", async () => {
		await store.linkAccount(YAMADA.id, "discord", "dc-1");
		responses[`DELETE ${ROLE_URL}`] = () =>
			Response.json({ code: 50013 }, { status: 403 });

		expect((await callApi("DELETE", "/discord")).status).toBe(500);
		expect(await store.find(YAMADA.id)).toMatchObject({
			discordUserId: "dc-1",
		});
	});

	it("すでにサーバーを抜けている人は、そのまま連携を外す", async () => {
		await store.linkAccount(YAMADA.id, "discord", "dc-1");
		responses[`DELETE ${ROLE_URL}`] = () =>
			Response.json({ code: 10007 }, { status: 404 });

		expect((await callApi("DELETE", "/discord")).status).toBe(204);
		expect(await store.find(YAMADA.id)).toMatchObject({ discordUserId: null });
	});

	it("連携していなければ何もせず成功する", async () => {
		expect((await callApi("DELETE", "/discord")).status).toBe(204);
	});
});

it("知らないパスやメソッドは 404 を返す", async () => {
	expect((await callApi("GET", "/youtube/start")).status).toBe(404);
	expect((await callApi("GET", "/twitch/start")).status).toBe(404);
});

describe("連携した直後の同期", () => {
	const memberUrl = `${SITE}/ghost/api/admin/members/${YAMADA.id}/`;
	const discordMemberUrl =
		"https://discord.com/api/v10/guilds/guild-1/members/dc-1";

	it("Discord を連携した有料会員に、すぐロールを付ける", async () => {
		responses[`GET ${encodeURI(memberUrl)}`] = () =>
			Response.json({
				members: [{ ...YAMADA, status: "paid", tiers: [], subscriptions: [] }],
			});
		responses[`GET ${discordMemberUrl}`] = () =>
			Response.json({ user: { id: "dc-1" }, roles: [] });
		responses[`PUT ${discordMemberUrl}/roles/role-1`] = () =>
			new Response(null, { status: 204 });

		await connect("discord");
		await Promise.all(background);
		expect(requests.at(-1)).toMatchObject({
			method: "PUT",
			url: `${discordMemberUrl}/roles/role-1`,
		});
	});

	it("同期に失敗しても、連携は成功として扱う", async () => {
		expect(locationOf(await connect("twitch"))).toBe(
			`${SITE}/connect/?provider=twitch&result=linked`,
		);
		await expect(Promise.all(background)).resolves.toBeDefined();
		expect(console.error).toHaveBeenCalled();
	});
});

describe("配信者の認可", () => {
	const authorize = async () => {
		const started = await app(
			new Request(`${SITE}/connect/api/broadcaster/start`),
		);
		const url = new URL(locationOf(started) ?? "");
		const cookie = started.headers.get("Set-Cookie")?.split(";")[0] ?? "";
		return { url, cookie };
	};
	const finish = (state: string, cookie: string) =>
		app(
			new Request(
				`${SITE}/connect/api/broadcaster/callback?${new URLSearchParams({ code: "認可コード", state })}`,
				{ headers: { Cookie: cookie } },
			),
		);
	const savedTokens = async () =>
		(await database.db.prepare("SELECT * FROM twitch_authorization").all())
			.results;

	beforeEach(() => {
		responses["POST https://id.twitch.tv/oauth2/token"] = () =>
			Response.json({
				access_token: "a",
				refresh_token: "refresh-1",
				expires_in: 14400,
			});
	});

	it("配信者のアカウントなら、更新用のトークンを保存する", async () => {
		responses["GET https://api.twitch.tv/helix/users"] = () =>
			Response.json({ data: [{ id: "broadcaster-1" }] });
		const { url, cookie } = await authorize();
		expect(url.searchParams.get("scope")).toBe("channel:read:subscriptions");
		expect(url.searchParams.get("redirect_uri")).toBe(
			`${SITE}/connect/api/broadcaster/callback`,
		);
		const response = await finish(url.searchParams.get("state") ?? "", cookie);
		expect(response.status).toBe(200);
		expect(await savedTokens()).toMatchObject([
			{ broadcaster_id: "broadcaster-1", refresh_token: "refresh-1" },
		]);
	});

	it("配信者以外のアカウントなら、保存しない", async () => {
		const { url, cookie } = await authorize();
		const response = await finish(url.searchParams.get("state") ?? "", cookie);
		expect(response.status).toBe(403);
		expect(await savedTokens()).toEqual([]);
	});

	it("自分で始めていない認可は、保存しない", async () => {
		const { url } = await authorize();
		const response = await finish(url.searchParams.get("state") ?? "", "");
		expect(response.status).toBe(400);
		expect(await savedTokens()).toEqual([]);
	});

	it("会員の連携で受け取った Cookie では、配信者の認可を完了できない", async () => {
		const { authorizeUrl, cookie } = await startConnect("twitch");
		const state = authorizeUrl.searchParams.get("state") ?? "";
		expect((await finish(state, cookie)).status).toBe(400);
	});
});
