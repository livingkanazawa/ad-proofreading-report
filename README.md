# 広告校閲レポート

ChatGPTなどで作成した広告原稿の校閲結果をJSONで読み込み、カード表示してPDFとして保存する独立したWebアプリです。既存の `ad-ai-check2` とは別のリポジトリとして管理してください。手動読み込みはブラウザ内で処理され、サーバーに送信されません。APIから登録したデータはSupabaseに保存されます。ChatGPTとのMCP連携は実装していません。

## パソコンで起動する

Node.js 18以上をインストールし、このフォルダでターミナルを開いて実行します。

```bash
npm install
npm start
```

ブラウザで http://localhost:3000 を開きます。終了するにはターミナルで Ctrl+C を押します。ポートは `PORT` 環境変数があればその値、なければ3000を使用します。

## 使い方

1. 「ファイルを選択」またはドラッグ＆ドロップでJSONファイルを読み込みます。最初は `examples/sample.json` をお試しください。
2. 各カードのメニューで対応状況を変更します。対応状況はページを閉じるか別のファイルを読み込むと失われます。
3. 「PDF出力」を押し、表示されたブラウザの印刷画面で保存先に「PDFに保存」を選びます。色を含めたい場合は印刷設定の「背景のグラフィック」を有効にしてください。画面操作用のボタンとファイル選択欄は印刷されません。

## JSON形式

UTF-8形式のJSONファイルを用意します。完全な例は `examples/sample.json` を参照してください。ChatGPTに同ファイルを渡し、同じキーでJSONを出力するよう依頼できます。

- `projectName`: 案件名
- `originalFilename`: 元原稿ファイル名（読み込むJSONファイルの名前とは別）
- `reviewedAt`: 校閲日時（表示したい文字列）
- `summary`: サマリー
- `items`: 指摘事項の配列。各項目に `category`（分類）、`severity`（重要度）、`location`（指摘箇所）、`original`（原文）、`problem`（問題点）、`suggestion`（修正候補）、`reason`（理由・根拠）、`status`（ステータス）を指定
- `passedItems`: 問題なかった主な項目の文字列配列
- `finalVerdict`: 最終判定

`items` は必須です。重要度は「高」「要確認」「問題なし」を推奨します。要修正・要確認の件数はそれぞれ重要度「高」・「要確認」のカードから集計します。ステータスは「未修正」「修正済」「要確認」です。重要度とステータスは別々に管理され、ステータスの変更は件数に影響しません。値がない項目は「記載なし」または「未設定」と表示します。日本語のキー（「案件名」「元原稿ファイル名」「指摘事項」など）も使用できます。

## GitHubへのアップロード（ブラウザを使う方法）

1. ZIPをダウンロードした場合は展開します。[GitHub](https://github.com/) にログインし、右上の「＋」から **New repository** を選びます。
2. リポジトリ名に `ad-proofreading-report` などを入力し、公開範囲を選びます。READMEなどは追加せず、**Create repository** を押します。
3. 作成後の画面にある **uploading an existing file** を選びます。見つからない場合は **Add file → Upload files** を選びます。
4. 展開した `ad-proofreading-report` フォルダを開き、`package.json`、`server.js`、`render.yaml`、`schema.sql`、`README.md`、`public` フォルダ、`examples` フォルダをアップロード欄にドラッグします。フォルダ自体を入れ子にせず、`package.json` がリポジトリの一番上に来るようにします。`.gitignore` も表示されていれば追加します。
5. **Commit changes** を押します。リポジトリのトップ画面に `package.json` や `public` が表示されることを確認します。既存の `ad-ai-check2` にはアップロードしないでください。

## Renderで新規Web Serviceを作成する

1. [Render](https://render.com/) にログインし、ダッシュボードの **New → Web Service** を選びます。
2. GitHubアカウントを接続し、上で作った `ad-proofreading-report` リポジトリを選択します。見つからない場合はRenderにそのリポジトリへのアクセスを許可します。
3. 名前とリージョン、利用プランを選びます。Runtime（またはLanguage）は **Node** にします。Root Directoryは空欄のままにします。
4. 次の値を入力します。

   - **Build Command:** `npm install`
   - **Start Command:** `npm start`

5. **Create Web Service** を押します。デプロイのログにエラーがないことを確認し、完了後に表示されるURLを開きます。
6. `examples/sample.json` を自分のパソコンから選択し、表示とPDF保存を確認します。

代わりに同梱の `render.yaml` を使い、RenderのBlueprintから作成することもできます。Renderの画面やプランは変更されることがあります。

## APIとSupabaseの初期設定

### 手順1：Supabaseのアカウントとプロジェクトを作る

1. [Supabase](https://supabase.com/) でサインアップし、ログインします。
2. ダッシュボードで **New project** を選び、組織を選択または作成します。
3. プロジェクト名、データベースのパスワード、リージョンを設定し、Freeプランでプロジェクトを作成します。パスワードは安全な場所に保管してください。準備が完了するまで待ちます。
4. Freeプランには容量などの制限があり、利用が少ない状態が続くとプロジェクトが停止される場合があります。詳細は[公式料金ページ](https://supabase.com/pricing)を確認してください。

### 手順2：保存用テーブルを作る

1. プロジェクトの **SQL Editor** で新しいクエリを開きます。
2. このフォルダの `schema.sql` をテキストエディタで開き、内容をすべてコピーして貼り付け、**Run** を押します。
3. `reports` テーブルが作られます。RLSが有効になり、一般公開用のanon/authenticatedロールからは直接アクセスできません。管理用の秘密キーを持つExpressサーバーだけが読み書きします。

### 手順3：接続情報とAPIキーを準備する

- **SUPABASE_URL**：Supabaseのプロジェクト画面の **Connect**、または **Project Settings → API** で確認できる **Project URL**（例：`https://xxxxx.supabase.co`）。
- **SUPABASE_SECRET_KEY**：**Project Settings → API Keys** の **Secret keys** で取得する `sb_secret_` で始まる秘密キー。旧形式の `service_role` キーも利用できます。`anon` や `publishable` キーではありません。
- **REPORT_API_KEY**：あなた自身が作成する、このアプリへの登録専用の長くランダムな秘密文字列。Supabaseキーとは別にしてください。例として、パソコンのターミナルで `openssl rand -hex 32` を実行すると生成できます。

Supabaseの画面名は変更される場合があります。[SupabaseのAPIキー説明](https://supabase.com/docs/guides/getting-started/api-keys)も参照してください。秘密キーとAPI認証キーをGitHub、JSON、ブラウザ側のコード、チャットなどに貼らないでください。第三者に知られた場合は、Supabase側でキーを再発行し、Render側の値も更新してください。

### 手順4：GitHubとRenderに反映する

1. 既存の `ad-proofreading-report` 専用GitHubリポジトリに、このフォルダの更新されたファイルをアップロードしてコミットします。`.env` や秘密キーはアップロードしません。GitHubのブラウザ画面では、該当ファイルを開いて鉛筆ボタンから編集するか、**Add file → Upload files** を利用できます。新規ファイル `schema.sql` と `public/api-test.html`、`public/api-test.js` も含めてください。
2. Renderダッシュボードで対象のWeb Serviceを開き、左側の **Environment** を選びます。
3. **Add Environment Variable** などから、次の3つをそれぞれKeyとValueに入力します。

   | Key | Value |
   | --- | --- |
   | `SUPABASE_URL` | 手順3のProject URL |
   | `SUPABASE_SECRET_KEY` | 手順3のSupabase秘密キー |
   | `REPORT_API_KEY` | 手順3で生成した登録用の秘密文字列 |

4. **Save and deploy** または **Save, rebuild, and deploy** を選び、デプロイが完了するまで待ちます。Renderの環境変数はソースコードに書き込まれません。Build Commandは `npm install`、Start Commandは `npm start` です。

### 手順5：curlを使わずに動作を確認する

1. 自分のRenderサイトのURLの末尾に `/api-test.html` を追加して開きます（例：`https://あなたのサービス.onrender.com/api-test.html`）。必ず自分のサイトのHTTPS URLで開いてください。
2. `REPORT_API_KEY` と同じ値を入力し、`examples/sample.json` を選んで **登録する** を押します。キーはこの送信に使われ、ブラウザの保存領域には保存しません。
3. 登録成功後、表示されたリンクを開き、案件名、カードとPDF出力を確認します。レポートURLを控えておきます。
4. RenderでWeb Serviceを再デプロイし、同じURLをもう一度開きます。同じ内容が表示されれば永続保存の確認ができます。

### 手順6：curlでAPIを確認する場合

ターミナルで、このフォルダから次を実行します。`YOUR_API_KEY` とURLは自分の値に置き換えてください。シェルの履歴にキーが残り得るので、共有端末では特に注意してください。

```bash
curl -X POST 'https://YOUR-SERVICE.onrender.com/api/reports' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer YOUR_API_KEY' \
  --data-binary @examples/sample.json
```

成功するとHTTP 201と `{"id":"...","reportUrl":"/reports/..."}` が返ります。`reportUrl` はサイトのURLを前に付けてブラウザで開いてください。`401` はキーの誤り、`400` はJSONの形式、`503` は環境変数やSupabaseの状態を確認してください。APIは `items` がオブジェクトの配列であるJSONを受け付け、10MBを超えるリクエストは拒否します。

## URLとデータの取り扱い

登録にはAPIキーが必要ですが、**レポートの閲覧にはログインやキーは不要です。URLを知っている人は内容を閲覧できます。** 推測しにくいランダムなIDを使用していますが、URLをパスワードと同様に扱ってください。URLは信頼できる相手にだけ共有し、機密情報の掲載には注意してください。対応状況の変更は画面内だけに反映され、ページを閉じると保存時の状態に戻ります。

## この作成環境での確認状況

JavaScriptの構文と、Supabaseを模擬した登録認証・入力検証・保存・取得・画面ルーティングを確認しました。ネットワーク制限により依存関係のインストールとサーバーの実起動は確認できていません。設定済みのSupabaseプロジェクトやRenderサービスへの接続情報はこの作業環境にはないため、実際のSupabaseへの保存、Render上の再デプロイ後の永続化、およびブラウザでのPDF出力は未確認です。上記の手順5で確認してください。

## 構成

Expressが登録キーを検証し、Supabase Data APIをサーバー側から呼び出します。ブラウザにSupabaseの秘密キーは渡しません。`public/app.js` の `normalizeReport` と `renderReport` は手動読み込みと保存済みレポートで共通です。ChatGPTとのMCP連携、レポートの更新・削除、対応状況の永続保存は実装していません。
