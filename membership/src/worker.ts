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

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		// 使い回すと、secret を更新した後も古い値を使い続けることがあるため、リクエストごとに作る
		const app = createApp({
			config: env,
			db: env.DB,
			fetch: (input, init) => fetch(input, init),
		});
		return app(request);
	},
};
