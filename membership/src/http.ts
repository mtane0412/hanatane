/**
 * 外部サービスの API を呼び、応答を検証して返す
 */
import type { ZodType } from "zod";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** 外部サービスが成功以外の応答を返したときのエラー */
export class ResponseError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

/** 応答が成功でなければエラーにし、JSON を schema で検証する */
export async function fetchJson<T>(
	fetch: Fetch,
	url: string,
	schema: ZodType<T>,
	init?: RequestInit,
): Promise<T> {
	const response = await fetch(url, init);
	if (!response.ok) {
		throw await createResponseError(url, response);
	}
	return schema.parse(await response.json());
}

/** クエリには会員のメールアドレスが入ることがあるため、URL のクエリはエラーに含めない */
export async function createResponseError(
	url: string,
	response: Response,
): Promise<ResponseError> {
	const { origin, pathname } = new URL(url);
	return new ResponseError(
		`${origin}${pathname} が ${response.status} を返しました: ${await response.text()}`,
		response.status,
	);
}
