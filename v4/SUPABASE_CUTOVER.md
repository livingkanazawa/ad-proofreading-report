# 広告校閲v4 検証用Supabaseへの切替手順案

対象は新規 Supabase と既存 Render の ad-proofreading-v4-staging のみ。準備段階では適用しない。既存DBのデータ・ユーザー・鍵・OAuth設定はコピーしない。新規Supabaseへの適用、Renderへの設定反映、手動デプロイはそれぞれ実行内容と対象を提示して承認を得る。

## 1. 読み取り専用の事前確認

- Supabaseのプロジェクト名、組織、Dashboardの /project/ 直後のID、ConnectのURLを突合する。旧プロジェクトと異なることを確認し、検証専用であることを記録する。URL・ID未確認、管理権限不足、同名プロジェクトが複数の場合は停止する。
- 新規側だけで public のテーブル、既存関数、RLS、OAuthクライアント、Auth Hooksの有無を調べる。同名のテーブルや関数、既存のフックがあれば適用せず差分を確認する。稼働中の本番DBは照会しない。
- 参照元は [schema.sql](../schema.sql) と [server.js](../server.js)。実際の既存DBとの差分は未確認。Render は [検証サービス](https://dashboard.render.com/web/srv-dci8q1ks728c7382m0v0) のブランチ v4-development、自動デプロイ無効を再確認する。

## 2. 承認A　新規Supabaseの初期設定

1. [SQL案](staging-reports.preview.sql) の対象IDと権限をレビューする。末尾は誤適用を防ぐため ROLLBACK。適用の承認後のみ、末尾を COMMIT にした実行用コピーを新規プロジェクトに適用する。既存テーブルを上書きしない。
2. public.reports に id UUID 主キー、report JSONB、created_at timestamptz を用意する。RLSを有効化し、一般利用者を許可するポリシーは作らない。PUBLIC、anon、authenticated の直接アクセスを拒否。service_role はRLSをバイパスするためテーブル権限を SELECT と INSERT に絞る。所有者等の管理権限は別。Data API から public.reports をサーバーが利用できることを確認する。
3. 新規側の Site URL を https://ad-proofreading-v4-staging.onrender.com に設定し、OAuth 2.1 Server の Authorization Path を /oauth/consent にする。署名方式は ES256 または RS256。検証専用メール認証ユーザーを1名用意し、一般の新規登録を無効にする。ChatGPTが提示する正確なコールバックURIだけを許可する。ワイルドカードや本番URLは使わない。
4. 新しいOAuthクライアントIDとユーザーUUIDを確定する。動的登録でIDがまだ分からない場合は、登録方法を確認してから進める。旧IDの流用やクライアント検証の無効化は禁止。
5. 次節の構成で保護された端末から node tools/staging-hook.cjs を使い、対象IDと audience を照合したうえで新規側のみに生成SQLを適用する。検証用関数 public.v4_staging_access_token_hook を Custom Access Token Hook に指定する。既存の oauth-audience-hook.sql は本番URLを含むため使わない。許可ユーザーかつ許可クライアントのときだけ audience を検証版 /mcp にする。実際のクレームに claims.client_id があることも確認する。

## 3. 承認B　検証用Renderの設定変更案

|項目|手順|
|---|---|
|SUPABASE_URL|新規の https://＜プロジェクトID＞.supabase.co に変更|
|SUPABASE_SECRET_KEY / SUPABASE_PUBLISHABLE_KEY|新規プロジェクト発行の対応する鍵に2つとも変更|
|MCP_ALLOWED_USER_ID / MCP_ALLOWED_CLIENT_ID|新規側の許可ユーザーと専用クライアントに変更|
|STAGING_APPROVED_SHA256|承認済みの組み合わせで再計算し更新|
|REPORT_API_KEY|検証専用と確認できた場合のみ維持。共有・不明なら別途承認後に新規発行|
|APP_ENV / MCP_BASE_URL|staging と上記検証ホストのルートであることを確認。末尾に /mcp は不要|
|RENDER_GIT_BRANCH|ホスト提供の v4-development を確認。手動上書きしない|
|BRAVE_SEARCH_API_KEY / V4_SEARCH_NAMES|両方未設定を維持。新規契約なし|

鍵・パスワードはチャットやGitを経由させない。検証サービスの環境グループ、別のDB接続設定、ビルド・起動コマンドも確認する。変更前に全項目の発行元を確認し、保護端末で node v4/staging.js --fingerprint を1回実行する。結果は秘密設定として保管し npm run check:staging で検査する。承認ハッシュだけでは本番との分離を証明できない。

環境変数は一括で「保存のみ」が使える場合だけ反映する。保存が自動的に再起動・デプロイを起こす場合は承認Cまで保存しない。Render連携で取得できる変数名だけでは値の確認にならない。

## 4. 承認C　デプロイ前後の確認

- 直前に新規IDと検証版の保留中の接続先、鍵の発行元を管理画面で突合する。承認後のSHAとGitHub Actions成功、検証サービスID、ブランチ、自動デプロイ無効を確認する。対象に変更があれば停止する。
- 切替中は外部からの書き込みを止める。承認したSHAのみ手動反映する。稼働後に /auth-config の url と /.well-known/oauth-protected-resource/mcp の authorization_servers が新規プロジェクトを参照し、resource が検証URL末尾の /mcp と一致することを確認する。認証応答全文は記録しない。
- 新しいOAuthで再認証し、匿名実行、不正な発行元・対象・ユーザー・クライアントを拒否することを確認する。ChatGPTのツール一覧を更新し4ツールを確認する。外部検索は disabled のままとする。
- 合成データの転記・校閲で reports の増加0件。別途保存承認後に限り合成レポート1件を登録し readback=verified、増加1件、閲覧結果を確認する。閲覧データ取得は指定検証ユーザーの認証が必要。実機で認証とアクセス拒否を確認するまで実原稿は使わない。
- 接続先不一致・想定外の書き込み・認証不備時は試験を止める。旧DBへの自動切戻しや保存再試行をせず、復旧方法を別途承認する。

参考 [Supabase OAuth Server](https://supabase.com/docs/guides/auth/oauth-server/getting-started) ／ [ステージング起動条件](STAGING_GATE.md) ／ [MCP接続試験](CHATGPT.md)

## 初期化SQLの検証範囲

- npm install 後に `node --test test/staging-sql.test.js` でメモリ内のPGliteだけを使って確認する。プレビューの巻き戻し、適用相当の登録・取得、更新・削除・全件消去の拒否、再実行時のデータ保護を検証する。匿名・一般認証ロールにはテスト内だけで一時的に権限を与え、RLS単独でも行を読めず追加できないことを確認する。
- public に通常・区画・外部テーブル、ビュー、マテリアライズドビューがあれば停止する。想定外の既定権限や一般ロールの service_role 参加も停止条件。失敗時はトランザクションを破棄し、既存オブジェクトの削除や権限の一括変更は行わない。SQLだけでは接続先プロジェクトを識別できないため、承認前に対象IDを再確認する。
- FORCE RLS でも BYPASSRLS と管理者の特権は残る。DBへの直接アクセス制限は、サーバーが代理取得する /api/reports/:id と /reports/:id には及ばない。検証版では /api/reports/:id のデータ取得を指定ユーザーに限定し、/reports/:id はデータを含まない画面のみ返す。合成データ限定とし、機密情報を扱う前に両経路の認可を実機で確認する。
