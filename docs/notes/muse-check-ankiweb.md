# Checking whether Muse's Secure Vault can handle AnkiWeb sync

> A record from building the project. It keeps, as they were, the prompts and results from checking what the Muse VM can do. It is not a setup guide.

This checks whether the AnkiWeb sync key can be kept out of a normal file that scripts can read.
Paste the "prompt" below into a Muse chat, and check the results it returns.

This check uses neither the real sync key nor the AnkiWeb password. Only step 2 asks you to register a **dummy value** in Secure Vault.

## How AnkiWeb sync works (background to give Muse)

This was confirmed in the source of the `anki` library ([http_client/mod.rs](https://github.com/ankitects/anki/blob/main/rslib/src/sync/http_client/mod.rs), [header_and_stream.rs](https://github.com/ankitects/anki/blob/main/rslib/src/sync/request/header_and_stream.rs)).

- The sync traffic is sent by Rust code inside the library (reqwest), not by Python.
- The first destination is `https://sync.ankiweb.net/`. The server can tell the client to switch to `https://sync<number>.ankiweb.net/` or similar.
- The sync key goes into the value of the `anki-sync` HTTP header, as part of a JSON object. Example: `anki-sync: {"v":11,"k":"<sync key>","c":"<client version>","s":"<session ID>"}`
- The body is compressed with zstd.

So Secure Vault needs at least these three things:

1. It can replace part of a header value (the `<sync key>` part), not only the whole value.
2. It applies to `sync<number>.ankiweb.net` as well as `sync.ankiweb.net`.
3. It applies to traffic from programs other than Python (the Rust code inside the library).

## Prompt (paste everything below into Muse)

The prompt was sent in Japanese and is kept as sent.

```text
前回の確認の続きです。AnkiWeb の同期で使う「同期キー」を、Secure Vault に登録してスクリプトからは値を読めない形で使えるかを確認したいです。
確認だけを行い、結果を報告してください。AnkiWeb へのログインや同期、本物の同期キーやパスワードの入力の依頼はしないでください。

前提:
- 同期の通信は、Python の anki ライブラリに含まれる Rust のコード (reqwest) が行います。Python の requests ではありません。
- 送り先は https://sync.ankiweb.net/ で、途中から https://sync<数字>.ankiweb.net/ に切り替わることがあります。
- 同期キーは anki-sync というヘッダーの値に、JSON の一部として入ります。
  例: anki-sync: {"v":11,"k":"<同期キー>","c":"26.11","s":"abc123"}
- 本文は zstd で圧縮されます。

質問:
1. Secure Vault の差し込みはどういう仕組みですか (送信を中継するプロキシ、環境変数、専用のコマンドなど)。
   Python の requests 以外のプログラム (curl、Rust の reqwest など) が出す通信にも適用されますか。
   VM の環境変数に HTTPS_PROXY や SSL_CERT_FILE などの設定があれば、名前だけ教えてください (値は不要です)。
2. ヘッダーの値の一部だけを差し替えられますか (例: JSON の中の "k" の値だけ)。
   それとも、ヘッダーの値全体を置き換える方式だけですか。
3. 対象のホストに、ワイルドカード (例: *.ankiweb.net) や複数のホストを指定できますか。
4. 登録した値をスクリプト側で参照するときの書き方 (プレースホルダーの文字列など) を教えてください。

5. 実地の確認: 私が Secure Vault に、ダミーの値を次の条件で登録します。登録が済んだら、次の確認をしてください。
   - 対象ホスト: httpbin.org
   - 値: anki-talk-dummy-value (本物の秘密ではありません)
   確認:
   a. curl で https://httpbin.org/headers に、次のヘッダーを付けて GET してください。
      anki-sync: {"v":11,"k":"<ダミーの値のプレースホルダー>","c":"26.11","s":"abc123"}
      返ってきた JSON の anki-sync ヘッダーの "k" が anki-talk-dummy-value に置き換わっているかを教えてください。
   b. 新しい仮想環境に anki を入れ、Python から次を実行して、エラーの内容を教えてください。
      httpbin.org は Anki のサーバーではないので失敗するのが正常です。知りたいのは、通信が httpbin.org まで届いたか (接続や証明書のエラーではないか) です。
        from anki.collection import Collection
        from anki.sync import SyncAuth
        import tempfile, os
        d = tempfile.mkdtemp()
        col = Collection(os.path.join(d, "collection.anki2"))
        try:
            col.sync_status(SyncAuth(hkey="<ダミーの値のプレースホルダー>", endpoint="https://httpbin.org/anything/"))
        except Exception as e:
            print(type(e).__name__, e)
        finally:
            col.close()
   確認が終わったら、仮想環境と一時ファイルを削除してください。ダミーの値の登録は私が削除します。

最後に、AnkiWeb の同期キーを Secure Vault で扱えそうか、扱えない場合はその理由をまとめてください。
```

## What to do with the results

- If 1 to 3 are all possible, and both the replacement in 5a and the arrival in 5b are confirmed: register the real sync key in Secure Vault. Get the sync key on this Mac by typing the password directly in the terminal, and paste it into Muse's secure input screen (not into the chat). Then run `sync_status` (a check that does not change the collection) with an empty collection, and confirm it reaches AnkiWeb.
- If even one of them is not possible: discuss whether to go back to keeping the sync key in a file with restricted permissions on the VM (option a from the previous check).

## Note: what 5b means

`sync_status` is a query that does not change the collection. The destination is httpbin.org, so it never connects to AnkiWeb. httpbin.org does not answer in Anki's format, so an error is expected. The kind of error shows whether the traffic reached httpbin.org (whether it can still connect when it goes through Secure Vault).
