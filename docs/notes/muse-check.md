# Checking what the Muse VM can do

> A record from building the project. It keeps, as they were, the prompts and results from checking what the Muse VM can do. It is not a setup guide.

Before building anything, this checks whether Anki card creation and sync can run on the Muse VM.
Paste the "prompt" below into a Muse chat, and check the results it returns. The results are recorded in `muse-capabilities.md`.

The prompt only asks for checks. It does not touch the Anki collection, the AnkiWeb account or any password.

## Prompt (paste everything below into Muse)

The prompt was sent in Japanese and is kept as sent.

```text
あなたの Linux VM で、これから作る仕組みが動くかを確認したいです。
確認だけを行い、結果を報告してください。次のことは行わないでください。
- Anki のコレクションの作成、AnkiWeb へのログインや同期
- パスワードや API キーなどの入力を私に求めること
- 定期ジョブや常駐プロセスを残すこと (確認用に作ったものは最後に消す)

各項目について「できた / できなかった / 未確認」と、実行したコマンド、出力の要点を教えてください。

1. 環境
   - OS とバージョン、CPU アーキテクチャ、Python のバージョン、pip の有無。
   - VM のファイルは会話をまたいで残るか。残る場所のパスと、使える容量。

2. 外部への HTTPS 通信
   - 次のコマンドの HTTP ステータスを教えてください。
     curl -s -o /dev/null -w '%{http_code}\n' -A 'anki-talk-check/1.0' https://example.com/
   - Python の requests か urllib で、User-Agent ヘッダーを 'anki-talk-check/1.0' にして同じ URL を取得できるか。
   - (URL が下に書かれている場合だけ) 次の URL に POST して、ステータスが 401 になるか。
     URL: <MCP サーバーの URL。未デプロイならこの行ごと削除>

3. Anki の Python ライブラリ
   - 新しい仮想環境を作り、pip install anki を実行できるか。入ったバージョンは何か。
   - その環境で python -c "import anki; from anki.collection import Collection; print(anki.version)" が動くか。
   - 一時ディレクトリに空のコレクションを作って閉じられるか (同期はしない)。確認後は削除してください。

4. 定期実行
   - 毎日決まった時刻に、VM 上のスクリプトとあなたへの指示を実行する方法は何か (cron、スケジュール機能など)。
   - 定期実行のとき、あなた (エージェント) が文章、画像、音声を生成し、その結果を VM のスクリプトに渡せるか。
   - 定期実行のジョブから、直近 48 時間の私との会話履歴を読めるか。

5. 生成したファイルの保存
   - 画像を1枚生成し、VM 上に PNG か JPEG のファイルとして保存できるか。サイズと保存先を教えてください。
   - 英語の短い文の読み上げ音声を生成し、VM 上に MP3 のファイルとして保存できるか。使える声の種類も教えてください。
   - 確認用に作ったファイルは最後に削除してください。

6. ファイルの受け渡し
   - 私が用意した Python のソースコード (数十ファイル) を VM に置く方法は何か (チャットへの添付、git clone、URL からのダウンロードなど)。
   - VM 上のファイルを、あとから私が差し替える方法は何か。

7. 秘密情報の置き場所
   - API のトークンのような秘密情報を、チャットに書かずに VM のスクリプトから読めるようにする方法はあるか (Secure Vault、保護された領域のファイルなど)。
   - その値は、あなたの返答やログに表示されずに済むか。

8. チャットからのスクリプト実行
   - スマホの通常のチャットで私が「〜を覚えて」と言ったとき、あなたが VM 上の決まったスクリプトをその場で実行できるか。
   - 「覚えてと言われたら、このスクリプトを実行する」という指示を、新しい会話でも常に覚えておけるか。その方法は何か。

最後に、できなかった項目と、その代わりにできることがあればまとめてください。
```

## What to do with the results

- If 2 or 3 is not possible: the batch cannot run on the Muse VM. Discuss where to run it.
- If 8 is not possible: reservations from Muse are made by having the daily job pick up expressions the user said "覚えて" (remember) about in recent conversations. This requires that the conversation history in item 4 can be read.
- If 5 is not possible: look for another way to generate the illustration or the audio.

## Note: about the User-Agent

For workers.dev URLs, Cloudflare automatically refuses some default values, such as Python's standard User-Agent (error 1010). So the batch scripts always send a custom User-Agent. This is why item 2 sets the User-Agent.
