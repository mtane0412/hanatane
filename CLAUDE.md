# CLAUDE.md

hanatane.net（Ghost）に関わるものを束ねるモノレポ。パッケージ管理は pnpm workspaces（`pnpm install` はルートで実行）。

## 構成

| ディレクトリ | 内容 | 詳細 |
|---|---|---|
| `theme/` | Ghost テーマ（TryGhost/Source から派生、upstream 同期は終了し独自開発） | `theme/AGENTS.md` |
| `ogp/` | OGP 画像生成。手動作成 Web アプリ（Cloudflare Workers）と、Ghost の `og_image` への事前生成 | `ogp/CLAUDE.md` |
| `posts/` | 記事の管理（新規は Markdown、既存は `pull` で取り込んだ Lexical JSON）と、Ghost 公式 CLI `ghst` による反映。メンバー限定記事は `posts/content/private/` に sops+age で暗号化して置く。公開前の slug・excerpt・tags の整備は Claude Code が `.claude/skills/publish-prepare` で行う（統制語彙は `posts/tags.json`）。Hyperstrata の注釈（要約と過去記事との関係）は `posts/strata/` に置き、Claude Code が `.claude/skills/strata-annotate` で書く。記事の作成・更新は `.claude/skills/ghost-posts` を使う | `posts/README.md` |
| `membership/` | Twitch サブスク・Ghost・Discord の会員状態の同期（判定ロジック、連携情報の保存、連携ページ `/connect/` の API。画面は `theme/page-connect.hbs`。1時間ごとの定期同期。`SYNC_MODE` が `log` の間はログに出すだけ）。個人データはコミットしない | `membership/README.md` |
| `infra/` | さくら VPS の構成管理（Ansible、OpenTofu、sops+age 暗号化シークレット） | `infra/README.md`, `infra/docs/runbook.md` |
| `packages/` | 共有パッケージ（今後: Ghost Admin API クライアントの共通化） | |
| `local/` | ローカル確認環境。本番と同じ Ghost の Docker イメージで `theme/` を表示し、`posts/content/` の公開記事を公開日付きで投入する | `local/README.md` |

## コマンド

```bash
pnpm install --frozen-lockfile
pnpm test            # theme の gscan + scripts テスト、ogp の vitest
pnpm test:theme
pnpm test:ogp
pnpm test:posts
pnpm test:membership
pnpm test:local       # local/seed-posts.mjs のテスト
pnpm ghst <command>   # Ghost 公式 CLI（認証は pnpm ghst auth login --site hanatane、posts/README.md 参照）
pnpm --filter ./posts pull                          # Ghost の記事を content/<slug>.post.json に取り込む
pnpm --filter ./posts push content/<slug>.md        # または content/<slug>.post.json
pnpm --filter ./posts strata pending                # Hyperstrata の注釈が無い公開記事を一覧する（注釈は strata-annotate スキルで書く）
pnpm --filter ./posts strata strength               # Hyperstrata の関係の強さ（posts/strata-strength.json）を Jev で事前計算する（強さが無い公開記事どうしの関係だけ。posts/README.md 参照）
pnpm --filter ./posts curate check <slug>           # 下書きが公開の基準（slug 形式・excerpt・統制語彙のタグ）を満たすかを検査する（整備は publish-prepare スキルで行う）
pnpm --filter ./posts curate tags                   # 統制語彙（posts/tags.json）を使用数つきで一覧する
pnpm --filter ./posts jev-eval report               # Jev（TypeSafe の判定モデル）の日本語精度の評価を集計する（実験。run / relations-run は posts/secrets/typesafe.env の API キーを使う、posts/README.md 参照）
pnpm --filter ./theme dev
pnpm --filter ./ogp dev
docker compose -f local/docker-compose.yml up -d   # ローカル確認環境(初回は local/README.md の手順で管理者作成と記事投入)
node local/seed-posts.mjs                          # ローカルの Ghost に公開記事を投入(ghst の alias local が必要)
```

## GitHub Actions（`.github/workflows/`）

| workflow | トリガー | 内容 |
|---|---|---|
| `test-theme.yml` | PR（theme/ 変更時） | gscan と scripts テスト |
| `test-ogp.yml` | PR（ogp/ 変更時） | 型チェック、Lint、テスト、ビルド |
| `test-posts.yml` | PR（posts/ 変更時） | 型チェック、Lint、テスト |
| `test-membership.yml` | PR（membership/ 変更時） | 型チェック、Lint、テスト |
| `deploy-theme.yml` | main への push（theme/ 変更時）、手動 | テーマ zip を Ghost へデプロイ |
| `hyperstrata-sync.yml` | 15 分おき、手動 | 引用タグ付与と `theme/assets/graph.json` 更新（関係の強さは `posts/strata-strength.json` から読むだけで、Jev は呼ばない。引用グラフの列 `paneCol` / `paneLanes` も `theme/scripts/pane-layout.mjs` で計算して載せるが、描画していた記事ペインは廃止したためテーマは読まない） |
| `sync-og-images.yml` | Ghost の `post.published` Webhook（`ogp/` の Worker が `repository_dispatch` に中継）、15 分おき、手動 | feature image の無い記事に OGP 画像を生成して `og_image` に設定 |

必要な Secrets: `GHOST_ADMIN_API_URL`、`GHOST_ADMIN_API_KEY`（すべての workflow で共通）。

`hyperstrata-sync.yml` の 15 分おき cron は GitHub Actions が高頻度 cron を高負荷時に間引く仕様のため、実際には数時間おきにしか走らないことがある。記事を公開した後や `strata-annotate` の PR をマージした後、反映を急ぐときは `gh workflow run hyperstrata-sync.yml --repo mtane0412/hanatane` で手動実行する（cron は保険として残す）。

## 公開リポジトリとしての約束

- 機密は sops + age で暗号化したものだけをコミットする（`infra/secrets/`、`infra/tofu/*.sops.tfvars`、`posts/content/private/*.post.json`、`posts/secrets/*.env`）。
- メンバー限定記事（Ghost の `visibility` が `members` / `paid`）の本文を平文でコミットしない。`posts/content/private/` に暗号化して置き、`pnpm --filter ./posts check-private`（pre-commit hook と CI で自動実行）で検査する。限定記事の Hyperstrata 注釈も `posts/strata/private/` に暗号化して置く（`pnpm --filter ./posts strata check` で検査）。
- VPS の origin IP は Cloudflare Proxy で秘匿しているため、平文で書かない（`infra/tofu/origin.sops.tfvars` を使う）。
- `.tfstate` はコミットしない（`infra/tofu/.gitignore`）。
- ghst の Staff access token はキーチェーン（`~/.config/ghst/`）にのみ保存する。`.ghst/config.json` には alias 名だけを入れる。

## Git

- main への直接コミットは禁止。feature ブランチから PR を作る。
- `gh pr create` には必ず `--repo mtane0412/hanatane` を付ける。
- 旧リポジトリ（mtane0412/Source、hanatane-ogp-generator、ghost-vps）はアーカイブ済みで、変更はすべてここで行う。
