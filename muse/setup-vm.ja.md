# 手順書 3: Muse の VM への配置と動作確認

[English](setup-vm.md) | 日本語

手元の PC (Mac か Linux) で準備したものを Muse の VM に置き、テストカード1枚が AnkiDroid に届くまでを確かめます。
先に [手順書 1](../docs/setup-cloudflare-and-google.ja.md) と [手順書 2](../docs/setup-cloudflare-access.ja.md) を終わらせてください。

作業は「手元の PC での準備」「Muse への依頼」「動作確認」の3段階です。以降、リポジトリを置いたフォルダを `anki-talk/` と書きます。

## 1. 手元の PC での準備

### 1-1. AnkiDroid を同期しておく

VM は最初に AnkiWeb からコレクション全体を取り込みます。取り込む前に、AnkiDroid で同期して AnkiWeb を最新にしておいてください。

### 1-2. ZIP を作る

```sh
cd anki-talk
npm run bundle
```

`dist/anki-talk-muse.zip` ができます。プログラムと Muse 向けの指示だけが入っており、秘密情報は入っていません。中の `ankitalk/config.example.json` には、`deploy.config.json` から自分の batch API の URL が書き込まれます。

### 1-3. 秘密情報のファイルを2つ作る

手元の PC に ankitalk を入れ、ターミナルで次を実行します。入力を求められたら、端末に直接入力してください。Python 3.12 以上が必要です ([uv](https://docs.astral.sh/uv/) を使う例)。

```sh
cd anki-talk/ankitalk
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e .
mkdir -p -m 700 ~/anki-talk-secrets
.venv/bin/ankitalk login --key-file ~/anki-talk-secrets/ankiweb.json
.venv/bin/ankitalk save-access-token --file ~/anki-talk-secrets/access-token.json
```

- `login`: AnkiWeb のメールアドレスとパスワードを入力します。パスワードは保存されず、同期キーだけがファイルに書かれます。
- `save-access-token`: Cloudflare のサービストークン `anki-talk-muse` の Client ID と Client Secret を入力します。

どちらのファイルも、本人だけが読める権限 (0600) で作られます。

## 2. Muse への依頼

1. 次の3つのファイルを Muse のチャットに添付します。
   - `dist/anki-talk-muse.zip`
   - `~/anki-talk-secrets/ankiweb.json`
   - `~/anki-talk-secrets/access-token.json`
2. 下の「依頼文」を送ります。

秘密情報のファイルは、中身をチャットに貼らず、ファイルとして添付してください。

### 依頼文 (ここから下を Muse に送る)

```text
anki-talk の仕組みを、あなたの VM に配置してください。添付した3つのファイルを使います。

守ってほしいこと
- ankiweb.json と access-token.json は秘密情報です。中身を表示、要約、引用しないでください。cat などで開かず、移動と権限の変更だけを行ってください。
- 手順にないコマンドで Anki のコレクションや AnkiWeb を操作しないでください。
- 各手順の結果は、コマンドの出力 (JSON) の status と、エラーがあればその内容だけを報告してください。

手順
1. ZIP を展開する。
   cd ~/workspace && python3 -m zipfile -e <添付の anki-talk-muse.zip のパス> .
   ~/workspace/anki-talk/ankitalk と ~/workspace/anki-talk/muse ができていることを確認する。
2. 仮想環境を作り、インストールしてテストを実行する。
   cd ~/workspace/anki-talk
   python3 -m venv .venv
   .venv/bin/pip install -e './ankitalk[test]'
   .venv/bin/python -m pytest -q ankitalk/tests
   テストがすべて通ったかを報告する。
3. 秘密情報を置く。
   mkdir -p ~/workspace/anki-talk/secrets && chmod 700 ~/workspace/anki-talk/secrets
   添付の ankiweb.json と access-token.json を ~/workspace/anki-talk/secrets/ に移動し (コピーではなく移動)、chmod 600 にする。
   添付ファイルの元の場所に、コピーが残っていないことを確認する。
4. 設定ファイルを作る。
   cp ~/workspace/anki-talk/ankitalk/config.example.json ~/workspace/anki-talk/ankitalk.json
   中身は変更しない。
5. batch API につながるか確認する。
   ~/workspace/anki-talk/.venv/bin/ankitalk pending --config ~/workspace/anki-talk/ankitalk.json
6. AnkiWeb からコレクションを取り込む (初回だけの操作)。
   ~/workspace/anki-talk/.venv/bin/ankitalk sync --config ~/workspace/anki-talk/ankitalk.json --allow-initial-download
   出力の status (downloaded になるはず) と notes (ノート数) を報告する。
   status が stopped の場合は、message をそのまま報告して止まる。
7. デッキとノートタイプの一覧を出す。
   ~/workspace/anki-talk/.venv/bin/ankitalk inspect --config ~/workspace/anki-talk/ankitalk.json
   出力の decks (名前とカード数)、notetypes (名前、ノート数、expression_from、examples)、vocabulary を、表にして見せる。
```

## 3. 設定を決める

1. 手順 7 の一覧を見て、下の表の設定を決めます。
2. Muse に「ankitalk.json の conversation_decks を [...] にして」のように頼みます。
3. Muse に `inspect` をもう一度実行してもらい、`vocabulary` の件数を確かめます。

| 設定 | 意味 | 初期値 |
|---|---|---|
| `conversation_decks` | Claude が会話で使う単語を読むデッキ。サブデッキも含む。 | `null` (すべてのデッキ) |
| `expression_fields` | ノートタイプごとに、表現が入っているフィールド。`examples` が表現になっていないノートタイプだけ指定する。 | `{}` (先頭のフィールド) |
| `new_card_deck` | 新しく作るカードの保存先。既存のデッキとは別の新しいデッキ。 | `"anki-talk"` |

- 指定しなかったデッキの単語も単語一覧には入り、予約の重複チェックに使われます。会話に使われないだけです。
- `new_card_deck` のデッキは、最初のカードを作るときに自動で作られます。会話に使うデッキを絞る場合は、このデッキも `conversation_decks` に入れると、作ったカードの表現も会話に出てくるようになります。

## 4. テストカード1枚で通しで確かめる

1. Claude の音声会話か Muse のチャットで、表現を1つ予約します (例: 「覚えて: call it a day」)。
2. Muse に「~/workspace/anki-talk/muse/daily_job.ja.md の『ジョブの指示』を、スケジュールには登録せず、今1回だけ実行して」と頼みます。
3. 報告に、予約した表現が追加した表現として出ることを確かめます。
4. AnkiDroid で同期し、`anki-talk` デッキに次のカードがあることを確かめます。
   - イラスト、例文、2つの再生ボタン (見出しと例文)
   - 裏面の日本語の解説、発音記号、類義語、詳細の折り畳み
5. 既存のデッキのカード数と学習の予定が変わっていないことを確かめます。
6. Claude の音声会話で新しい会話を始め、Anki の単語が会話に出てくることを確かめます。

イラストが表示されない場合は、Muse に `card-<id>.json` の `image` を PNG にして作り直すよう頼みます。WebP を表示できない端末があります。

## 5. 定期実行と「覚えて」を登録する

1. Muse に「~/workspace/anki-talk/muse/daily_job.ja.md の『ジョブの指示』を、毎日 5:00 (Asia/Tokyo) のジョブとして登録して」と頼みます。時刻は好みで変えて構いません。
2. Muse に「~/workspace/anki-talk/muse/remember.ja.md の『指示』を長期記憶として保存して」と頼みます。新しい会話で「覚えて: call it a day」と話して試します。
3. Claude のプロジェクトに [会話の指示](../docs/claude-instructions.ja.md) を入れます。

## 6. 手元の PC の秘密情報を消す

VM に置けたら、手元の PC の秘密情報のファイルは不要です。

```sh
rm ~/anki-talk-secrets/ankiweb.json ~/anki-talk-secrets/access-token.json
rmdir ~/anki-talk-secrets
```

もう一度必要になったら、手順 1-3 で作り直せます。

## プログラムを更新するとき

1. `npm run bundle` で ZIP を作り直します。
2. ZIP を Muse のチャットに添付し、下の依頼文を送ります。

`ankitalk.json`、`secrets`、`data` は ZIP に含まれないので、上書きされません。

```text
anki-talk のプログラムを更新します。添付の ZIP を使ってください。secrets の中のファイルは開かないでください。
1. cd ~/workspace && python3 -m zipfile -e <添付の ZIP のパス> .
2. cd ~/workspace/anki-talk && .venv/bin/pip install -e './ankitalk[test]' && .venv/bin/python -m pytest -q ankitalk/tests
3. テスト結果の最後の行を見せてください。
```
