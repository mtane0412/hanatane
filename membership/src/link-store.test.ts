/**
 * 連携情報の保存（LinkStore）のテスト
 *
 * 本番と同じスキーマのローカルの D1（test-database.ts）で読み書きを検証する。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLinkStore, type LinkStore } from "./link-store";
import { createTestDatabase, type TestDatabase } from "./test-database";

const YAMADA = "ghost-山田";
const SATO = "ghost-佐藤";

let database: TestDatabase;
let store: LinkStore;

beforeAll(async () => {
	database = await createTestDatabase();
	store = createLinkStore(database.db);
});

beforeEach(() => database.clear());
afterAll(() => database.dispose());

describe("アカウントの連携", () => {
	it("Twitch と Discord を同じメンバーに順に連携できる", async () => {
		expect(await store.linkAccount(YAMADA, "twitch", "tw-1")).toBe("linked");
		expect(await store.linkAccount(YAMADA, "discord", "dc-1")).toBe("linked");
		expect(await store.list()).toEqual([
			{
				ghostMemberId: YAMADA,
				twitchUserId: "tw-1",
				discordUserId: "dc-1",
				grantExpiresAt: null,
				pendingGrantExpiresAt: null,
			},
		]);
	});

	it("同じアカウントをもう一度連携しても成功する", async () => {
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		expect(await store.linkAccount(YAMADA, "twitch", "tw-1")).toBe("linked");
	});

	it.each(["twitch", "discord"] as const)(
		"ほかのメンバーが使っている %s アカウントは連携できない",
		async (provider) => {
			await store.linkAccount(YAMADA, provider, "共有アカウント");
			expect(await store.linkAccount(SATO, provider, "共有アカウント")).toBe(
				"used-by-another-member",
			);
			expect((await store.list()).map((link) => link.ghostMemberId)).toEqual([
				YAMADA,
			]);
		},
	);

	it("別のアカウントへ替えるには、先に連携を外す必要がある", async () => {
		await store.linkAccount(YAMADA, "discord", "古いアカウント");
		expect(await store.linkAccount(YAMADA, "discord", "新しいアカウント")).toBe(
			"another-account-linked",
		);

		await store.unlinkAccount(YAMADA, "discord", "古いアカウント");
		expect(await store.linkAccount(YAMADA, "discord", "新しいアカウント")).toBe(
			"linked",
		);
	});
});

it("解除の処理中に別のアカウントへ替わっていたら、新しい連携は消さない", async () => {
	await store.linkAccount(YAMADA, "discord", "新しいアカウント");
	await store.unlinkAccount(YAMADA, "discord", "古いアカウント");
	expect((await store.list())[0]?.discordUserId).toBe("新しいアカウント");
});

describe("付与の記録", () => {
	const expiresAt = new Date("2027-01-08T00:00:00.000Z");

	it("適用待ちとして記録し、確定すると適用済みになり、消せる", async () => {
		await store.linkAccount(YAMADA, "twitch", "tw-1");

		await store.beginGrant(YAMADA, { current: null, next: expiresAt });
		expect((await store.list())[0]).toMatchObject({
			grantExpiresAt: null,
			pendingGrantExpiresAt: expiresAt,
		});

		await store.confirmGrant(YAMADA, expiresAt);
		expect((await store.list())[0]).toMatchObject({
			grantExpiresAt: expiresAt,
			pendingGrantExpiresAt: null,
		});

		await store.clearGrant(YAMADA);
		expect((await store.list())[0]).toMatchObject({
			grantExpiresAt: null,
			pendingGrantExpiresAt: null,
		});
	});

	it("延長を始めても、確定するまで適用済みの期限は残る", async () => {
		const extendedExpiresAt = new Date("2027-01-09T00:00:00.000Z");
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		await store.beginGrant(YAMADA, { current: null, next: expiresAt });
		await store.confirmGrant(YAMADA, expiresAt);
		await store.beginGrant(YAMADA, {
			current: expiresAt,
			next: extendedExpiresAt,
		});
		expect((await store.list())[0]).toMatchObject({
			grantExpiresAt: expiresAt,
			pendingGrantExpiresAt: extendedExpiresAt,
		});
	});

	it("前回の確定に失敗していても、次の延長を始めると Ghost にある期限が適用済みになる", async () => {
		const extendedExpiresAt = new Date("2027-01-09T00:00:00.000Z");
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		// Ghost には反映されたが、確定できなかった
		await store.beginGrant(YAMADA, { current: null, next: expiresAt });
		await store.beginGrant(YAMADA, {
			current: expiresAt,
			next: extendedExpiresAt,
		});
		expect((await store.list())[0]).toMatchObject({
			grantExpiresAt: expiresAt,
			pendingGrantExpiresAt: extendedExpiresAt,
		});
	});

	it("別の処理が記録した期限は確定できない", async () => {
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		await store.beginGrant(YAMADA, { current: null, next: expiresAt });
		await expect(
			store.confirmGrant(YAMADA, new Date("2027-01-09T00:00:00.000Z")),
		).rejects.toThrow();
	});

	it("適用待ちの期限が無いのに確定しようとするとエラーになる", async () => {
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		await expect(store.confirmGrant(YAMADA, expiresAt)).rejects.toThrow();
	});

	it("Twitch の連携を外しても記録は残る（次の同期で解除するため）", async () => {
		await store.linkAccount(YAMADA, "twitch", "tw-1");
		await store.beginGrant(YAMADA, { current: null, next: expiresAt });
		await store.confirmGrant(YAMADA, expiresAt);
		await store.unlinkAccount(YAMADA, "twitch", "tw-1");
		expect(await store.list()).toEqual([
			{
				ghostMemberId: YAMADA,
				twitchUserId: null,
				discordUserId: null,
				grantExpiresAt: expiresAt,
				pendingGrantExpiresAt: null,
			},
		]);
	});

	it("連携情報が無いメンバーの記録は保存できずエラーになる", async () => {
		await expect(
			store.beginGrant(YAMADA, { current: null, next: expiresAt }),
		).rejects.toThrow();
	});
});

it("1人分の連携情報を取得でき、無ければ null を返す", async () => {
	await store.linkAccount(YAMADA, "twitch", "tw-1");
	expect(await store.find(YAMADA)).toMatchObject({ twitchUserId: "tw-1" });
	expect(await store.find(SATO)).toBeNull();
});

it("連携情報を削除すると、そのメンバーの行だけが消える", async () => {
	await store.linkAccount(YAMADA, "twitch", "tw-1");
	await store.linkAccount(SATO, "twitch", "tw-2");
	await store.deleteLink(YAMADA);
	expect((await store.list()).map((link) => link.ghostMemberId)).toEqual([
		SATO,
	]);
});
