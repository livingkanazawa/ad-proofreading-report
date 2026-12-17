# v4 検証・運用ガイド（開発ブランチ専用）

## 実装済み
- MCP の `create_proofreading_report` に任意の `advertiserManifest` / `verificationChecks` を追加。
- 保存直前に `audit_v4` をサーバー側で計算してレポート JSON に付加。
- 調査未完了・根拠不足・未検索は監査上 incomplete とするが、**保存は拒否しない**。
- 旧形式のレポートは `audit_v4.status=not_provided` として保存できる。
- `npm test` で監査ユニットテストを実行。

## 入力例
```json
{
  "projectName": "年賀広告テスト",
  "originalFilename": "test原稿.pdf",
  "items": [],
  "advertiserManifest": [
    { "slot_id": "A01", "advertiser": "株式会社サンプル", "applicable_fields": ["company_name", "address"] }
  ],
  "verificationChecks": [
    {
      "slot_id": "A01",
      "field": "company_name",
      "status": "verified",
      "sources": [
        { "url": "https://example.org/company", "checked_at": "2026-12-17", "claim": "株式会社サンプル" }
      ]
    },
    {
      "slot_id": "A01",
      "field": "address",
      "status": "not_started"
    }
  ]
}
```

## 監査結果の読み方
- `complete=true` は**提出された台帳と照合記録の整合性**のみを意味する。
- PDF上の広告枠を全て抽出した証明ではない。`manifest_independently_verified=false` を固定で出力。
- 公式情報の正確性・出典URLの実在・最新性をサーバーは検証しない。
- `not_found` は異なる検索語による日時・結果付きログが2件以上必要。
- `not_applicable` は理由を必須とする。

## 未実装
1. PDF広告枠の網羅的な自動認識・独立した枠数照合
2. 公式サイトへの実検索・根拠の内容検証
3. 既知の赤丸誤りを隠した状態での精度測定
4. 保存後の独立したGET再取得による永続化検証

## 本番運用
このブランチは開発専用。main、Render、Supabaseへのデプロイは別途レビュー後に行う。
