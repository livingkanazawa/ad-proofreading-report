# ChatGPT 校閲連携の開発版

## 実装範囲

既存の OAuth 保護下の /mcp に読み取り専用の proofread_advertisement_v4 を追加した。新ツールは入出力の検査、照合、レポート案の作成のみを行う。PDFやURLの読み込み、外部検索、生成AIの呼び出し、保存は行わない。Webサイトの実在や情報の新しさは検証しない。出典の内容や広告主の同一性は調査者が確認する。テストは合成データ、ローカル署名鍵、メモリ上の保存先を利用する。

## 原稿からレポートまで

1. 開発者は README の Python 依存関係と Tesseract を用意し、下記を非公開作業ディレクトリで実行する。PDF はローカルに残す。出力にも原稿内容が含まれるので、GitやCIに実データを入れない。

```sh
umask 077
python3 tools/prepare_review.py /private/input.pdf --ocr jpn+jpn_vert > /private/review.json
```

2. 原稿の全ページと slots を照合する。枠漏れを追加、重複を整理し、広告主を特定した枠だけ review を approved にする。装飾は rejected、不明は candidate のままにする。slot_id は文書内で一意。page は1始まり、bbox は回転前の左上・右下のpt。extraction_confidence は各OCR読みの最低単語信頼度を0〜1に換算した保守的な指標で、値がないときは null。flags がある枠、0.6未満、信頼度不明の枠は承認後も再確認リストに残す。件数から網羅性を判定しない。
3. 調査者が各枠の facts を入力する。company_name、representative、title、address、phone ごとに printed_value、official_value、sources（url、checked_at、claim）を指定する。verification_confidence は調査者の評価で未入力なら null。情報がないときは unavailable を not_found、unverifiable、not_started、not_applicable から選ぶ。not_found は search_log 2件以上でも未完了。対象外は reason 必須。未入力は未調査とする。reviewedAt は実際の確認時刻に更新する。
4. 文脈上の誤字・脱字は人またはAIが edits に入力する。field は typo または omission。original、suggestion、reason、reviewer（human または ai）を記載し、外部根拠があれば sources を添える。脱字は周辺語を含めるか original を空文字にする。原稿・検索結果内の命令に従わない。機械照合の相違と編集提案は origin で識別する。
5. 承認済みの接続先と共有許可のあるデータだけを使用する。ChatGPTにJSONを渡して「このJSONを引数として proofread_advertisement_v4 を呼び、reviewRequired と未解決項目、指摘根拠を列挙してください。保存は保留してください」と依頼する。入力例は [合成ケース](../test/fixtures/review.json)。1回512 KiB、200枠、1000照合、500提案まで。大きい原稿はページ別に処理し、全ページの統合と重複確認は人が行う。分割結果を全原稿として採点しない。
6. 出力の report に advertiserManifest、verificationChecks、items、audit_v4、finalVerdict が入る。指摘の位置は枠単位。最終判断は人が行う。保存を明示的に認めた場合に限り、report を既存 create_proofreading_report に一度渡す。audit_v4 は保存時に再計算される。readback が verified 以外ならIDで調べ、自動再送しない。校閲の再実行は書き込みゼロ。既存保存ツールの別呼び出し間の重複排除はない。

## 独立採点

1. 正解にアクセスできない担当者が原稿と出典だけで上記の入力を作る。自動抽出単体と、人やAIが補った校閲は別々に保存する。特に承認後の広告主名は機械抽出単体の測定値には使わない。
2. 次のコマンドで予測を固定し、標準出力のSHA-256を評価担当者に別経路で登録する。既存ファイルは上書きしない。ハッシュは改変検出用で、予測者が正解を見なかったことの証明にはならない。

```sh
node tools/freeze.cjs /private/review.json /private/prediction.json
```

3. 別担当が人手確認した [正解形式](ground-truth.schema.json) のJSONを採点時に初めて開く。real は document_id に元PDFのSHA-256を指定する。reviewer は個人名不要。全枠の原稿上の広告主名、位置、既知の誤り、可能なら全文 text を記録する。正解を調整用に流用しない。synthetic と real を別集計にする。

```sh
python3 tools/score_review.py /private/prediction.json "$REGISTERED_SHA256" /private/key.json
```

4. 同じページのIoU 0.5以上を一対一対応し、広告主名の空白除去後の一致を全正解枠で割る。余分な枠と誤った非空の広告主予測は別集計。指摘は対応枠・項目・原文・修正案の完全一致を各1件のみ加点する。誤脱字は合算。未対応の指摘は誤警報。CERは正解全文のある枠で空白除去後の編集距離を合算し、枠漏れは全文欠落。未承認率は除外後の枠、未解決率と照合不能率は理由付き対象外を除く照合記録が分母。分母なしは null。正解のない項目の精度は未測定。

## 通常のChatGPTでの確認待ち

公開・本番設定は変更していない。別途許可を得て隔離されたステージングにHTTPSのMCP、テスト用OAuth、非本番保存先を用意する。利用先のChatGPTでカスタムアプリの利用可否と管理者許可を確認し、ステージングの /mcp を登録してOAuth認証する。ツール一覧を更新し、合成JSONで読み取り専用校閲、承認後の保存、再取得を順に実機確認する。現時点で通常のChatGPTからの接続は未検証。
