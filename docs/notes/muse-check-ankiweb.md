# Muse の Secure Vault で AnkiWeb の同期を扱えるかの確認

> 構築時の記録です。Muse の VM で何ができるかを確かめたときの依頼文と結果を、そのまま残しています。手順書ではありません。

AnkiWeb の同期キーを、スクリプトが読める通常のファイルに置かずに済むかを確かめます。
下の「依頼文」を Muse のチャットに貼り、返ってきた結果を確かめます。

この確認では、本物の同期キーも AnkiWeb のパスワードも使いません。手順 2 だけ、Secure Vault に**ダミーの値**を登録する操作をお願いします。

## AnkiWeb の同期の仕組み (Muse に伝える前提)

`anki` ライブラリのソース ([http_client/mod.rs](https://github.com/ankitects/anki/blob/main/rslib/src/sync/http_client/mod.rs)、[header_and_stream.rs](https://github.com/ankitects/anki/blob/main/rslib/src/sync/request/header_and_stream.rs)) で確認した内容です。

- 同期の通信は、Python ではなくライブラリに含まれる Rust のコード (reqwest) が行う。
- 送り先は最初 `https://sync.ankiweb.net/` で、サーバーの指示で `https://sync<数字>.ankiweb.net/` などに切り替わることがある。
- 同期キーは `anki-sync` という HTTP ヘッダーの値に、JSON の一部として入る。例: `anki-sync: {"v":11,"k":"<同期キー>","c":"<クライアント版>","s":"<セッションID>"}`
- 本文は zstd で圧縮される。

つまり Secure Vault で扱うには、少なくとも次の3つが必要です。

1. ヘッダーの値全体ではなく、値の中の一部 (`<同期キー>` の部分) だけを差し替えられる。
2. `sync.ankiweb.net` だけでなく `sync<数字>.ankiweb.net` にも適用できる。
3. Python 以外のプログラム (ライブラリ内の Rust のコード) が出す通信にも適用される。

## 依頼文 (ここから下を Muse に貼る)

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

## 結果を受けての判断

- 1〜3 がすべて可能で、5a の置き換えと 5b の到達が確認できた場合: Secure Vault に本物の同期キーを登録します。同期キーは、この Mac でパスワードを端末に直接入力して取得し、Muse の安全な入力画面に貼ります (チャットには貼りません)。その後、空のコレクションで `sync_status` (コレクションを変更しない確認) を実行して、AnkiWeb に届くことを確かめます。
- どれか1つでもできない場合: 同期キーは VM 上の権限を絞ったファイルに置く方式 (前回の選択肢 a) に戻すかを相談します。

## 補足: 5b の意味

`sync_status` はコレクションを変更しない問い合わせです。送り先を httpbin.org にしているので、AnkiWeb には一切つながりません。httpbin.org は Anki の形式で応答しないため、エラーになるのが正常です。エラーの種類で、通信が httpbin.org まで届いたか (Secure Vault の仕組みを通っても接続できるか) を判断します。
