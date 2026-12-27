/**
 * 同期（createSync）のテスト
 *
 * Ghost・Twitch・Discord は、変更を覚えておく偽物に差し替える。D1 への保存は実物で動かす。
 * 何を変更すべきかの細かい規則は plan.test.ts で検証し、ここでは取得と適用を検証する。
 */
import type { D1Database } from "@cloudflare/workers-types";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { createQueue, type Queue, type RunExclusive } from "./exclusive";
import { createLinkStore, type LinkStore } from "./link-store";
import { createSync, type SyncConfig } from "./sync";
import { createTestDatabase, type TestDatabase } from "./test-database";

const SITE = "https://hanatane.test";
const COFFEE = "tier-coffee";
const GENAI = "tier-genai";
const YAMADA = "ghost-yamada";
const SATO = "ghost-sato";

const config: SyncConfig = {
	SYNC_MODE: "apply",
	GHOST_URL: SITE,
	GHOST_ADMIN_API_KEY: `key-id:${"ab".repeat(32)}`,
	GHOST_COFFEE_TIER_ID: COFFEE,
	TWITCH_CLIENT_ID: "twitch-client",
	TWITCH_CLIENT_SECRET: "twitch-secret",
	TWITCH_BROADCASTER_ID: "broadcaster-1",
	DISCORD_BOT_TOKEN: "bot-token",
	DISCORD_GUILD_ID: "guild-1",
	DISCORD_SUBSCRIBER_ROLE_ID: "role-1",
};

interface FakeMember {
	id: string;
	email: string;
	status: string;
	tiers: { id: string; expiry_at: string | null }[];
	subscriptions: {
		id: string;
		status: string;
		price: { tier: { tier_id: string } } | null;
	}[];
}

/** 外部サービスの状態 */
let world: {
	members: Map<string, FakeMember>;
	twitchSubscribers: string[];
	refreshToken: string;
	/** Discord の参加者 ID と、付いているロール */
	discordRoles: Map<string, Set<string>>;
};
/** 変更のリクエスト（読み取りは含まない） */
let writes: string[];
/** 特定のリクエストだけ応答を変える。キーは「メソッド パス」の先頭 */
let overrides: Record<string, () => Response>;
let database: TestDatabase;
let db: D1Database;
let store: LinkStore;
let runExclusive: RunExclusive;

const createMember = (
	id: string,
	overrides: Partial<FakeMember> = {},
): FakeMember => ({
	id,
	email: `${id}@example.com`,
	status: "free",
	tiers: [],
	subscriptions: [],
	...overrides,
});

const notFound = (body: object) => Response.json(body, { status: 404 });

/** 1ページに2件ずつ返す Twitch のサブスク一覧 */
function respondTwitchSubscriptions(url: URL): Response {
	const userId = url.searchParams.get("user_id");
	const ids = world.twitchSubscribers;
	if (userId) {
		return Response.json({
			data: ids.filter((id) => id === userId).map((id) => ({ user_id: id })),
		});
	}
	const start = Number(url.searchParams.get("after") ?? 0);
	const data = ids.slice(start, start + 2).map((id) => ({ user_id: id }));
	// 本物と同じく、最後のページにもカーソルが付き、その次は空になる
	return Response.json({
		data,
		pagination: data.length > 0 ? { cursor: String(start + 2) } : {},
	});
}

function respondGhost(method: string, url: URL, body: string): Response {
	const id = url.pathname.match(/\/members\/([^/]+)\/$/)?.[1];
	if (!id) {
		const ids = url.searchParams.get("filter")?.match(/ghost-\w+/g) ?? [];
		return Response.json({
			members: ids
				.flatMap((value) => world.members.get(value) ?? [])
				.map((member) => ({
					...member,
					// 本物と同じく、一覧では include を指定しないとティアを返さない
					tiers:
						url.searchParams.get("include") === "tiers"
							? member.tiers
							: undefined,
				})),
		});
	}
	const member = world.members.get(id);
	if (!member) return notFound({ errors: [{ type: "NotFoundError" }] });
	if (method === "PUT") {
		const { tiers } = JSON.parse(body).members[0];
		member.tiers = tiers;
		if (member.status !== "paid") {
			member.status = tiers.length > 0 ? "comped" : "free";
		}
	}
	// 期限は、Ghost のデータベースの種類によって文字列か数値（ミリ秒）で返る。こちらは数値にする
	const tiers = member.tiers.map((tier) => ({
		...tier,
		expiry_at: tier.expiry_at && Date.parse(tier.expiry_at),
	}));
	return Response.json({ members: [{ ...member, tiers }] });
}

function respondDiscord(method: string, url: URL): Response {
	const [userId, , roleId] =
		url.pathname.split("/members")[1]?.split("/").slice(1) ?? [];
	if (!userId) {
		const after = BigInt(url.searchParams.get("after") ?? 0);
		const limit = Number(url.searchParams.get("limit"));
		return Response.json(
			[...world.discordRoles]
				.filter(([id]) => BigInt(id) > after)
				.slice(0, limit)
				.map(([id, roles]) => ({ user: { id }, roles: [...roles] })),
		);
	}
	const roles = world.discordRoles.get(userId);
	if (!roles) return notFound({ code: 10007, message: "Unknown Member" });
	if (!roleId)
		return Response.json({ user: { id: userId }, roles: [...roles] });
	if (method === "PUT") roles.add(roleId);
	if (method === "DELETE") roles.delete(roleId);
	return new Response(null, { status: 204 });
}

const fakeFetch = async (input: string, init?: RequestInit) => {
	const request = new Request(input, init);
	const url = new URL(input);
	const body = await request.text();
	const route = `${request.method} ${url.pathname}`;
	if (request.method !== "GET" && url.host !== "id.twitch.tv") {
		writes.push(route);
	}
	const override = Object.keys(overrides).find((key) => route.startsWith(key));
	if (override) return overrides[override]?.() as Response;

	switch (url.host) {
		case "id.twitch.tv": {
			const params = new URLSearchParams(body);
			if (params.get("refresh_token") !== world.refreshToken) {
				return Response.json({ message: "Invalid" }, { status: 400 });
			}
			// 更新するたびに、古いトークンは使えなくなる
			world.refreshToken += "+";
			return Response.json({
				access_token: "access",
				refresh_token: world.refreshToken,
				expires_in: 14400,
			});
		}
		case "api.twitch.tv":
			return respondTwitchSubscriptions(url);
		case "discord.com":
			return respondDiscord(request.method, url);
		case "hanatane.test":
			return respondGhost(request.method, url, body);
		default:
			throw new Error(`想定外の通信: ${input}`);
	}
};

const createTestSync = (mode: string = "apply") =>
	createSync({
		config: { ...config, SYNC_MODE: mode },
		db,
		fetch: fakeFetch,
		runExclusive,
	});

const hasRole = (userId: string) =>
	world.discordRoles.get(userId)?.has("role-1");

beforeAll(async () => {
	database = await createTestDatabase();
	db = database.db;
	store = createLinkStore(db);
});
afterAll(() => database.dispose());

beforeEach(async () => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	await database.clear();
	await db
		.prepare(
			"INSERT INTO twitch_authorization (broadcaster_id, refresh_token) VALUES ('broadcaster-1', 'r')",
		)
		.run();
	world = {
		members: new Map([[YAMADA, createMember(YAMADA)]]),
		twitchSubscribers: ["901", "902", "903", "101"],
		refreshToken: "r",
		discordRoles: new Map([["501", new Set<string>()]]),
	};
	writes = [];
	overrides = {};
	const queues = new Map<string, Queue>();
	runExclusive = (key, task) => {
		const run = queues.get(key) ?? createQueue();
		queues.set(key, run);
		return run(task);
	};
	await store.linkAccount(YAMADA, "twitch", "101");
	await store.linkAccount(YAMADA, "discord", "501");
});

describe("全員の同期", () => {
	it("Twitch サブスク中の人に Coffee Supporter とロールを付け、期限を記録する", async () => {
		await createTestSync().syncAll();

		const member = world.members.get(YAMADA);
		expect(member?.tiers).toMatchObject([{ id: COFFEE }]);
		expect(hasRole("501")).toBe(true);
		const link = await store.find(YAMADA);
		expect(link?.pendingGrantExpiresAt).toBeNull();
		expect(link?.grantExpiresAt?.toISOString()).toBe(
			new Date(member?.tiers[0]?.expiry_at ?? "").toISOString(),
		);
	});

	it("変更が要らなければ、何も書き込まない", async () => {
		await createTestSync().syncAll();
		writes = [];
		await createTestSync().syncAll();
		expect(writes).toEqual([]);
	});

	it("サブスクが終わったら、付与とロールと記録を消す", async () => {
		await createTestSync().syncAll();
		world.twitchSubscribers = ["901"];
		await createTestSync().syncAll();

		expect(world.members.get(YAMADA)?.tiers).toEqual([]);
		expect(hasRole("501")).toBe(false);
		expect((await store.find(YAMADA))?.grantExpiresAt).toBeNull();
	});

	it("有料会員にはロールだけを付ける", async () => {
		world.members.set(
			YAMADA,
			createMember(YAMADA, {
				status: "paid",
				tiers: [{ id: COFFEE, expiry_at: null }],
				subscriptions: [
					{
						id: "sub_1",
						status: "active",
						price: { tier: { tier_id: COFFEE } },
					},
					{ id: "sub_2", status: "canceled", price: null },
				],
			}),
		);
		await createTestSync().syncAll();
		expect(writes).toEqual([
			"PUT /api/v10/guilds/guild-1/members/501/roles/role-1",
		]);
	});

	it("Ghost から削除された会員は、ロールを外してから連携を消す", async () => {
		world.members.clear();
		world.discordRoles.set("501", new Set(["role-1"]));
		await createTestSync().syncAll();
		expect(hasRole("501")).toBe(false);
		expect(await store.find(YAMADA)).toBeNull();
	});

	it("削除された会員のロールを確認できなければ、連携を残す", async () => {
		world.members.clear();
		overrides["GET /api/v10/guilds/guild-1/members"] = () =>
			new Response("", { status: 503 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(await store.find(YAMADA)).not.toBeNull();
	});

	it("一覧の取得後にロールが付いても、資格が無ければ外す", async () => {
		// 一覧の時点では、付与の対象でロールは無い
		overrides["GET /ghost/api/admin/members/"] = () => {
			delete overrides["GET /ghost/api/admin/members/"];
			return Response.json({
				members: [createMember(YAMADA, { status: "paid" })],
			});
		};
		world.twitchSubscribers = [];
		// 処理の順番が来るまでに、ほかの処理がロールを付け、有料資格も無くなった
		const waiting = runExclusive(YAMADA, async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			world.discordRoles.get("501")?.add("role-1");
		});
		await Promise.all([waiting, createTestSync().syncAll()]);
		expect(hasRole("501")).toBe(false);
	});

	it("一覧に無くても、個別に取得できた会員の連携は消さない", async () => {
		overrides["GET /ghost/api/admin/members/"] = () => {
			// 一覧の1回だけ空にする
			delete overrides["GET /ghost/api/admin/members/"];
			return Response.json({ members: [] });
		};
		await createTestSync().syncAll();
		expect(await store.find(YAMADA)).not.toBeNull();
	});

	it("会員が存在しないと確認できない 404 では、連携を消さない", async () => {
		world.members.clear();
		overrides[`GET /ghost/api/admin/members/${YAMADA}/`] = () =>
			new Response("<html>", { status: 404 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(await store.find(YAMADA)).not.toBeNull();
	});

	it("直前に管理者が付けたティアを、古い一覧で消さない", async () => {
		const stale = structuredClone(world.members.get(YAMADA));
		overrides["GET /ghost/api/admin/members/"] = () => {
			delete overrides["GET /ghost/api/admin/members/"];
			// 一覧を取得した直後に、管理者が GenAI を付けた
			world.members.set(
				YAMADA,
				createMember(YAMADA, {
					status: "comped",
					tiers: [{ id: GENAI, expiry_at: null }],
				}),
			);
			return Response.json({ members: [stale] });
		};
		await createTestSync().syncAll();
		expect(world.members.get(YAMADA)?.tiers).toEqual([
			{ id: GENAI, expiry_at: null },
		]);
	});
});

describe("一部が失敗したとき", () => {
	it("Twitch の一覧を途中で取得できなければ付与を変えず、失敗として終わる", async () => {
		await createTestSync().syncAll();
		writes = [];
		overrides["GET /helix/subscriptions"] = () =>
			new Response("", { status: 503 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(writes).toEqual([]);
		expect(hasRole("501")).toBe(true);
	});

	it("Twitch が未認可なら付与を変えず、失敗として終わる", async () => {
		await db.prepare("DELETE FROM twitch_authorization").run();
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(writes).toEqual([]);
	});

	it("Discord の一覧を取得できなくても、Ghost の付与は行う", async () => {
		overrides["GET /api/v10/guilds/guild-1/members"] = () =>
			new Response("", { status: 403 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(world.members.get(YAMADA)?.tiers).toMatchObject([{ id: COFFEE }]);
	});

	it("1人の更新に失敗しても、ほかの人は同期する", async () => {
		world.members.set(SATO, createMember(SATO));
		await store.linkAccount(SATO, "twitch", "902");
		overrides[`PUT /ghost/api/admin/members/${SATO}/`] = () =>
			new Response("", { status: 500 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		expect(world.members.get(YAMADA)?.tiers).toMatchObject([{ id: COFFEE }]);
	});

	it("Ghost の更新後に記録の確定に失敗しても、次の同期で自分の付与だと分かる", async () => {
		overrides[`PUT /ghost/api/admin/members/${YAMADA}/`] = () => {
			delete overrides[`PUT /ghost/api/admin/members/${YAMADA}/`];
			// Ghost には届いたが、応答が返らなかった
			throw new Error("接続が切れました");
		};
		await expect(createTestSync().syncAll()).rejects.toThrow();
		const pending = (await store.find(YAMADA))?.pendingGrantExpiresAt;
		world.members.set(
			YAMADA,
			createMember(YAMADA, {
				status: "comped",
				tiers: [{ id: COFFEE, expiry_at: pending?.toISOString() ?? null }],
			}),
		);
		world.twitchSubscribers = [];
		await createTestSync().syncAll();
		expect(world.members.get(YAMADA)?.tiers).toEqual([]);
	});
});

describe("Twitch のアクセストークン", () => {
	it("有効な間は使い回し、発行し直さない", async () => {
		await createTestSync().syncAll();
		await createTestSync().syncMember(YAMADA);
		// 発行するたびに + が増える
		expect(world.refreshToken).toBe("r+");
	});

	it("期限が切れたら発行し直す", async () => {
		await createTestSync().syncAll();
		await db
			.prepare("UPDATE twitch_authorization SET access_token_expires_at = ?1")
			.bind(new Date().toISOString())
			.run();
		await createTestSync().syncAll();
		expect(world.refreshToken).toBe("r++");
	});

	it("期限前に無効になったら、次の同期で発行し直す", async () => {
		await createTestSync().syncAll();
		overrides["GET /helix/subscriptions"] = () =>
			new Response("", { status: 401 });
		await expect(createTestSync().syncAll()).rejects.toThrow();
		overrides = {};
		await createTestSync().syncAll();
		expect(world.refreshToken).toBe("r++");
	});
});

describe("ログのみのモード", () => {
	it("変更内容をログに出し、何も書き込まない", async () => {
		await createTestSync("log").syncAll();
		await createTestSync("log").syncMember(YAMADA);
		expect(writes).toEqual([]);
		expect((await store.find(YAMADA))?.pendingGrantExpiresAt).toBeNull();
		expect(console.log).toHaveBeenCalledWith(
			expect.objectContaining({
				memberId: YAMADA,
				mode: "log",
				ghost: "grant",
				discord: "add-role",
			}),
		);
	});

	it("モードの指定を間違えたら、同期を始めない", () => {
		expect(() => createTestSync("aply")).toThrow("SYNC_MODE");
	});
});

describe("1人の同期", () => {
	it("連携した人の付与とロールをすぐに反映する", async () => {
		await createTestSync().syncMember(YAMADA);
		expect(world.members.get(YAMADA)?.tiers).toMatchObject([{ id: COFFEE }]);
		expect(hasRole("501")).toBe(true);
	});

	it("サーバーに参加していない人には、ロールを付けない", async () => {
		world.discordRoles.clear();
		await createTestSync().syncMember(YAMADA);
		expect(world.members.get(YAMADA)?.tiers).toMatchObject([{ id: COFFEE }]);
	});

	it("連携していない会員には何もしない", async () => {
		await createTestSync().syncMember("ghost-unknown");
		expect(writes).toEqual([]);
	});

	it("全員の同期と重なっても、Ghost の更新は1回だけにする", async () => {
		const sync = createTestSync();
		await Promise.all([sync.syncAll(), sync.syncMember(YAMADA)]);
		expect(writes.filter((route) => route.includes("/ghost/"))).toHaveLength(1);
	});
});
