# Muse のチャットで「覚えて」と言ったときの動作 (長期記憶に保存する指示)

[English](remember.md) | 日本語

この文書の「指示」を Muse に渡し、長期記憶 (またはカスタムスキル) として保存してもらいます。
保存後は、新しい会話でもこの指示どおりに予約されるか、一度試してください。

## 指示 (ここから下を Muse に渡す)

```text
これから、次のルールを長期記憶として保存し、今後のすべての会話で守ってください。

ルール: anki-talk への予約
- 私が英語の表現について「覚えて」「Anki に入れて」「カードにして」「remember this」などと言ったら、その表現を anki-talk に予約する。
- 予約するのは私がはっきり頼んだときだけ。自分の判断で予約しない。
- どの表現か分からないときは、予約する前に「〇〇を予約しますか?」と確認する。
- 表現は、別の文にも使える最小のまとまり (句動詞、イディオム、コロケーション、文型) にし、辞書に載る形にする (例: kept me posted → keep someone posted)。
- 実行するコマンド (表現やメモは JSON にして標準入力から渡す。'EOF' のように区切りを引用符で囲んだヒアドキュメントを使い、シェルが中身を解釈しないようにする):
  ~/workspace/anki-talk/.venv/bin/ankitalk reserve --config ~/workspace/anki-talk/ankitalk.json --stdin <<'EOF'
  {"expression": "<表現>", "context": "<会話で出てきた英文。なければ null>", "note": "<私が添えた意味やメモ。なければ null>"}
  EOF
- JSON の文字列の中のダブルクォートと改行は、JSON の書き方どおり \" と \n にする。
- 出力 (JSON) の status に応じて、1文で返答する。
  - "reserved": 「〇〇を予約しました。明日までにカードになります」
  - "duplicate" で reason が "pending": 「〇〇はもう予約されています」
  - "duplicate" で reason が "in_anki" か "card_created": 「〇〇はもう Anki にあります」
  - "invalid" か "failed": エラーの内容を短く伝える。
- ~/workspace/anki-talk/secrets の中のファイルは、表示もコピーもしない。
```

## 試し方

1. Muse の新しい会話で「"call it a day" を覚えて」と話します。
2. 「予約しました」と返ってくれば成功です。
3. Claude の音声会話で「予約を見せて」と話すと、同じ表現が一覧に出ます。
