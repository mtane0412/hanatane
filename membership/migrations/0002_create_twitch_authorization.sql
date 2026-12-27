-- 配信者がサブスク一覧の取得を許可した記録（1行だけ）
CREATE TABLE twitch_authorization (
	broadcaster_id TEXT PRIMARY KEY NOT NULL,
	-- 使うと新しい値に変わることがあるため、更新のたびに保存し直す
	refresh_token TEXT NOT NULL,
	-- 有効な間は使い回す（同じ認可で同時に有効にできる数に上限があるため）。無ければ NULL
	access_token TEXT,
	-- アクセストークンの期限（ISO 8601、UTC）
	access_token_expires_at TEXT
);
