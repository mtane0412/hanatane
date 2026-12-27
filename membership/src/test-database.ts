/**
 * テスト用のデータベースを用意する
 *
 * wrangler が起動するローカルの D1（データは保存されない）に migrations/ の SQL を適用し、
 * 本番と同じスキーマで検証できるようにする。
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { D1Database } from "@cloudflare/workers-types";
import { getPlatformProxy } from "wrangler";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

export interface TestDatabase {
	db: D1Database;
	clear(): Promise<void>;
	dispose(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
	const proxy = await getPlatformProxy<{ DB: D1Database }>({
		configPath: fileURLToPath(
			new URL("../wrangler.test.jsonc", import.meta.url),
		),
		persist: false,
	});
	const db = proxy.env.DB;
	for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
		const sql = readFileSync(new URL(file, MIGRATIONS_DIR), "utf8");
		for (const statement of sql.split(";").filter((part) => part.trim())) {
			await db.prepare(statement).run();
		}
	}
	return {
		db,
		clear: async () => {
			await db.prepare("DELETE FROM member_links").run();
			await db.prepare("DELETE FROM twitch_authorization").run();
		},
		dispose: proxy.dispose,
	};
}
