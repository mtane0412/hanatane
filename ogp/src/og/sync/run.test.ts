/**
 * 事前生成の実行フロー（取得 → 描画 → アップロード → og_image 設定）のテスト
 */
import { describe, expect, it, vi } from "vitest";
import type { GhostAdminClient } from "./ghost-admin";
import type { GhostPost } from "./plan";
import { syncOgImages } from "./run";

const 記事一覧: GhostPost[] = [
	{
		id: "p1",
		slug: "first",
		title: "一つ目",
		updated_at: "2026-09-09T10:00:00.000Z",
		feature_image: null,
		og_image: null,
		twitter_image: null,
	},
	{
		id: "p2",
		slug: "second",
		title: "二つ目",
		updated_at: "2026-09-09T11:00:00.000Z",
		feature_image: null,
		og_image: null,
		twitter_image: null,
	},
];

function createFakeClient(posts: GhostPost[]): GhostAdminClient {
	return {
		listPostsNeedingOgImage: vi.fn(async () => posts),
		listPostsWithoutFeatureImage: vi.fn(async () => posts),
		uploadImage: vi.fn(
			async (_png: Uint8Array, filename: string) =>
				`https://hanatane.net/content/images/${filename}`,
		),
		setSocialImages: vi.fn(async () => undefined),
	};
}

const 描画 = vi.fn(async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

describe("syncOgImages", () => {
	it("対象記事ごとに描画・アップロード・og_image 設定を行う", async () => {
		const client = createFakeClient(記事一覧);
		const result = await syncOgImages({
			client,
			render: 描画,
			dryRun: false,
			log: () => {},
		});
		expect(result.updated).toEqual(["first", "second"]);
		expect(client.uploadImage).toHaveBeenCalledTimes(2);
		expect(client.uploadImage).toHaveBeenCalledWith(
			expect.any(Uint8Array),
			"og-first.png",
		);
		expect(client.setSocialImages).toHaveBeenCalledWith(
			記事一覧[0],
			"https://hanatane.net/content/images/og-first.png",
		);
		expect(描画).toHaveBeenCalledWith({ title: "一つ目" });
	});

	it("dryRun では描画もアップロードも更新も行わず対象だけ返す", async () => {
		const client = createFakeClient(記事一覧);
		const render = vi.fn(async () => new Uint8Array());
		const result = await syncOgImages({
			client,
			render,
			dryRun: true,
			log: () => {},
		});
		expect(result.updated).toEqual([]);
		expect(result.planned).toEqual(["first", "second"]);
		expect(render).not.toHaveBeenCalled();
		expect(client.uploadImage).not.toHaveBeenCalled();
		expect(client.setSocialImages).not.toHaveBeenCalled();
	});

	it("og_image だけ設定済みの記事は再生成せず、既存 URL を twitter_image にも設定する", async () => {
		const 生成済み = {
			...記事一覧[0],
			og_image: "https://hanatane.net/content/images/og-first.png",
		};
		const client = createFakeClient([生成済み]);
		const render = vi.fn(async () => new Uint8Array());
		const result = await syncOgImages({
			client,
			render,
			dryRun: false,
			log: () => {},
		});
		expect(result.updated).toEqual(["first"]);
		expect(render).not.toHaveBeenCalled();
		expect(client.uploadImage).not.toHaveBeenCalled();
		expect(client.setSocialImages).toHaveBeenCalledWith(
			生成済み,
			"https://hanatane.net/content/images/og-first.png",
		);
	});

	it("対象が無ければ何もしない", async () => {
		const client = createFakeClient([]);
		const result = await syncOgImages({
			client,
			render: 描画,
			dryRun: false,
			log: () => {},
		});
		expect(result.updated).toEqual([]);
	});

	it("regenerate では生成済みの画像を再利用せず、描き直した画像に差し替える", async () => {
		const 生成済み = {
			...記事一覧[0],
			og_image: "https://hanatane.net/content/images/2026/09/og-first.png",
			twitter_image:
				"https://hanatane.net/content/images/2026/09/og-first-1.png",
		};
		const 手作り = {
			...記事一覧[1],
			og_image: "https://hanatane.net/content/images/2025/12/ogp-1.png",
		};
		const client = createFakeClient([生成済み, 手作り]);
		const logs: string[] = [];
		const result = await syncOgImages({
			client,
			render: 描画,
			dryRun: false,
			regenerate: true,
			log: (message) => logs.push(message),
		});
		expect(client.listPostsNeedingOgImage).not.toHaveBeenCalled();
		expect(result.updated).toEqual(["first"]);
		expect(client.setSocialImages).toHaveBeenCalledExactlyOnceWith(
			生成済み,
			"https://hanatane.net/content/images/og-first.png",
		);
		// 元に戻せるよう、差し替える前の URL を欄ごとにログへ残す
		expect(logs.join("\n")).toContain(`og_image=${生成済み.og_image}`);
		expect(logs.join("\n")).toContain(
			`twitter_image=${生成済み.twitter_image}`,
		);
	});
});
