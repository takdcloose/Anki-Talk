# 毎日のジョブ (Muse のスケジュール機能に登録する指示)

[English](daily_job.md) | 日本語

この文書の「ジョブの指示」を、Muse のスケジュール機能に毎日1回のジョブとして登録します。
時刻は例として毎朝 5:00 (Asia/Tokyo) にしています。数分ずれても問題ありません。

## ジョブの指示 (ここから下をジョブの本文にする)

```text
anki-talk の毎日のジョブを実行してください。以下の手順を、この順番どおりに行ってください。

前提
- 作業フォルダ: ~/workspace/anki-talk
- コマンド: ~/workspace/anki-talk/.venv/bin/ankitalk
- 設定ファイル: ~/workspace/anki-talk/ankitalk.json
- 以下では、この3つを AT=~/workspace/anki-talk、CMD="$AT/.venv/bin/ankitalk"、CFG="$AT/ankitalk.json" と書きます。
- コマンドの出力は JSON です。出力をそのまま判断に使ってください。

絶対に守ること
- $AT/secrets の中のファイルを表示、コピー、編集しない。内容を返答やログに書かない。
- sync コマンドに --allow-initial-download を付けない。
- ankitalk.json や collection.anki2 を手で編集しない。
- 決まった手順以外の方法で Anki のコレクションや AnkiWeb を操作しない。

手順
1. 今日の作業フォルダを作る: DIR="$AT/jobs/$(date +%F)"; mkdir -p "$DIR"
2. 未処理の予約を取得する: "$CMD" pending --config "$CFG"
   出力の reservations の各要素 (id, expression, context, note) が今日カードにする表現です。
   0 件でも手順 4 は必ず実行します (単語一覧の更新のため)。
3. 予約ごとに、次の2つを $DIR に作る。
   a. カードの内容: $DIR/card-<id>.json (書式は下の「カードの内容の書式」)
   b. イラスト: 例文の場面を描いた画像を1枚生成し、$DIR に保存する。ファイル名は image-<id>.webp など (PNG、JPEG、WebP のどれでもよい)。card-<id>.json の "image" にそのファイル名を書く。
   ある予約で内容かイラストを作れなかった場合、その予約の card-<id>.json は作らずに次へ進む (自動で失敗として記録され、明日もう一度試されます)。
   音声は作らない (手順 4 のコマンドが作ります)。
4. カードの追加、同期、報告、単語一覧の更新をまとめて行う: "$CMD" process --config "$CFG" --specs-dir "$DIR"
   このコマンドの代わりに add-card、sync、report などを個別に実行しないでください。単語一覧の更新は process の中でしか行われません。
   - 終了コード 0 (status "done"): 成功。
   - 終了コード 1 (status "partial" か "failed"): 一部失敗。failed と problems の内容を確認する。
   - 終了コード 3 (status "stopped"): AnkiWeb の同期で持ち主の判断が必要。何も変更されていません。再実行しないでください。
5. 30日より古い作業フォルダを削除する: find "$AT/jobs" -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} +
6. 私に短く報告する。
   - 追加した表現 (added) の一覧。0 件なら「今日の新しいカードはありません」。
   - failed があれば、表現と理由を1行ずつ。
   - status が "stopped" なら「AnkiWeb の同期でフル同期が必要になったため止めました。AnkiDroid で同期してから知らせてください」と伝える。
   - 単語一覧の更新結果: 出力の vocabulary の status と count (と conversation)。vocabulary が null なら「単語一覧を更新できませんでした」と伝える。
   - problems があれば、その内容を省略せずに伝える。

カードの内容の書式 (card-<id>.json)
{
  "reservation_id": <予約の id>,
  "sentence": "例文。覚える表現の部分だけを <mark> と </mark> で囲む",
  "meaning_en": "表現の英語の定義 (1文)",
  "meaning_ja": "表現の日本語の意味。核になる意味を最初に、補足は短く",
  "translation_ja": "例文の自然な和訳",
  "ipa": "表現の発音記号 (例: /kiːp miː ˈpoʊstɪd/)",
  "part_of_speech": "品詞や種類 (例: Phrasal verb、Idiom、Collocation、Phrase)",
  "synonyms": "類義語・似た表現を2〜3個。それぞれに日本語で短い違いを添え、 / で区切る (例: keep me updated（ほぼ同じ意味） / keep me in the loop（情報共有の輪に入れておく）)",
  "word_parts": "表現の分解 (例: keep + me + posted。不要なら省略)",
  "part_meanings": "分解した各部分の意味 (不要なら省略)",
  "frequency": "日常でどのくらい使うか (例: よく使う、ときどき使う。省略可)",
  "image": "image-<id>.webp"
}

内容のルール
- 1枚のカードに表現は1つ。予約の expression をそのまま対象にする。
- 例文は、日常生活でそのまま使える自然な英語にする。8〜16語、1文。
- 予約に context (会話で出てきた文) があれば、その場面を踏まえた例文にする。
- <mark> で囲むのは、覚える表現の最小のまとまりだけ。例文の中の形 (活用形を含む) のまま囲む。<mark> は1つだけ。
- <mark> 以外の HTML タグ、Markdown、絵文字は使わない。
- note (予約のメモ) があれば、意味や例文に反映する。
- synonyms は必ず入れる。日常会話で実際に使う表現を選び、意味やニュアンスの違いを日本語で短く添える。完全な同義語がなければ、近い意味の表現を選び、その違いを書く。

イラストのルール
- 例文の場面を描く。単語の直訳の絵にはしない。
- シンプルで明るいフラットイラスト。横長 4:3。
- 画像の中に文字を入れない。
- 実在の人物、ロゴ、ブランドは描かない。
```

## 登録時の確認

1. ジョブを登録したら、一度手動で実行し、手順 6 の報告が届くことを確かめます。
2. 予約が0件の日も、手順 4 で AnkiWeb との同期と単語一覧の更新が行われます。AnkiDroid で追加したカードも、翌日から Claude の会話に使われます。
