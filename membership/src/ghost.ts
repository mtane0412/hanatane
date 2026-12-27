/**
 * Ghost にログイン中の会員を特定する
 *
 * 連携ページは、Ghost の `/members/api/session` が返す本人確認トークンを送ってくる。
 * 署名を Ghost の公開鍵で検証し、トークンのメールアドレスから Admin API で会員の ID を引く。
 */
import {
	createRemoteJWKSet,
	customFetch,
	errors,
	jwtVerify,
	SignJWT,
} from "jose";
import { z } from "zod";
import { type Fetch, fetchJson } from "./http";

/** 本人としての操作に使えるトークンの scope。読み取り専用の entitlement トークンと区別する */
const IDENTITY_SCOPE = "members:identity";

const ADMIN_TOKEN_LIFETIME = "5m";

const membersSchema = z.object({
	members: z.array(z.object({ id: z.string(), email: z.string() })),
});

export interface GhostConfig {
	/** サイトの URL（末尾のスラッシュなし） */
	GHOST_URL: string;
	/** Custom integration の Admin API key（`<id>:<secret>`） */
	GHOST_ADMIN_API_KEY: string;
}

export interface GhostClient {
	/** トークンの持ち主の会員 ID を返す。トークンが無効か、会員がいなければ null */
	identifyMember(token: string): Promise<string | null>;
}

export function createGhostClient(
	config: GhostConfig,
	fetch: Fetch,
): GhostClient {
	const membersApiUrl = `${config.GHOST_URL}/members/api`;
	const publicKeys = createRemoteJWKSet(
		new URL(`${config.GHOST_URL}/members/.well-known/jwks.json`),
		{ [customFetch]: fetch },
	);

	const verifyEmail = async (token: string): Promise<string | null> => {
		try {
			const { payload } = await jwtVerify(token, publicKeys, {
				algorithms: ["RS512"],
				issuer: membersApiUrl,
				audience: membersApiUrl,
				requiredClaims: ["exp", "sub"],
			});
			return payload.scope === IDENTITY_SCOPE ? (payload.sub ?? null) : null;
		} catch (error) {
			// 公開鍵を取得できないなど、トークンに原因が無いエラーは未ログインとして扱わない
			if (isInvalidTokenError(error)) return null;
			throw error;
		}
	};

	return {
		async identifyMember(token) {
			const email = await verifyEmail(token);
			if (!email) return null;

			const url = new URL(`${config.GHOST_URL}/ghost/api/admin/members/`);
			url.searchParams.set("filter", `email:'${escapeFilterValue(email)}'`);
			const { members } = await fetchJson(fetch, url.href, membersSchema, {
				headers: {
					Authorization: `Ghost ${await createAdminToken(config.GHOST_ADMIN_API_KEY)}`,
				},
			});
			// 絞り込みが効かなかった場合に別人を返さないよう、メールアドレスを確かめる
			return members.find((member) => member.email === email)?.id ?? null;
		},
	};
}

function isInvalidTokenError(error: unknown): boolean {
	return (
		error instanceof errors.JWTInvalid ||
		error instanceof errors.JWTExpired ||
		error instanceof errors.JWTClaimValidationFailed ||
		error instanceof errors.JWSInvalid ||
		error instanceof errors.JWSSignatureVerificationFailed ||
		error instanceof errors.JOSEAlgNotAllowed ||
		error instanceof errors.JWKSNoMatchingKey
	);
}

/** Ghost のフィルター（NQL）の文字列に入れる値をエスケープする */
function escapeFilterValue(value: string): string {
	return value.replace(/[\\']/g, "\\$&");
}

/** Admin API key から短命のトークンを作る（Ghost Admin API の認証方式） */
async function createAdminToken(adminApiKey: string): Promise<string> {
	const [id, secret] = adminApiKey.split(":");
	if (!id || !secret || !/^([0-9a-f]{2})+$/i.test(secret)) {
		throw new Error("GHOST_ADMIN_API_KEY の形式が正しくありません");
	}
	const key = Uint8Array.from(secret.match(/../g) ?? [], (byte) =>
		Number.parseInt(byte, 16),
	);
	return new SignJWT()
		.setProtectedHeader({ alg: "HS256", typ: "JWT", kid: id })
		.setIssuedAt()
		.setExpirationTime(ADMIN_TOKEN_LIFETIME)
		.setAudience("/admin/")
		.sign(key);
}
