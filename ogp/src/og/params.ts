/**
 * OGP 画像生成エンドポイントのクエリパラメータ解析
 *
 * `/og?title=...` の値を検証し、レンダリングに必要な `OgpRenderParams` へ変換します。
 * 不正な入力は暗黙に補正せず `OgpParamError` として早期に失敗させます。
 * 以前のデザインで使っていた site・author・gradient は、指定されていても無視します。
 */

import { layoutTitle, TitleOverflowError } from "./title";

/** タイトルの最大文字数（これを超える入力は拒否する） */
export const MAX_TITLE_LENGTH = 200;

/**
 * レンダリングに必要なパラメータ
 */
export interface OgpRenderParams {
	/** 記事タイトル（`\n` による手動改行を含む場合がある） */
	title: string;
}

/**
 * クエリパラメータが不正なときに投げるエラー
 *
 * ルートハンドラはこのエラーを HTTP 400 に変換します。
 */
export class OgpParamError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OgpParamError";
	}
}

/**
 * クエリパラメータを解析して `OgpRenderParams` を返す
 *
 * @param searchParams - リクエスト URL のクエリ
 * @throws {OgpParamError} title が無い、長すぎる、または画像に収まらない場合
 */
export function parseOgpParams(searchParams: URLSearchParams): OgpRenderParams {
	const title = searchParams.get("title")?.trim();
	if (!title) {
		throw new OgpParamError("title は必須です");
	}
	if (title.length > MAX_TITLE_LENGTH) {
		throw new OgpParamError(
			`title は ${MAX_TITLE_LENGTH} 文字以内で指定してください`,
		);
	}
	try {
		layoutTitle(title);
	} catch (error) {
		if (error instanceof TitleOverflowError) {
			throw new OgpParamError(error.message);
		}
		throw error;
	}

	return { title };
}
