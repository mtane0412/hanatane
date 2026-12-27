# membership

Twitch サブスク・Ghost・Discord の会員状態を揃えるパッケージです。

- Twitch サブスク中の人に、Ghost の Coffee Supporter を期限付きで無償付与する（Tier 1〜3・Prime・ギフトのすべてが対象）
- Ghost の有料・無償付与・ギフトのメンバーに、Discord の `Ghost Subscriber` ロールを付ける

Twitch サブスク → Discord のロールは Discord の Twitch 連携が行うため、このパッケージでは扱いません。

## 実装の状況

| 範囲 | 状態 |
|---|---|
| 同期内容の判定（`src/plan.ts`）と連携情報の保存（`src/link-store.ts`） | 実装済み |
| 連携ページの API（`src/app.ts`）と画面（`theme/page-connect.hbs`・`theme/assets/js/connect.js`） | 稼働中 |
| 定期同期と、連携直後の同期（`src/sync.ts`） | 稼働中（`SYNC_MODE` は `apply`） |

## アカウントの紐づけ

メールアドレスの一致では紐づけません。Ghost にログイン中のメンバーが連携ページで Twitch・Discord を認可し、各サービスの ID を Cloudflare D1 に保存します。

保存するのは ID と付与の期限だけで、メールアドレスと表示名は保存しません。1つの外部アカウントを連携できるのは、1人の Ghost メンバーだけです。

## 連携ページ

画面は Ghost の固定ページ `/connect/`、API は同じドメインの `/connect/api/*` で動く Worker です。Ghost に slug が `connect` のページを公開するまで、画面は表示されません。

1. 画面が API を呼ぶ。同じドメインなので、Ghost のログインの Cookie も一緒に送られる
2. API がその Cookie を Ghost の `/members/api/member/` に渡してログイン中の会員を尋ね、Admin API で会員の ID を引く
3. 連携を始めた会員を署名付き Cookie に保存し、Twitch / Discord の認可画面へ移動する
4. 認可画面から戻ったら、Cookie と URL の `state` が一致することを確かめて、アカウントの ID を保存する

- Discord に接続済みの Twitch アカウントが1つだけなら、一緒に連携します。本人がすでに Twitch を連携していれば、置き換えません
- Discord の連携を外すときは、先に Bot でロールを外します。失敗したら連携を残します

## 同期

1時間ごと（毎時17分）に全員を同期し、連携・解除の直後にはその1人だけを同期します。

1. 連携済みの会員の状態を Ghost から、サブスクの一覧を Twitch から、参加者の一覧を Discord から取得する
2. 変更が要る人を「判定の規則」で選ぶ
3. 1人ずつ、連携情報と Ghost・Discord の状態を取得し直して判定し、変更を適用する

一部のサービスから取得できないときは、そのサービスに関わる変更だけを見送ります。1人の更新に失敗しても、残りの人は同期します。どちらの場合も最後に定期実行を失敗として終わらせるので、Cloudflare のダッシュボードで気づけます。

`wrangler.jsonc` の `SYNC_MODE` で動作を切り替えます。

| 値 | 動作 |
|---|---|
| `log` | 変更内容を Workers Logs に出すだけで、Ghost と Discord は変更しない |
| `apply`（本番） | 変更を適用する |

`log` でも、本人が連携ページで Discord の連携を外したときは、ロールを実際に外します。ログには Ghost の会員 ID だけを出し、メールアドレスや Twitch・Discord の ID は出しません。

### 同時に実行しないための仕組み

連携・解除・同期の処理は、会員ごとに1つずつ実行します。順番待ちは Durable Object の `ExclusiveLock`（`src/worker.ts`）が持ちます。Ghost の状態は更新の直前に取得し直しますが、取得から更新までのわずかな間に管理者がティアを変えると、その変更を上書きすることがあります。

### 配信者の認可

サブスクの一覧を取得するには、配信者本人の許可が必要です。配信者のアカウントで `https://hanatane.net/connect/api/broadcaster/start` を開き、認可します。トークンを D1 に保存するので、認可は最初の1回だけです。

パスワードの変更やアプリの連携解除でトークンが無効になると、同期が失敗し続けます。そのときは同じ URL で認可し直してください。直さないまま7日経つと、付与した Coffee Supporter は期限で失効します。

## 本番の設定

次のアプリを登録し、値を `wrangler secret put <名前>` で登録します。

| 登録先 | 設定 | 登録する secret |
|---|---|---|
| [Twitch の開発者コンソール](https://dev.twitch.tv/console/apps) | リダイレクト URL: `https://hanatane.net/connect/api/twitch/callback` と `https://hanatane.net/connect/api/broadcaster/callback`。クライアントの種類は「機密」 | `TWITCH_CLIENT_ID`、`TWITCH_CLIENT_SECRET`、`TWITCH_BROADCASTER_ID`（配信者のユーザー ID） |
| [Discord の開発者ポータル](https://discord.com/developers/applications) | リダイレクト URL: `https://hanatane.net/connect/api/discord/callback` | `DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET` |
| 同じ Discord アプリの Bot | サーバーに追加し、権限は「ロールの管理」だけにする。Bot のロールを `Ghost Subscriber` より上に置く。参加者の一覧を取得するため、Bot の設定で「Server Members Intent」を有効にする | `DISCORD_BOT_TOKEN`、`DISCORD_GUILD_ID`、`DISCORD_SUBSCRIBER_ROLE_ID` |
| Ghost の Custom integration | なし | `GHOST_ADMIN_API_KEY`（Admin API key） |
| なし | `openssl rand -hex 32` で作る | `STATE_SECRET` |

`STATE_SECRET` 以外の値は、1Password の `dev` 保管庫の `hanatane-membership` に控えがあります（`TWITCH_BROADCASTER_ID` は公開情報のため控えていません）。

データベースは作成済みです。`migrations/` に SQL を追加したら、`wrangler d1 migrations apply DB --remote` で適用してからデプロイします。

次の順で始めます。

1. `SYNC_MODE` が `log` のまま `wrangler deploy` する
2. 配信者の認可を行う
3. Ghost に slug が `connect` の固定ページを公開し、自分のアカウントで連携を試す
4. ログの変更内容を確認してから、`SYNC_MODE` を `apply` に変えてデプロイし直す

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

## Ghost の仕様で注意すること

Ghost 6.63.0 で確認した内容です。

- ティアの更新は `PUT /ghost/api/admin/members/{id}/` の `tiers` で行い、渡した内容で全ティアが置き換わる
- Stripe が未設定の Ghost では、ティアを付けても `status` が `free` のまま変わらない。`local/` の環境は Stripe が未設定なので、付与の動作を再現できない
- 会員の一覧は、`include=tiers` を指定しないとティアを返さない（1人分の取得では返る）
- ティアの期限 `expiry_at` は、データベースの種類によって文字列か数値（ミリ秒）で返る（SQLite では数値）
- 期限切れの付与は1日1回の処理で外れ、対象は前日（UTC）までに期限を迎えたもの（ソースで確認）
- `/members/api/session` が返す本人確認トークンは使えない。本番の Ghost は署名の鍵が 1024 ビットで、`jose` が検証を拒否する（新しく作った Ghost の鍵は 2048 ビットなので、`local/` では再現しない）

## 開発

```bash
pnpm --filter ./membership test
pnpm --filter ./membership type-check
pnpm --filter ./membership lint
```

`link-store.test.ts`・`app.test.ts`・`sync.test.ts` は、`wrangler` が起動するローカルの D1 に `migrations/` を適用して検証します。データは保存されません。
