/**
 * Cloudflare Workers の入口
 *
 * - `fetch`: 連携ページの API
 * - `scheduled`: 1時間ごとの定期同期
 *
 * 設定は wrangler.jsonc の vars と、`wrangler secret put` で登録する secret から受け取る（README.md 参照）。
 */
import { DurableObject } from "cloudflare:workers";
import type {
	D1Database,
	DurableObjectNamespace,
	ExecutionContext,
	ScheduledController,
} from "@cloudflare/workers-types";
import { type AppConfig, createApp } from "./app";
import { createQueue, type RunExclusive } from "./exclusive";
import type { Fetch } from "./http";
import { createSync } from "./sync";

interface Env extends AppConfig {
	DB: D1Database;
	EXCLUSIVE_LOCK: DurableObjectNamespace;
}

/**
 * キーごとに1つだけ存在し、そのキーの処理を1つずつ実行させる
 *
 * task は呼び出し元の Worker で動き、この Durable Object は順番だけを管理する。
 */
export class ExclusiveLock extends DurableObject {
	readonly #queue = createQueue();

	run<T>(task: () => Promise<T>): Promise<T> {
		return this.#queue(() => task());
	}
}

// 使い回すと、secret を更新した後も古い値を使い続けることがあるため、呼び出しごとに作る
function createDependencies(env: Env) {
	const runExclusive: RunExclusive = (key, task) => {
		const id = env.EXCLUSIVE_LOCK.idFromName(key);
		// Workers の RPC の型は関数の引数と戻り値の型を引き継げないため、ここで指定する
		const lock = env.EXCLUSIVE_LOCK.get(id) as unknown as Pick<
			ExclusiveLock,
			"run"
		>;
		return lock.run(task);
	};
	const callFetch: Fetch = (input, init) => fetch(input, init);
	return { config: env, db: env.DB, fetch: callFetch, runExclusive };
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const app = createApp({
			...createDependencies(env),
			waitUntil: (promise) => ctx.waitUntil(promise),
		});
		return app(request);
	},

	async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
		await createSync(createDependencies(env)).syncAll();
	},
};
