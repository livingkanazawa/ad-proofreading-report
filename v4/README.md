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
python3 -m pip install -r tools/requirements.txt
python3 tools/pdf_inventory.py input.pdf -o inventory.json --draft draft.json --ocr jpn+jpn_vert
```

OCRにはTesseract 5と指定言語のtraineddataが必要。必要に応じてTESSDATA_PREFIXを設定する。--ocrを省略すると文字層と図形・画像のみを処理する。jpn_vert指定時は縦書き専用の別読みも行う。ocr_statusとvertical_ocr_statusのfailed・emptyを確認する。recognizedも文字の正しさを保証しない。

1. 各ページのslot_candidatesを原稿と見比べる。座標は回転前のポイント単位。罫線で囲まれた領域、矩形、画像、余白で分かれた文字群、候補がないページ全体を拾う。装飾や入れ子による重複、罫線だけの枠、全面画像内の複数広告に注意。通常読みと縦読みは別候補で、誤読を含む。
2. draft.jsonの枠と照合記録を一緒に分割・統合し、広告主を記入する。初期状態は全枠5項目が未調査。広告主名は自動確定しない。
3. 枠・項目ごとに公式情報を確認しsourcesにURL、checked_at（例 2026-04-01T09:30:00+09:00）、claimを記録する。従来の日付のみも許容。verifiedとdiscrepancyでprinted_valueとofficial_valueを渡すと判定の矛盾を検出する。前後空白と全角数字、電話の一部区切りだけを吸収する。表記差は要確認。
4. 根拠不足はinsufficient_evidence、照合不能はunverifiableで未完了とする。not_foundは有効なログ2件以上でもunresolvedに残り、complete=falseとなる。
5. MCP登録結果のreadbackは保存直後の再取得と監査込みJSON比較を示す。verifiedは一致、missingは行なし、mismatchは内容差、unavailableは取得失敗。書き込み済みのため自動再登録せず返却IDで確認する。

テストは npm test、node tests/mcp-smoke.cjs、python3 -m unittest discover -s test で実行する。

## 合成原稿の再現と採点

Python 3.11以上、Node.js 22以上、Tesseract 5のjpnとjpn_vertを使用する。OpenCVを含む依存関係は上記requirementsから導入する。

```sh
python3 tools/synthetic.py /tmp/standard
python3 tools/challenge.py /tmp/stress
for d in /tmp/standard /tmp/stress; do
  python3 tools/pdf_inventory.py "$d/ads.pdf" --ocr jpn+jpn_vert -o "$d/inventory.json" --draft "$d/draft.json"
  python3 tools/evaluate.py "$d/truth.json" "$d/inventory.json"
done
```

- standard は二重枠、罫線の全面画像、余白段組み、縦組みの4ページ。stress は不均等な6枠にキャッチコピーと白抜きロゴを含むJPEG原稿。いずれも開発時に参照した合成データ。実原稿への一般化は未検証。
- 正解JSONは枠ごとに page（1始まり）、bbox（回転前の左上・右下、pt）、advertiser を持つ配列。任意で全文 text と比較用 official_name を追加する。評価前に人手で独立に作る。実原稿をGitやCIに送らない。
- 同一ページでIoU 0.5以上の枠を最大件数で一対一対応する。対応なしの予測は過剰検出。名前は空白を除いた第1候補の完全一致。未検出数は枠漏れと名前の欠落・誤読を含む広告掲載単位。重複掲載を法人単位で集約しない。
- CERは空白除去後の選択方向の全文OCR編集距離合計÷正解文字数。未対応枠は全文欠落。名前向け再読やPDF文字層の補完はCERに使わない。OCRなしはnull。
- 誤り発見率は位置対応済みの比較用社名を与え、正しい原稿名を読み取って相違判定した件数÷仕込んだ社名相違数。検索精度と他4項目は対象外。tools/compare.cjsは標準入力の照合記録配列に判定と理由を返す。公式値や根拠URL、確認日時は調査者が別途用意する。旧形式の根拠のみの記録は従来どおり扱う。
- warningsには重複候補や外枠の分割を記録する。各枠のflags、ocr.wordsの信頼度・座標、vertical_ocr、retry_ocrを原稿と照らして確認する。信頼度60未満の文字や候補競合、屋号推定は要注意。空欄を含むすべての広告主は要確認のまま台帳に出力する。

## ChatGPT連携と独立採点

[入力仕様、ローカル実行、ステージング検証手順](CHATGPT.md)
