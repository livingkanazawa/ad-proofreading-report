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

## 本番運用
このブランチは開発専用。main、Render、Supabaseへのデプロイは別途レビュー後に行う。

## ローカル原稿調査

```sh
python3 -m pip install pymupdf==1.26.6
python3 tools/pdf_inventory.py input.pdf -o inventory.json --draft draft.json --ocr jpn+jpn_vert
```

OCRにはTesseract 5と指定言語のtraineddataが必要。必要に応じてTESSDATA_PREFIXを設定する。--ocrを省略すると文字層と図形・画像のみを処理する。jpn_vert指定時は縦書き専用の別読みも行う。ocr_statusとvertical_ocr_statusのfailed・emptyを確認する。recognizedも文字の正しさを保証しない。

1. 各ページのslot_candidatesを原稿と見比べる。座標は回転前のポイント単位。短辺24pt以上の矩形、画像、枠外の文字、候補がないページ全体を拾う。装飾や入れ子による重複、罫線だけの枠、全面画像内の複数広告に注意。通常読みと縦読みは別候補で、誤読を含む。
2. draft.jsonの枠と照合記録を一緒に分割・統合し、広告主を記入する。初期状態は全枠5項目が未調査。広告主名は自動確定しない。
3. 枠・項目ごとに公式情報を確認しsourcesにURL、checked_at（例 2026-04-01T09:30:00+09:00）、claimを記録する。従来の日付のみも許容。verifiedとdiscrepancyでprinted_valueとofficial_valueを渡すと判定の矛盾を検出する。前後空白と全角数字、電話の一部区切りだけを吸収する。表記差は要確認。
4. 根拠不足はinsufficient_evidence、照合不能はunverifiableで未完了とする。not_foundは有効なログ2件で調査完了にできるが、unresolvedに残る。
5. MCP登録結果のreadbackは保存直後の再取得と監査込みJSON比較を示す。verifiedは一致、missingは行なし、mismatchは内容差、unavailableは取得失敗。書き込み済みのため自動再登録せず返却IDで確認する。

テストは npm test、node tests/mcp-smoke.cjs、python3 -m unittest discover -s test で実行する。
