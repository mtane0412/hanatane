-- Ghost メンバーと Twitch・Discord アカウントの連携情報
-- メールアドレスや表示名は保存しない（各サービスの ID だけを持つ）
CREATE TABLE member_links (
	ghost_member_id TEXT PRIMARY KEY NOT NULL,
	-- 1つの外部アカウントを連携できるのは1人の Ghost メンバーだけ
	twitch_user_id TEXT UNIQUE,
	discord_user_id TEXT UNIQUE,
	-- 同期が付与した Coffee Supporter の期限（ISO 8601、UTC）。付与が無ければ NULL
	grant_expires_at TEXT
);
