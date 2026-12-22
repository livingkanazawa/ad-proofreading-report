# Staging deployment gate (v4-development only)

**Status:** Preparation only. No staging service or credentials have been created; no ChatGPT client has connected.

## Separation requirements
- Create a NEW staging web service (not a new deploy of the existing production service). Pin its Git branch to `v4-development` and disable automatic promotion to production.
- Create a NEW isolated Supabase project for staging; never reuse production `SUPABASE_URL`, keys, user IDs, OAuth settings, access-token hooks, or database.
- Use a distinct HTTPS `MCP_BASE_URL` ending at the staging service root (without `/mcp`).
- Set staging-only `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `MCP_ALLOWED_USER_ID`, `MCP_BASE_URL`, and a unique `REPORT_API_KEY` in the hosting provider's secret settings. Never commit them.
- Only use synthetic fixtures until the user authorizes handling real advertising PDFs and extracted content.

## Preconditions before any public exposure
1. Verify `GET /.well-known/oauth-protected-resource/mcp` returns staging-only OAuth metadata; ensure no production URL appears.
2. Verify anonymous `tools/list` is discovery only; `proofread_advertisement_v4` and `create_proofreading_report` must reject unauthenticated execution.
3. Review OAuth issuer, resource audience, allowed user, JWT algorithm and redirect URIs. Test rejected tokens (wrong issuer, audience, subject, client, expired). Ensure authentication does not depend on production Supabase.
4. Confirm storage is staging-only. The report shell contains no report data. The report API requires an Auth-verified user matching the approved staging user. Verify anonymous and unauthorized access is rejected; use synthetic data until live access checks pass.
5. Review payload size, rate limits, service logs and retention, especially for customer text and source URLs.
6. Confirm read-only proofreading does not write; saving must be a separate explicit action. Readback mismatch must not trigger an automatic duplicate save.

## Connection acceptance test
- Confirm ChatGPT account/workspace supports adding a custom MCP app; user or workspace admin must authorize the connection.
- Register the staging `https://STAGING_HOST/mcp` endpoint and complete staging OAuth.
- Run `proofread_advertisement_v4` with `test/fixtures/review.json`. Verify structured output, unresolved fields, citations, and no database writes.
- With explicit approval, save one synthetic report via `create_proofreading_report`; check `readback: verified`, fetch by ID, inspect the viewer, and verify no duplicate record.
- Disconnect the custom app and verify revoked access when appropriate.
- Record tested date, deployed commit SHA, staging URL, sanitized test outcomes, and limitations.

## PDF limitation and next implementation
- The MCP tool currently does NOT accept PDF files and does NOT perform OCR or search official websites.
- `tools/prepare_review.py` is a separate local preparation step. Do not claim that attaching a PDF to ChatGPT automatically invokes this pipeline.
- Design an explicitly authorized PDF ingestion path or a ChatGPT-native PDF-to-JSON workflow with privacy boundaries and end-to-end tests.
- Preserve independent evaluation against unseen real PDFs before making accuracy claims.

## No-go criteria
- Production credential reuse; unverified OAuth audience; customer data in Git/CI; unprotected uploads; missing staging isolation; tests failing; unexpected writes.
- Do not merge `main` or deploy to production without a separate explicit user decision.

## 開発版の起動条件と承認手順

以下は隔離環境の作成・デプロイを所有者が承認した後の作業。リポジトリ直下の本番用手順や oauth-audience-hook.sql はステージングで使わない。

1. 新規の検証サービスを v4-development に固定する。自動デプロイ・本番への昇格・本番との共有環境変数を無効にする。公開前はアクセスを制限する。別の検証用Supabaseプロジェクト、専用ユーザー、専用OAuthクライアントを用意し、ChatGPTが指定したリダイレクトURIだけを登録する。動的登録でクライアントIDが未確定なら、事前登録方法を確認するまで停止する。任意のクライアントを許可しない。
2. 管理者がプロジェクト識別子と鍵の発行元を画面上で別途確認する。本番の値を検証用ホストにコピーして比較しない。APP_ENV=staging、RENDER_GIT_BRANCH=v4-development、下記7項目を隔離した管理環境に設定する。ホスト提供のブランチ変数を手動で上書きしない。

|設定|条件|
|---|---|
|MCP_BASE_URL|HTTPSのルート。例 https://ad-staging.example.invalid 。staging をドットかハイフンで区切り、末尾スラッシュも /mcp も付けない。RENDER_EXTERNAL_URL があれば完全一致|
|SUPABASE_URL|承認済みの新規プロジェクトの https://（英小文字・数字20文字）.supabase.co |
|MCP_ALLOWED_USER_ID|検証専用ユーザーのUUID|
|MCP_ALLOWED_CLIENT_ID|検証専用OAuthクライアントID。JWTの client_id と完全一致|
|SUPABASE_SECRET_KEY|検証用 sb_secret_ 鍵|
|SUPABASE_PUBLISHABLE_KEY|同じ検証プロジェクトの sb_publishable_ 鍵|
|REPORT_API_KEY|検証用に独立に発行した十分にランダムな32文字以上の値|

3. 管理者が確認済みの値だけを使い、隔離した端末で一度だけ `node v4/staging.js --fingerprint` を実行する。7項目全体のSHA-256を STAGING_APPROVED_SHA256 としてホストの保護された設定に別途登録する。鍵と承認値をGit・チャット・CIログに入れない。起動時の自動生成は禁止。変更時には発行元から再確認する。初回登録自体を誤った場合や全設定と承認値を同時に差し替えた場合は検出できない。ハッシュは発行元を証明しない。
4. `npm run check:staging` でオフライン検証する。実際の起動でもサーバーはlisten前に再検証する。設定なしのローカル起動はループバックのみで認証・保存不可。設定が一部でも存在する場合は検証を省略できない。保存先のHTTPリダイレクトは禁止。
5. `node tools/staging-hook.cjs` は検証用SQLを標準出力に生成するだけで、接続も実行もしない。管理者が対象プロジェクトとSQLをレビュー後、承認された新規DBにのみ schema.sql と生成SQLを適用し、Custom Access Token Hook に v4_staging_access_token_hook を指定する。OAuthの同意画面は検証ホストの /oauth/consent。既存関数があれば停止する。JWTはES256またはRS256、発行元は検証用SUPABASE_URL/auth/v1、audは検証用MCP_BASE_URL/mcp。設定変更後は再認証する。
6. 公開前に保存先、TLS、アクセス制御、入口のレート制限、本文・認証ヘッダーを記録しないログ設定、保存期限と削除責任者を確認する。アプリ独自のレート制限・期限削除は未実装。保存済みURLの内容取得は指定検証ユーザーに限定（実機で要検証）。実顧客データは使用しない。MCP全体のJSON上限は10 MiB、校閲512 KiB、転記256 KiB。
7. [接続試験](CHATGPT.md#接続試験手順)を実施する。想定外の書き込み、本番URL混入、認証失敗時の処理継続があれば公開を中止する。

## 任意の候補検索

既定は外部検索なし。追加設定を使用する場合だけ BRAVE_SEARCH_API_KEY と V4_SEARCH_NAMES を両方、管理者が承認した設定に入れて再度フィンガープリントを確認する。検索を有効にするには python3 と外部通信の許可も必要。認証されていない research_advertisement_v4 の実行は拒否する。合成試験で課金上限、名前の許可リスト、通信先、取得ログ、DB書き込みゼロを確認する。手順は [ChatGPT連携](CHATGPT.md) を参照。
