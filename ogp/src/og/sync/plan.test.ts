/**
 * 事前生成の対象選定・描画パラメータ組み立て（純粋関数）のテスト
 */
import { describe, expect, it } from "vitest";
import {
	existingSocialImage,
	type GhostPost,
	selectPostsNeedingOgImage,
	selectPostsWithGeneratedImage,
} from "./plan";

const 基本記事: GhostPost = {
	id: "post-1",
	slug: "workers-ogp",
	title: "Workers で OGP 画像を自動生成する",
	updated_at: "2026-09-09T10:00:00.000Z",
	feature_image: null,
	og_image: null,
	twitter_image: null,
};

describe("selectPostsNeedingOgImage", () => {
	it("feature_image が無く、og_image か twitter_image が未設定の記事だけを選ぶ", () => {
		const posts: GhostPost[] = [
			基本記事,
			{ ...基本記事, id: "post-2", feature_image: "https://example.com/a.jpg" },
			{ ...基本記事, id: "post-3", og_image: "https://example.com/og.png" },
			{
				...基本記事,
				id: "post-4",
				feature_image: "",
				og_image: "",
				twitter_image: "",
			},
			{
				...基本記事,
				id: "post-5",
				og_image: "https://example.com/og.png",
				twitter_image: "https://example.com/og.png",
			},
		];
		expect(selectPostsNeedingOgImage(posts).map((p) => p.id)).toEqual([
			"post-1",
			"post-3",
			"post-4",
		]);
	});
});

describe("existingSocialImage", () => {
	it("og_image、次いで twitter_image を返し、どちらも無ければ null", () => {
		expect(existingSocialImage(基本記事)).toBeNull();
		expect(
			existingSocialImage({
				...基本記事,
				twitter_image: "https://example.com/tw.png",
			}),
		).toBe("https://example.com/tw.png");
		expect(
			existingSocialImage({
				...基本記事,
				og_image: "https://example.com/og.png",
				twitter_image: "https://example.com/tw.png",
			}),
		).toBe("https://example.com/og.png");
	});
});

describe("selectPostsWithGeneratedImage", () => {
	const 生成画像 =
		"https://hanatane.net/content/images/2026/12/og-workers-ogp-1.png";
	const ogで始まる手作りの画像 =
		"https://hanatane.net/content/images/2026/12/og-cover.png";
	const 手作りの画像 =
		"https://hanatane.net/content/images/2025/12/ogp-1767186802570-1.png";

	it("自動生成した画像だけが付いた記事を選び、手作りの画像が付いた記事は選ばない", () => {
		const posts: GhostPost[] = [
			{ ...基本記事, id: "自動", og_image: 生成画像, twitter_image: 生成画像 },
			{ ...基本記事, id: "片方だけ", og_image: 生成画像 },
			{ ...基本記事, id: "X用だけ残っている", twitter_image: 生成画像 },
			{ ...基本記事, id: "手作り", og_image: 手作りの画像 },
			{
				...基本記事,
				id: "ogで始まる手作り",
				og_image: ogで始まる手作りの画像,
				twitter_image: ogで始まる手作りの画像,
			},
			{
				...基本記事,
				id: "X用だけ手作り",
				og_image: 生成画像,
				twitter_image: 手作りの画像,
			},
			{
				...基本記事,
				id: "アイキャッチあり",
				feature_image: "https://example.com/a.jpg",
				og_image: 生成画像,
			},
			{ ...基本記事, id: "未設定" },
		];
		expect(selectPostsWithGeneratedImage(posts).map((p) => p.id)).toEqual([
			"自動",
			"片方だけ",
			"X用だけ残っている",
		]);
	});
});
