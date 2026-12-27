/**
 * OGP 画像のレイアウト
 *
 * サイトの記事ページと同じ並び（左上にロゴ、その下に大きな題）を、白地に黒だけで組みます。
 * 色・書体・行間は theme/assets/css/tokens.css と theme/DESIGN.md に合わせています。
 * 画像の下端には何も置きません。X がカードの左下に記事の題を重ねて表示するためです。
 *
 * Satori（事前生成・/og）とブラウザ（画像作成ツールのプレビュー）の両方がこの要素を描画します。
 * Satori の制約: 複数の子を持つ div は display:flex が必須、Tailwind クラスは使えない。
 */

import type { ReactElement } from "react";
import type { OgpRenderParams } from "./params";
import { layoutTitle, TITLE_LINE_HEIGHT } from "./title";

/** 出力画像の幅（px） */
export const OGP_WIDTH = 1200;

/** 出力画像の高さ（px） */
export const OGP_HEIGHT = 630;

/** 画像化に使うフォントファミリー名（Satori の fonts 設定・styles.css の @font-face と一致させる） */
export const FONT_FAMILY = "M PLUS 2";

/** 画像の端から内容までの余白（px）。title.ts の TITLE_MAX_WIDTH はこの値から決めている */
const PADDING = 72;

/** ロゴの表示サイズ（px）。元の画像 1562x200（public/logo.svg から書き出したもの）と同じ縦横比 */
const LOGO_HEIGHT = 40;
const LOGO_WIDTH = Math.round((LOGO_HEIGHT * 1562) / 200);

/** 行頭にあると左端が空いて見える括弧（全角の左半分が余白のもの） */
const LEADING_BRACKET = /^[「『（【〈《［｛〔]/;

/**
 * OGP 画像の React 要素ツリーを構築する
 *
 * @param params - 表示するテキスト
 * @param logo - ロゴの画像（URL または data URL）
 * @param height - 画像の高さ（px）。画像作成ツールの 16:9 で使う
 */
export function buildOgpElement(
	params: OgpRenderParams,
	logo: string,
	height = OGP_HEIGHT,
): ReactElement {
	const { fontSize, lines } = layoutTitle(params.title);

	return (
		<div
			style={{
				width: OGP_WIDTH,
				height,
				display: "flex",
				flexDirection: "column",
				padding: PADDING,
				backgroundColor: "#ffffff",
				color: "#161716",
				// 数字で始まる語を含む名前は、引用符が無いとブラウザが無効な値として捨てる(Satori は引用符を外して照合する)
				fontFamily: `"${FONT_FAMILY}"`,
			}}
		>
			<img
				src={logo}
				alt=""
				width={LOGO_WIDTH}
				height={LOGO_HEIGHT}
				style={{ width: LOGO_WIDTH, height: LOGO_HEIGHT, marginBottom: 64 }}
			/>

			<div
				style={{
					display: "flex",
					flexDirection: "column",
					fontSize,
					fontWeight: 700,
					lineHeight: TITLE_LINE_HEIGHT,
					letterSpacing: "-0.015em",
				}}
			>
				{lines.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: 行は静的で並び替えが起きない
						key={index}
						style={{
							whiteSpace: "pre",
							minHeight: fontSize * TITLE_LINE_HEIGHT,
							marginLeft: LEADING_BRACKET.test(line) ? "-0.5em" : 0,
						}}
					>
						{line}
					</div>
				))}
			</div>
		</div>
	);
}
