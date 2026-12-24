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
2. 公式ドメインの最終確定、出典の真正性・最新性の保証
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
3. 枠・項目ごとに公式情報を確認しsourcesにURL、checked_at（例 2026-04-01T09:30:00+09:00）、claimを記録する。従来の日付のみも許容。verifiedとdiscrepancyでprinted_valueとofficial_valueを渡すと判定の矛盾を検出する。前後空白・和文内の空白と全角数字、電話の漢数字と区切り記号、明確な住所数字と同一市区町村の都道府県省略を吸収する。社名・人名の異体字、町名・建物名・階数は保持する。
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

## 過去の広告を再利用する場合

検証専用。顧客原稿と派生ファイルはリポジトリ・CI・外部サービスに送らない。以下は許可された合成原稿を想定する。Pythonの依存関係は tools/requirements.txt、OCRはローカルのTesseractを使用する。

### 1. 原稿を確認する

```sh
umask 077
python3 tools/pdf_inventory.py /private/paper.pdf --ocr jpn+jpn_vert --crops /private/zoom -o /private/inventory.json
python3 tools/prepare_review.py /private/paper.pdf --ocr jpn+jpn_vert > /private/review.json
```

zoomは新規ディレクトリを指定する。各枠のPNGは最大600dpi、長辺約5000px。8pt未満の文字、低信頼度または読取不能の枠には、OCR指定時に detail_ocr の追加読みを残す。主読みを上書きしない。小さな文字層が画像処理から漏れた場合は uncovered_text に残す。過剰候補も生じるため、PDFと全ページを照合する。

縦書きの文字層が1文字ずつ分断されている場合は、各広告枠内で座標を使い仮の縦読みを組み立てる。元の文字・座標・順序は native_fragments に保持し、lines の fragment_indices で照合できる。native_vertical_reassembled は機械による仮読み、native_vertical_disconnected は同一列に離れた字群や競合が残ることを示す。後者から断片的な社名を自動採用しない。過度な詰め・字間・組文字・混在方向は紙面で確認し、同じ列の異なる項目の結合にも注意する。文字列は確定した原文ではない。

同寸法・等間隔で6個以上の完全なベクトル罫線の格子がある場合、実在する外枠を aligned_grid として優先する。枠内の装飾・小罫線は grid_nested_region に座標と帰属候補を残し、格子外の候補は保持する。格子に欠けた枠は補わず、枠数や広告主数を確定しない。全候補は紙面との独立照合が必要。ネイティブ文字層が別の枠の画像OCRに現れたURLを持つ場合、native_ocr_cross_region_url を付ける。これは文字の取り違えの可能性であり、原稿やOCRそのものの誤りを断定せず、文字層を転記の根拠として自動確定しない。

PDF文字層の文字領域が罫線をわずかにはみ出す場合、枠との重なりと書字方向に基づく文字単位の帰属判定を行う。回収された文字数は native_boundary_glyphs に記録し、競合する文字は無理に帰属させず再確認候補に残す。離れた縦組み文字列から構成できる法人名は native_gapped_identity と根拠断片付き候補として保持するが、紙面確認前に確定しない。役職の末尾が氏名を挟んで分離している場合も、短い役職だけを照合完了としない。

法人格が印刷されていない会計・法律事務所、ホテル、専門職グループ等の名称も、独立した役職・連絡先と紙面での配置が整合する場合、表示名の候補として抽出する。display_identity_candidates に原文の行番号、役職と連絡先の行番号、候補区分を記録する。native_display_identity は屋号・施設名等であり、運営法人の正式商号の推定ではない。同じ名称種別の公式記載と照合し、屋号と法人名の違いだけから要修正を生成しない。共同広告や複数の候補は引き続き台帳と紙面を個別確認する。

1枠に複数の独立した法人名・組合名・連合会名が文字層の明瞭な行として存在するときは multiple_native_identities と native_identity_candidates を記録し、原文そのままの company_name の仮 field_targets を生成する（最大40件）。支店・支所の表示を商号から勝手に削除しない。仮対象は目視確認・承認を経て各団体の氏名、役職、拠点、電話等も別に列挙する。先頭団体の調査だけで共同枠を完了扱いしない。自動検索は未承認の複数対象を一括確定しない。

page_count は元PDFのページ数。校閲結果の audit_v4.pages で missing（台帳に残った枠なし）、review（未承認・警告・低信頼度の枠あり）を確認する。例外で解析できなかったページは page_analysis_failed、候補なしは no_frame_detected で再確認する。これらの仮枠を広告数に含めない。全ページに候補があっても、全枠の確認を証明できない間は掲載保留になる。転記MCPでも既知の総ページ数を page_count に渡せる。1回の校閲上限は200枠・512 KiB。分割時は全原稿の確認完了としない。

### 2. 広告主単位で一次情報を確認する

人がPDFの転記、広告主の同一性、公式URLを確認する。review.json の対象枠を approved にし、advertiser は正しい法人名、original_text は古い表記も含む印刷どおりの値にする。別途、枠IDをキーにした sites.json を用意する。以下は架空の例。

```json
{
  "P001-S0001": {
    "advertiser": "株式会社見本",
    "urls": ["https://example.invalid/company/"],
    "discover": false,
    "printed": {"company_name":"株式会社旧見本","representative":"旧田"}
  }
}
```

printed は任意。省略時は転記の独立した法人名行・役職氏名・住所や電話のラベル付き行、および市区町村・町名と番地を含む単独の住所行から抽出する。電話は「電話（〇九九）一二三│四五六七番」等、ラベル直後の縦書き漢数字も候補にする。異なる電話番号が複数あれば単一の値に自動確定せず、拠点別の field_targets を確認する。「フリーダイヤル」「フリーダイアル」（半角カナを含む）も電話の候補として保持する。市外局番が省略された番号は完全な番号として一致判定しない。FAXにだけ付いた番号は電話の根拠にできない。印刷値が転記に一致しなければ根拠不足。例のドメインは実在しない。PDFから自動でURLを採用しない。

共同広告や複数人の役職・氏名は、1枠を1法人・1名とはみなさない。明瞭な法人名行や役職付き氏名行（縦組みで分割された会長・社長を含む）を候補として抽出し、複数あれば個別の field_targets がない限り台帳の完了を認めない。企業名・代表者・役職・拠点・連絡先を別々に登録する。タイトルの個別 target は人物名を label、印字された役職を printed_value とする。共同枠の照合は単一の未指定対象に紐づけず、出典に対象の label と公式値を含める。原稿上の社名自体に誤りがある場合など、同一対象の根拠が不足するときは無理に確定しない。検出は明瞭な文字列に限定した補助監査であり、法人・人物の総数や兼務・役職後置・画像化文字を保証しない。紙面から台帳を作る際に全員・全法人を列挙する。

未登録候補は audit_v4.errors の multiple_identity_targets_missing / multiple_contact_targets_missing に記録し、coverage.undeclared_target_candidates はその件数（照合項目数とは別集計）を表示する。未登録が残っても根拠と対応が明確な別項目の照合件数は保持し、全項目照合枠数には含めない。企業名の英字全半角と建物の明確な階表記（例 6F／6階）は書式差として扱うが、異体字・町名・階数・明記された丁目と番号の違いは保持する。

```sh
python3 tools/official.py /private/review.json /private/sites.json --fetch-approved > /private/checked.json
node tools/freeze.cjs /private/checked.json /private/prediction.json
```

- 外部通信は上記の公式情報取得コマンドだけ。承認されたURLへのHTTPS GETで、広告原稿・検索語・鍵を送らない。相手サイトにはアクセス元や取得パスが伝わる。discover が true の場合だけ、同一ホストの「会社概要」等のリンクを1階層探索。指定URLを含め枠ごとに最大5件。リダイレクト、クエリ付きURL、非公開IPは使わない。Webページをデータとして解析し、スクリプトは実行しない。
- 静的HTMLの表・定義リストを対象とする。登録した法人名とページ上の法人名が一致する場合のみ5項目の根拠を採用。改称の検出には現在の法人名を登録する。公式値が複数、取得失敗のみ、法人名不一致のみなら照合不能。既存のfactsは自動上書きしない。取得し直す際は今回の原稿から新しい台帳を作る。
- 確認日時は取得時刻。掲載内容の更新日ではない。校閲日時より後または30日超前の出典、公式値の記載がないclaimは校閲処理で根拠不足にする。同名企業、古いページ、見出しの曖昧さ、非表示のHTML等は人が確認する。
- サイト内探索に有料APIは不要。未知の公式サイトを広域検索するには別途検索サービスまたは手動調査が必要。動的サイト、画像だけの会社情報、公式PDF、社名の自動追跡は対象外。
- [MCP手順](CHATGPT.md)に従い、送信許可のある checked.json を proofread_advertisement_v4 に渡す。確認後にのみ report を create_proofreading_report に渡す。MCP自体はネット検索しない。

### 3. 正解を記したPDFで独立採点する

校閲結果の固定とSHA-256の別途記録を済ませてから正解を開く。元PDFと同じページ構成・向き・寸法の正解PDFに、正しい広告枠ごとに四角形注釈を1個付ける。誤りのない枠も必要。注釈のコメントには次の形式でJSONを入れる。advertiser は広告主名の読み取りを採点するため原稿上の表記とする。全文 text は任意。

```json
{"advertiser":"株式会社旧見本","errors":[{"field":"company_name","original":"株式会社旧見本","suggestion":"株式会社見本"}]}
```

```sh
python3 tools/answer_pdf.py /private/paper.pdf /private/marked.pdf --reviewer checker01 --dataset synthetic > /private/key.json
python3 tools/score_review.py /private/prediction.json "$REGISTERED_SHA256" /private/key.json
```

人手で同じ原稿の正解か確認する。赤丸が画像に焼き込まれた原稿、空白ページを含む原稿、自由記述の訂正指示は [正解JSON](ground-truth.schema.json) に人が転記する。実原稿の評価は利用許可後に real を指定。正解のない項目は未測定。missed_errors、false_alarm_details、name_misses で個別の漏れと過剰指摘を確認する。人が修正した台帳の成績と自動抽出精度は別に集計する。

## 一括実行

[PDFのローカル処理、許可済み社名での候補自動検索、ChatGPTでの試験手順](CHATGPT.md#公式サイトの候補検索を含む一括校閲)

### 新規の合成原稿での独立採点

`tools/holdout.py` は30枠の新しいPDF、模擬検索応答と模擬会社概要ページ、別の正解JSONを生成する。7種類（企業名・代表者・役職・住所・電話・FAX・URL）の相違を各3件、残り9枠は相違なしとして無作為に配置する。許容される住所・電話・FAXの書式差も含む。URLのパスの大文字と小文字の差も検査する。住所の相違3件はすべて「住所」ラベルを省略し、番地または階数の誤りを含める。建物名・階数は別行に印刷し、他の枠にもラベルなしの住所を無作為に含める。電話の相違3件もラベルを省略し、他の枠は独立番号行または「電話（代表）」を含める。実在企業・外部検索・顧客原稿は使用しない。検証担当者は予測処理へ正解ファイルを渡さず、結果のSHA-256を固定してから採点する。

```sh
python3 tools/holdout.py generate /tmp/v4-fresh
digest=$(python3 tools/holdout.py predict /tmp/v4-fresh/materials /tmp/v4-fresh/frozen.json)
python3 tools/score_review.py /tmp/v4-fresh/frozen.json "$digest" /tmp/v4-fresh/key.json
```

既存ディレクトリ・予測ファイルの上書きは拒否する。任意の `--seed` で再現でき、未指定なら配置と数字は無作為に生成される。CIでは固定seedを使用する。通常の採点は原稿のネイティブ文字を用いる。別途 `predict --ocr jpn+jpn_vert` を試せるがOCR精度は通常の合成OCR回帰テストでも別評価する。模擬検索は社名誤りがあっても候補ページを返す想定であり、実際の検索サービスでの候補発見率を測定しない。合成原稿は全枠未承認のまま（外部照合完了とはならない）。実原稿の精度や独立した第三者によるブラインド評価を保証しない。

### 複数拠点・兼務・類似社名の安全網

- 明示的な「本社」「営業所」「所在地」等と市区町村・数字を含む住所行から複数の住所候補を抽出し、別の拠点の未宣言を監査に残す。同じ住所でも別ラベルの拠点は分ける。同一住所の「住所」「本社所在地」等の重複表記は統合する。市区町村・町名・番地を含むラベルなしの独立住所行も候補にする。会場や開催文として明示された行を除外し、複数候補を自動的に単一住所へ絞らない。ただし会場や拠点の同一性、地図・文章中・難読の住所は紙面確認と個別台帳が必要。
- 同一人物でも複数の明示役職があれば各役職を独立照合する。部署・兼務先は原稿・出典で確認する。
- 自動候補検索では、明示された企業名が1文字違っていても、同一候補ホストで住所と電話の双方が明確に一致する場合だけ `possible_name_error` として社名の相違を提示する。候補が複数・片方しか合わない・正式名を確定できない場合は未確定。類似候補から代表者や住所等をコピーして照合済みにはしない。検索自体は許可済み合成データ専用、API未設定時は無効。通常のChatGPT検索でも正式商号・法人の同一性を別途確認する。

- 転記・出典により長い住所・社名・氏名・役職・URLの候補が明確にあるとき、途中の文字列だけの一致を根拠不足にする。明示的な番地と建物名・階数を保持する。保存時にも同じ検査を行う。候補抽出できない原稿や引用省略の検出を保証するものではない。

電話ラベルのない独立行（例：076-123-4567）と「電話番号（代表）」も電話候補として監査する。FAX専用番号・郵便番号・書式なしの数字列を電話と推測しない。明示された電話ラベルの直後に桁不足やOCR誤認識がある場合も対象外にできない。候補は番号の所有者を証明しないため、所属拠点と公式根拠の確認は必須。

住所行の直後に独立した建物名・階数・部屋番号の行がある場合は同じ住所の候補として扱う。「本社」「営業所」と住所の間に区切りがなくても拠点ラベルを保持する。番地だけの部分一致で確認済みにできない。隣接行の所属は幾何配置と紙面で確かめ、別住所・会場・文章を不用意に結合しない。

明示された本社・東京本社・支店・工場などの連絡先は、公式記載でも同じ拠点と値の対応を確認する。別拠点の同一住所や別番号を根拠に自動訂正しない。明示拠点に対して拠点ラベルのない出典は根拠不足とし、同じ拠点名と値を含む該当記載を取り直す。保存時の監査でもこの条件を適用する。複雑な表・離れた見出し・拠点の別称は自動確定しない。静的HTMLの会社概要では「正式社名」「代表番号」「代表電話番号」等の明示ラベル、英語名の併記、改行で区切られた複数代表者と複合役職を扱う。複数候補は自動選択せず、役職と人物の対応を出典と照合する。

### 赤字訂正のみの正解原稿による再評価

正解PDFが全枠・全項目の正誤を網羅していない場合は、採点キーに `annotation_scope: "marked_only"` を明示する。実原稿の採点ではこの選択を必須とし、全枠を独立に確認済みの場合だけ `complete` を指定する。画像上に直接描いた赤丸・手書き訂正は自動変換せず、原稿を見て該当枠の座標、原文、訂正値を手動転記する。キーは元PDFのSHA-256と照合し、予測結果を固定してから採点する。

印字の全角・縦書き等、正解として事前に許容する別表記は `alternate_originals` / `alternate_suggestions` に完全な値として列挙する。文字の曖昧一致や部分一致は使わない。既知の誤りへの一致と、掲載時点が未確定の暫定指摘を別集計する。赤字以外の指摘は誤検出とは断定せず未採点にし、誤検出数・余分な枠数は算出しない。採点対象枠の recall を原稿全体の精度と読み替えない。以前に正解を見た資料は回帰確認用であり、初見検出精度ではない。

会長の原稿名を、別人物の社長の公式記載だけで置き換えるような明確な役職対象違いは根拠不足として保留する。同じ氏名の照合と役職の照合は独立する。役職が省略されているだけの場合は自動的に矛盾とは判定しない。候補抽出できない肩書、兼務、発効日については引き続き原稿画像と公式資料で確認する。

### 会社側ChatGPTへの引継ぎ

[会社側の既存アプリへの反映・切替計画](COMPANY_HANDOVER.md) を参照。検証版の合格と別途の本番切替承認までは既存の会社側システムを変更しない。
