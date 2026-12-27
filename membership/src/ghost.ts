/**
 * Ghost の会員を特定し、ティアの取得と更新を行う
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
import { createResponseError, type Fetch, fetchJson } from "./http";
import type { GhostMember, MemberTier } from "./plan";

/** 本人としての操作に使えるトークンの scope。読み取り専用の entitlement トークンと区別する */
const IDENTITY_SCOPE = "members:identity";

const ADMIN_TOKEN_LIFETIME = "5m";

/** 1回の取得で指定する会員の数（API の1ページの上限） */
const PAGE_SIZE = 100;

/** 支払いが続いているとみなす Stripe の状態（Ghost と同じ） */
const ACTIVE_SUBSCRIPTION_STATUSES = [
	"active",
	"trialing",
	"unpaid",
	"past_due",
];

const identitiesSchema = z.object({
	members: z.array(z.object({ id: z.string(), email: z.string() })),
});

const memberSchema = z.object({
	id: z.string(),
	status: z.enum(["free", "paid", "comped", "gift"]),
	tiers: z.array(
		z.object({
			id: z.string() /** データベースの種類によって、文字列か数値（ミリ秒）で返る */,
			expiry_at: z.union([z.string(), z.number()]).nullish(),
		}),
	),
	subscriptions: z.array(
		z.object({
			/** Stripe のサブスクリプション ID。無償付与とギフトでは空文字になる */
			id: z.string(),
			status: z.string(),
			/** Stripe の価格情報が Ghost に無いと null になる */
			price: z
				.object({ tier: z.object({ tier_id: z.string() }).nullish() })
				.nullish(),
		}),
	),
});
const membersSchema = z.object({ members: z.array(memberSchema) });
const singleMemberSchema = z.object({ members: z.tuple([memberSchema]) });
const errorsSchema = z.object({
	errors: z.array(z.object({ type: z.string() })),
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
	/** 指定した会員を ID で引ける形で返す。Ghost に存在しない会員は含まれない */
	listMembers(ids: string[]): Promise<Map<string, GhostMember>>;
	/** 1人分の状態を返す。Ghost に存在しなければ null */
	findMember(id: string): Promise<GhostMember | null>;
	/** 会員のティアを、渡した内容で全部置き換える */
	updateTiers(id: string, tiers: MemberTier[]): Promise<void>;
}

export function createGhostClient(
	config: GhostConfig,
	fetch: Fetch,
): GhostClient {
	const adminMembersUrl = `${config.GHOST_URL}/ghost/api/admin/members/`;
	const createHeaders = async () => ({
		Authorization: `Ghost ${await createAdminToken(config.GHOST_ADMIN_API_KEY)}`,
	});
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

			const url = new URL(adminMembersUrl);
			url.searchParams.set("filter", `email:'${escapeFilterValue(email)}'`);
			const { members } = await fetchJson(fetch, url.href, identitiesSchema, {
				headers: await createHeaders(),
			});
			// 絞り込みが効かなかった場合に別人を返さないよう、メールアドレスを確かめる
			return members.find((member) => member.email === email)?.id ?? null;
		},

		async listMembers(ids) {
			const members = new Map<string, GhostMember>();
			for (let start = 0; start < ids.length; start += PAGE_SIZE) {
				const url = new URL(adminMembersUrl);
				url.searchParams.set(
					"filter",
					`id:[${ids.slice(start, start + PAGE_SIZE).join(",")}]`,
				);
				url.searchParams.set("limit", String(PAGE_SIZE));
				// 一覧では、指定しないとティアが返らない
				url.searchParams.set("include", "tiers");
				const page = await fetchJson(fetch, url.href, membersSchema, {
					headers: await createHeaders(),
				});
				for (const member of page.members) {
					members.set(member.id, toGhostMember(member));
				}
			}
			return members;
		},

		async findMember(id) {
			const url = `${adminMembersUrl}${id}/`;
			const response = await fetch(url, { headers: await createHeaders() });
			if (await isMemberNotFound(response)) return null;
			if (!response.ok) throw await createResponseError(url, response);
			const { members } = singleMemberSchema.parse(await response.json());
			return toGhostMember(members[0]);
		},

		async updateTiers(id, tiers) {
			const url = `${adminMembersUrl}${id}/`;
			const response = await fetch(url, {
				method: "PUT",
				headers: {
					...(await createHeaders()),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					members: [
						{
							tiers: tiers.map((tier) => ({
								id: tier.id,
								expiry_at: tier.expiresAt?.toISOString() ?? null,
							})),
						},
					],
				}),
			});
			if (!response.ok) throw await createResponseError(url, response);
		},
	};
}

function toGhostMember(member: z.infer<typeof memberSchema>): GhostMember {
	return {
		status: member.status,
		tiers: member.tiers.map((tier) => ({
			id: tier.id,
			expiresAt: tier.expiry_at ? new Date(tier.expiry_at) : null,
		})),
		paidTierIds: member.subscriptions
			.filter(
				({ id, status }) =>
					id !== "" && ACTIVE_SUBSCRIPTION_STATUSES.includes(status),
			)
			.flatMap((subscription) => subscription.price?.tier?.tier_id ?? []),
	};
}

/** 連携を消す判断に使うため、Ghost が「会員がいない」と答えた 404 だけを区別する */
async function isMemberNotFound(response: Response): Promise<boolean> {
	if (response.status !== 404) return false;
	const body = await response
		.clone()
		.json()
		.catch(() => null);
	return errorsSchema.safeParse(body).data?.errors[0]?.type === "NotFoundError";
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
