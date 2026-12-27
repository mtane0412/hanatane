/**
 * Cloudflare Workers の入口
 *
 * 設定は wrangler.jsonc の vars と、`wrangler secret put` で登録する secret から受け取る（README.md 参照）。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { type AppConfig, createApp } from "./app";

interface Env extends AppConfig {
	DB: D1Database;
}

/** Ghost の公開鍵のキャッシュを引き継ぐため、同じインスタンスの間は使い回す */
let app: ReturnType<typeof createApp> | undefined;

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		app ??= createApp({
			config: env,
			db: env.DB,
			fetch: (input, init) => fetch(input, init),
		});
		return app(request);
	},
};
