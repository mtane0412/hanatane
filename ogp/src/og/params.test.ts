/**
 * OGP 画像生成エンドポイントのクエリパラメータ解析テスト
 */
import { describe, expect, it } from "vitest";
import { OgpParamError, parseOgpParams } from "./params";

describe("parseOgpParams", () => {
	it("title だけを読み、以前の site・author・gradient は無視する", () => {
		const params = parseOgpParams(
			new URLSearchParams({
				title: " テスト記事 ",
				site: "別のサイト",
				author: "別の著者",
				gradient: "ocean",
			}),
		);
		expect(params).toEqual({ title: "テスト記事" });
	});

	it("title が無いと OgpParamError を投げる", () => {
		expect(() => parseOgpParams(new URLSearchParams())).toThrow(OgpParamError);
	});

	it("title が空白のみでも OgpParamError を投げる", () => {
		expect(() => parseOgpParams(new URLSearchParams({ title: "   " }))).toThrow(
			OgpParamError,
		);
	});

	it("改行が多すぎて画像に収まらない title は OgpParamError を投げる", () => {
		const title = Array(20).fill("行").join("\n");
		expect(() => parseOgpParams(new URLSearchParams({ title }))).toThrow(
			OgpParamError,
		);
	});

	it("長すぎる title は OgpParamError を投げる", () => {
		expect(() =>
			parseOgpParams(new URLSearchParams({ title: "あ".repeat(201) })),
		).toThrow(OgpParamError);
	});
});
