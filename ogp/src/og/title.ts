/**
 * 記事タイトルの組版（文字の大きさと改行位置の決定）
 *
 * 題の長さに合わせて文字の大きさを選び、BudouX の文節と英単語の区切りだけで改行します。
 * Satori は `text-wrap: balance` も `word-break: auto-phrase` も解釈しないため、
 * テーマの題（theme/assets/css/site.css の .gh-article-title）と同じ組み方をここで計算します。
 */

import { loadDefaultJapaneseParser } from "budoux";

/** 題を置ける幅（px）。画像の幅 1200 から左右の余白 72 ずつを引いた値 */
export const TITLE_MAX_WIDTH = 1056;

/** 題を置ける高さ（px）。上のロゴの行と、下の余白を除いた値 */
export const TITLE_MAX_HEIGHT = 358;

/** 題の行の高さ（文字の大きさに対する比） */
export const TITLE_LINE_HEIGHT = 1.25;

/** 文字の大きさの候補（px）。大きいものから順に試す */
const FONT_SIZES = [128, 116, 104, 92, 80, 72, 64, 56, 48, 42, 36, 32, 28];

/** 行の長さを揃えるときに、行の幅の上限を狭めていく刻み（文字の大きさに対する比） */
const BALANCE_STEP = 0.5;

/** BudouX パーサーはモジュール単位で 1 回だけ生成する */
const parser = loadDefaultJapaneseParser();

/**
 * タイトルが最小の文字の大きさでも枠に収まらないときに投げるエラー
 */
export class TitleOverflowError extends Error {
	constructor(title: string) {
		super(`タイトルが画像に収まりません: ${title}`);
		this.name = "TitleOverflowError";
	}
}

export interface TitleLayout {
	/** 文字の大きさ（px） */
	fontSize: number;
	/** 行ごとの文字列（この単位で改行する） */
	lines: string[];
}

/**
 * 文字列の幅を、文字の大きさに対する比で見積もる
 *
 * 行が枠からはみ出さないよう、M PLUS 2 Bold の実際の字幅（フォントの hmtx の値）以上に見積もります。
 */
function estimateWidth(text: string): number {
	let width = 0;
	for (const char of text) {
		if (/[GMOQWmw@%]/.test(char)) {
			width += 0.95;
		} else if (/[A-Z&=~<>+#]/.test(char)) {
			width += 0.75;
		} else if (/[ -~]/.test(char)) {
			width += 0.65;
		} else {
			width += 1;
		}
	}
	return width;
}

/**
 * 1 行分の文字列を、途中で改行してはいけない単位に分ける（文節と英単語）
 */
function splitIntoUnits(text: string): string[] {
	return parser.parse(text).flatMap((chunk) => chunk.split(/(?<= )/));
}

/**
 * 単位を前から順に詰め、幅の上限を超えたところで改行する
 */
function wrap(units: string[], limit: number): string[] {
	const lines: string[] = [];
	let current = "";
	for (const unit of units) {
		if (current && estimateWidth((current + unit).trimEnd()) > limit) {
			lines.push(current.trimEnd());
			current = unit;
		} else {
			current += unit;
		}
	}
	lines.push(current.trimEnd());
	return lines;
}

/**
 * 行数を増やさない範囲で幅の上限を狭め、行の長さを揃える
 */
function wrapBalanced(units: string[], limit: number): string[] {
	let best = wrap(units, limit);
	// 空行には単位が無いため、0 を下限にして狭め続けないようにする
	const widestUnit = Math.max(
		0,
		...units.map((unit) => estimateWidth(unit.trimEnd())),
	);
	for (
		let narrower = limit - BALANCE_STEP;
		narrower >= widestUnit;
		narrower -= BALANCE_STEP
	) {
		const candidate = wrap(units, narrower);
		if (candidate.length > best.length) {
			break;
		}
		best = candidate;
	}
	return best;
}

/**
 * 題が枠に収まる最大の文字の大きさと、改行位置を決める
 *
 * 文節や英単語が 1 行に収まらない場合は、まず文字を小さくします。
 * 最小の大きさでも収まらない単位だけは、文字単位で改行します。
 *
 * @param title - 記事タイトル（`\n` による手動改行を含んでよい）
 * @throws {TitleOverflowError} 最小の大きさでも枠に収まらない場合（文字が欠けた画像を作らないため）
 */
export function layoutTitle(title: string): TitleLayout {
	const paragraphs = title.split("\n").map(splitIntoUnits);
	const smallest = FONT_SIZES[FONT_SIZES.length - 1];

	for (const fontSize of FONT_SIZES) {
		const limit = TITLE_MAX_WIDTH / fontSize;
		const isTooWide = (unit: string) => estimateWidth(unit.trimEnd()) > limit;
		if (fontSize !== smallest && paragraphs.flat().some(isTooWide)) {
			continue;
		}
		const lines = paragraphs.flatMap((units) =>
			wrapBalanced(
				units.flatMap((unit) => (isTooWide(unit) ? [...unit] : [unit])),
				limit,
			),
		);
		if (lines.length * fontSize * TITLE_LINE_HEIGHT <= TITLE_MAX_HEIGHT) {
			return { fontSize, lines };
		}
	}
	throw new TitleOverflowError(title);
}
