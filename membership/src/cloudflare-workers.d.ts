/**
 * Workers の実行環境が提供するモジュールの型
 *
 * @cloudflare/workers-types を全体に読み込むと Node.js（テスト）の型と衝突するため、使う分だけ宣言する。
 */
declare module "cloudflare:workers" {
	export abstract class DurableObject<Env = unknown> {
		protected ctx: import("@cloudflare/workers-types").DurableObjectState;
		protected env: Env;
		constructor(
			ctx: import("@cloudflare/workers-types").DurableObjectState,
			env: Env,
		);
	}
}
