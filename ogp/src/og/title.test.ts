/**
 * タイトルの組版（文字の大きさと改行位置）のテスト
 */
import { describe, expect, it } from "vitest";
import {
	layoutTitle,
	TITLE_LINE_HEIGHT,
	TITLE_MAX_HEIGHT,
	TITLE_MAX_WIDTH,
	TitleOverflowError,
} from "./title";

/** 全角 1 字を文字の大きさと同じ幅とみなし、行の幅を求める */
function fullWidthLineWidth(line: string, fontSize: number): number {
	return [...line].length * fontSize;
}

describe("layoutTitle", () => {
	it("短い題は 1 行で大きく組む", () => {
		const { fontSize, lines } = layoutTitle("寒くなってきた");
		expect(lines).toEqual(["寒くなってきた"]);
		expect(fontSize).toBeGreaterThan(100);
	});

	it("長い題ほど文字を小さくし、文字を欠かさず収める", () => {
		const 短い題 = layoutTitle("面接授業で是川遺跡に行った");
		const title = "セルフホストGhostでMailgun一括送信のbatch sizeを設定する";
		const 長い題 = layoutTitle(title);
		expect(長い題.fontSize).toBeLessThan(短い題.fontSize);
		expect(長い題.lines.length).toBeGreaterThan(1);
		expect(長い題.lines.join("").replaceAll(" ", "")).toBe(
			title.replaceAll(" ", ""),
		);
	});

	it("Ghost の上限の 255 文字でも画像の中に収まる", () => {
		const { fontSize, lines } = layoutTitle("あ".repeat(255));
		expect(lines.join("")).toHaveLength(255);
		expect(lines.length * fontSize * TITLE_LINE_HEIGHT).toBeLessThanOrEqual(
			TITLE_MAX_HEIGHT,
		);
		for (const line of lines) {
			expect(fullWidthLineWidth(line, fontSize)).toBeLessThanOrEqual(
				TITLE_MAX_WIDTH,
			);
		}
	});

	it("最後の行に短い文節だけを残さず、行の長さを揃える", () => {
		const { lines } = layoutTitle("新年の抱負は破られる前提でできている");
		const lengths = lines.map((line) => [...line].length);
		expect(lines.length).toBeGreaterThan(1);
		expect(Math.min(...lengths) / Math.max(...lengths)).toBeGreaterThan(0.6);
	});

	it("手動の改行を守る", () => {
		expect(layoutTitle("一行目\n二行目").lines).toEqual(["一行目", "二行目"]);
		expect(layoutTitle("一行目\n\n三行目").lines).toEqual([
			"一行目",
			"",
			"三行目",
		]);
	});

	it("改行が多すぎて収まらない題はエラーにする", () => {
		expect(() => layoutTitle("行\n".repeat(20))).toThrow(TitleOverflowError);
	});

	it.each([
		// M PLUS 2 Bold の実際の字幅（文字の大きさに対する比。フォントの hmtx の値）
		["W", 0.947],
		["%", 0.937],
		["M", 0.886],
		["m", 0.868],
		["@", 0.837],
		["O", 0.831],
		["G", 0.77],
		["=", 0.749],
		["~", 0.724],
		["0", 0.647],
	])("幅の広い半角文字 %s が並んでも枠からはみ出さない", (char, advance) => {
		for (let count = 1; count <= 40; count++) {
			const { fontSize, lines } = layoutTitle(char.repeat(count));
			for (const line of lines) {
				expect(line.length * advance * fontSize).toBeLessThanOrEqual(
					TITLE_MAX_WIDTH,
				);
			}
		}
	});

	it("英単語の途中では改行しない", () => {
		const { lines } = layoutTitle(
			"How to configure the batch size of Mailgun on a self-hosted Ghost blog",
		);
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.join(" ")).toBe(
			"How to configure the batch size of Mailgun on a self-hosted Ghost blog",
		);
	});
});
