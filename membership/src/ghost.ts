/**
 * Ghost の会員を特定し、ティアの取得と更新を行う
 *
 * ログイン中の会員は、受け取ったログインの Cookie をそのまま Ghost に渡して尋ねる。
 * Ghost の本人確認トークン（/members/api/session）を検証する方法は使わない。古くからある Ghost は
 * 署名の鍵が 1024 ビットで、jose が安全でない長さとして検証を拒否するためである。
 */
import { SignJWT } from "jose";
import { z } from "zod";
import { createResponseError, type Fetch, fetchJson } from "./http";
import type { GhostMember, MemberTier } from "./plan";

/** Ghost のログインの Cookie と、その署名 */
const LOGIN_COOKIE_NAMES = ["ghost-members-ssr", "ghost-members-ssr.sig"];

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

const loggedInMemberSchema = z.object({ uuid: z.uuid() });

const identitiesSchema = z.object({
	members: z.array(z.object({ id: z.string(), uuid: z.string() })),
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
	/** ログイン中の会員の ID を返す。未ログインなら null */
	identifyMember(cookieHeader: string): Promise<string | null>;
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
	/** ログイン中の会員の uuid。未ログインなら null */
	const findLoggedInUuid = async (cookieHeader: string) => {
		const loginCookies = cookieHeader
			.split("; ")
			.filter((pair) => LOGIN_COOKIE_NAMES.includes(pair.split("=")[0] ?? ""));
		if (loginCookies.length === 0) return null;

		const url = `${config.GHOST_URL}/members/api/member/`;
		const response = await fetch(url, {
			headers: { Cookie: loginCookies.join("; ") },
			// キャッシュされた別の会員の応答を受け取らないようにする
			cache: "no-store",
		});
		// 未ログインなら本文の無い 204 が返る
		if (response.status === 204) return null;
		if (!response.ok) throw await createResponseError(url, response);
		return loggedInMemberSchema.parse(await response.json()).uuid;
	};

	return {
		async identifyMember(cookieHeader) {
			const uuid = await findLoggedInUuid(cookieHeader);
			if (!uuid) return null;

			const url = new URL(adminMembersUrl);
			url.searchParams.set("filter", `uuid:'${uuid}'`);
			const { members } = await fetchJson(fetch, url.href, identitiesSchema, {
				headers: await createHeaders(),
			});
			// 絞り込みが効かなかった場合に別人を返さないよう、uuid を確かめる
			return members.find((member) => member.uuid === uuid)?.id ?? null;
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
