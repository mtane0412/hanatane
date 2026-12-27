-- 配信者がサブスク一覧の取得を許可した記録（1行だけ）
CREATE TABLE twitch_authorization (
	broadcaster_id TEXT PRIMARY KEY NOT NULL,
	-- 使うと新しい値に変わることがあるため、更新のたびに保存し直す
	refresh_token TEXT NOT NULL
);
