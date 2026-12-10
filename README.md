# 広告校閲レポート

ChatGPTなどで作成した広告原稿の校閲結果をJSONで読み込み、カード表示してPDFとして保存する独立したWebアプリです。既存の `ad-ai-check2` とは別のリポジトリとして管理してください。AI APIやデータベースは使用しません。JSONはブラウザ内で処理され、サーバーに送信されません。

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
4. 展開した `ad-proofreading-report` フォルダを開き、`package.json`、`server.js`、`render.yaml`、`README.md`、`public` フォルダ、`examples` フォルダをアップロード欄にドラッグします。フォルダ自体を入れ子にせず、`package.json` がリポジトリの一番上に来るようにします。`.gitignore` も表示されていれば追加します。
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

## この作成環境での確認状況

JavaScriptの構文、サンプルJSONの構文、およびサンプルデータの正規化処理を確認しました。この環境では `npm` コマンドを利用できなかったため、`npm install`、`npm start`、Expressサーバーの起動、ブラウザ上での操作とPDF出力、およびRenderへの実デプロイは未確認です。公開前に上記の手順で確認してください。

## 構成と拡張

Expressは静的ファイルの配信のみを担当します。`public/app.js` の `normalizeReport` が入力データを画面用の形式に変換し、`renderReport` が表示します。将来APIから結果を取得する場合も、同じ正規化関数にデータを渡せます。API連携やデータ保存機能は実装していません。
