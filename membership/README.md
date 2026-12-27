# membership

Twitch サブスク・Ghost・Discord の会員状態を揃えるパッケージです。

- Twitch サブスク中の人に、Ghost の Coffee Supporter を期限付きで無償付与する（Tier 1〜3・Prime・ギフトのすべてが対象）
- Ghost の有料・無償付与・ギフトのメンバーに、Discord の `Ghost Subscriber` ロールを付ける

Twitch サブスク → Discord のロールは Discord の Twitch 連携が行うため、このパッケージでは扱いません。

## 実装の状況

| 範囲 | 状態 |
|---|---|
| 同期内容の判定（`src/plan.ts`）と連携情報の保存（`src/link-store.ts`） | 実装済み |
| 連携ページの API（`src/app.ts`）と画面（`theme/page-connect.hbs`・`theme/assets/js/connect.js`） | 実装済み（本番は未設定） |
| 定期同期（各サービスの API 呼び出し）と本番設定 | 未実装 |

## アカウントの紐づけ

メールアドレスの一致では紐づけません。Ghost にログイン中のメンバーが連携ページで Twitch・Discord を認可し、各サービスの ID を Cloudflare D1 に保存します。

保存するのは ID と付与の期限だけで、メールアドレスと表示名は保存しません。1つの外部アカウントを連携できるのは、1人の Ghost メンバーだけです。

## 連携ページ

画面は Ghost の固定ページ `/connect/`、API は同じドメインの `/connect/api/*` で動く Worker です。Ghost に slug が `connect` のページを公開するまで、画面は表示されません。

1. 画面が Ghost の `/members/api/session` から本人確認トークンを受け取り、API に送る
2. API がトークンの署名を Ghost の公開鍵（`/members/.well-known/jwks.json`）で検証し、Admin API で会員の ID を引く
3. 連携を始めた会員を署名付き Cookie に保存し、Twitch / Discord の認可画面へ移動する
4. 認可画面から戻ったら、Cookie と URL の `state` が一致することを確かめて、アカウントの ID を保存する

- Discord に接続済みの Twitch アカウントが1つだけなら、一緒に連携します。本人がすでに Twitch を連携していれば、置き換えません
- Discord の連携を外すときは、先に Bot でロールを外します。失敗したら連携を残します

### 本番の設定

次のアプリを登録し、値を `wrangler secret put <名前>` で登録します。

| 登録先 | 設定 | 登録する secret |
|---|---|---|
| [Twitch の開発者コンソール](https://dev.twitch.tv/console/apps) | リダイレクト URL: `https://hanatane.net/connect/api/twitch/callback` | `TWITCH_CLIENT_ID`、`TWITCH_CLIENT_SECRET` |
| [Discord の開発者ポータル](https://discord.com/developers/applications) | リダイレクト URL: `https://hanatane.net/connect/api/discord/callback` | `DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET` |
| 同じ Discord アプリの Bot | サーバーに追加し、権限は「ロールの管理」だけにする。Bot のロールを `Ghost Subscriber` より上に置く | `DISCORD_BOT_TOKEN`、`DISCORD_GUILD_ID`、`DISCORD_SUBSCRIBER_ROLE_ID` |
| Ghost の Custom integration | なし | `GHOST_ADMIN_API_KEY`（Admin API key） |
| なし | `openssl rand -hex 32` で作る | `STATE_SECRET` |

データベースは `wrangler d1 create hanatane-membership` で作り、`wrangler.jsonc` に `database_id` を追記してから、`wrangler d1 migrations apply DB --remote` でテーブルを作ります。

## 判定の規則

### Ghost

| Ghost の状態 | Twitch サブスク中 | サブスクなし・連携解除 |
|---|---|---|
| 無料 | 7日の期限付きで付与 | 変更しない |
| 無償付与（同期による） | 残り6日を切ったら7日に延長 | すぐに解除 |
| 無償付与（手動） | 変更しない | 変更しない |
| 有料（Stripe） | 変更しない（※） | 変更しない（※） |
| ギフト | 変更しない | 変更しない |

※ 同期による付与中に同じティアへ有料登録した場合だけ、ティアに残った無償付与の期限を消します。

- 同期による付与かどうかは、D1 に記録した期限（適用済み・適用待ち）と Ghost の期限が一致するかで判定します。手動で期限を変えるか無期限にすると一致しなくなり、その付与には触りません（期限が切れて無料に戻った後もサブスク中なら、改めて付与します）
- Twitch の一覧を取得できなかったときは「サブスクなし」とみなさず、付与・延長・解除をしません。その状態が7日続くと、付与は期限で失効します

### Discord

対象は、Discord を連携していてサーバーに参加している人だけです。Ghost の変更を適用した後の状態が無料以外ならロールを付け、無料なら外します。**手動でロールを付けた人も、連携した後はこの規則に従います。**

## 判定結果を適用する側の要件（未実装）

判定から適用までの間に状態が変わると、古い判定で正しい変更を上書きすることがあります。定期同期は、次を守って実装します。

- 同じメンバーに対する連携・解除・同期の処理を、同時に実行しない。定期同期と連携解除が重なると、解除した Discord アカウントにロールを付け直すおそれがあるため
- Ghost を更新する直前に、そのメンバーの状態を取得し直して判定する。ティアの更新は全体の置き換えなので、古い状態で更新すると、その間に管理者が付けたティアを消すおそれがあるため（取得し直しても、更新までのわずかな間の変更は防げない）

## Ghost の仕様で注意すること

Ghost 6.63.0 で確認した内容です。

- ティアの更新は `PUT /ghost/api/admin/members/{id}/` の `tiers` で行い、渡した内容で全ティアが置き換わる
- Stripe が未設定の Ghost では、ティアを付けても `status` が `free` のまま変わらない。`local/` の環境は Stripe が未設定なので、付与の動作を再現できない
- 期限切れの付与は1日1回の処理で外れ、対象は前日（UTC）までに期限を迎えたもの（ソースで確認）

## 開発

```bash
pnpm --filter ./membership test
pnpm --filter ./membership type-check
pnpm --filter ./membership lint
```

`link-store.test.ts` と `app.test.ts` は、`wrangler` が起動するローカルの D1 に `migrations/` を適用して検証します。データは保存されません。
