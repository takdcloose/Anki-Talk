# anki-talk

[English](README.md) | 日本語

Claude の音声モードで英会話を練習し、その内容を Anki のデッキとつなげます。すべて無料プランで動きます。

- **話す:** 会話の最初に、Claude が Anki のコレクションから表現を読み込み、会話の中で使います。あなたの発言が手持ちの表現で言い換えられるときは、Claude が教えてくれます ("You could also say that with ...")。
- **覚える:** 会話中に「覚えて」(remember that) と言うと、その表現が予約されます。スマホの Muse のチャットからも予約できます。
- **復習する:** 翌朝までに、イラスト・例文・音声 2 つ (表現と例文)・同義語の入ったカードが AnkiDroid に届きます。
- **また話す:** 新しいカードは単語一覧に加わり、次の会話で使われます。

<table>
  <tr>
    <th>Claude の音声モード</th>
    <th>Anki カード (表)</th>
    <th>Anki カード (裏)</th>
  </tr>
  <tr>
    <td><img src="docs/images/claude.png" alt="Anki の表現を使った Claude との音声会話" width="260"></td>
    <td><img src="docs/images/card-front.png" alt="anki-talk のカードの表: 表現、イラスト、例文、音声" width="260"></td>
    <td><img src="docs/images/card-back.png" alt="anki-talk のカードの裏: 発音、日本語の意味、例文、同義語" width="260"></td>
  </tr>
</table>

```mermaid
flowchart LR
    A[Claude と話す] -->|覚えて| B[予約]
    B -->|毎日のジョブ| C[Anki カード]
    C -->|AnkiDroid で復習| D[単語一覧]
    D -->|会話の最初に読み込む| A
```

## 構成

```mermaid
flowchart LR
    A[Claude<br>音声モード] -->|OAuth + MCP| B[mcp-server]
    B -->|トークンの確認| C[auth-server<br>Google ログイン]
    B --> D[(D1<br>単語一覧と予約)]
    E[batch-api<br>Cloudflare Access] --> D
    F[Muse VM<br>ankitalk] -->|サービストークン| E
    F -->|カード追加と同期| G[AnkiWeb]
    G <--> H[AnkiDroid]
```

| フォルダ | 動く場所 | 役割 |
|---|---|---|
| `workers/auth-server` | Cloudflare Workers | OAuth の認可サーバー。許可した Google アカウント 1 つにだけトークンを発行します。 |
| `workers/mcp-server` | Cloudflare Workers | Claude のコネクタ。ツール: `get_vocabulary`, `remember_expression`, `list_pending`, `ping`。 |
| `workers/batch-api` | Cloudflare Workers | Muse VM 専用の API。Cloudflare Access のサービストークン 1 つだけを通します。 |
| `workers/shared` | | Workers で共有するコードと、D1 のスキーマ (`migrations/`)。 |
| `ankitalk` | Muse VM | カード作成、AnkiWeb との同期、単語一覧のアップロード、毎日のジョブ (Python)。 |
| `muse` | | Muse への指示 (セットアップ、毎日のジョブ、「覚えて」)。 |
| `scripts` | 手元の PC | `npm run init`, `npm run deploy`, `npm run bundle`。 |
| `docs` | | 手順書。`docs/notes` は作るときに調べたことのメモです (英語)。 |

## 必要なもの

どれも無料プランで足ります。

| サービス | 用途 |
|---|---|
| [Claude](https://claude.ai) (Free) | 音声での会話。無料プランでもカスタムコネクタを 1 つ使えます。 |
| [Cloudflare](https://dash.cloudflare.com) (Workers Free, D1, Zero Trust Free) | 3 つの Worker とデータベース。 |
| [Google Cloud](https://console.cloud.google.com) | ログイン用の OAuth クライアント。 |
| Muse (Meta の AI エージェント) | カードを作る VM と、毎日のジョブ。 |
| [AnkiWeb](https://ankiweb.net) と AnkiDroid (Android) | フラッシュカード。iOS の AnkiMobile は有料です。 |

手元の PC には Node.js 20 以降、Python 3.12 以降、git が必要です。

## デプロイ

次の順番で進めてください。各ステップは、その前のステップが終わっている前提です。

1. **workers.dev のサブドメインを確認する。** Cloudflare のアカウントを作り、ダッシュボードで **Workers & Pages** を開いて、**Your subdomain** の名前を控えます。未設定ならここで決めます。この名前をそのままステップ 4 で渡します。違う名前を渡すと Worker の URL が間違い、ステップ 5 の確認で失敗します。

2. **コードを取得する。**

   ```sh
   git clone https://github.com/<your-user>/anki-talk.git
   cd anki-talk
   npm install
   ```

3. **Cloudflare にログインする。**

   ```sh
   npx wrangler login
   ```

4. **データベースと設定ファイルを作る。** D1 データベース `anki-talk` を作り (すでにあればそれを使い)、`deploy.config.json` を書き出します。

   ```sh
   npm run init -- --subdomain <your workers.dev subdomain>
   ```

5. **Worker をデプロイする。** 3 つの Worker をデプロイし、匿名のリクエストを拒否することを確認します。

   ```sh
   npm run deploy
   ```

   この時点ではまだ誰も使えません。ログインはシークレットを設定するまで (ステップ 6)、batch API は Cloudflare Access を設定するまで (ステップ 7)、503 を返します。シークレットは Worker ができてからでないと設定できないので、これらのステップはデプロイの後になります。

6. **Google ログインと Claude のコネクタを設定する。** [手順書 1](docs/setup-cloudflare-and-google.ja.md) に従います。手順書の 1 章と 3 章は上のステップ 1〜5 と同じなので、2 章・4 章・5 章だけ行います。

7. **batch API を Cloudflare Access で守る。** [手順書 2](docs/setup-cloudflare-access.ja.md) に従います。

8. **Muse VM を準備する。** [手順書 3](muse/setup-vm.ja.md) に従います。

9. **会話の指示を Claude のプロジェクトに入れる。** [docs/claude-instructions.ja.md](docs/claude-instructions.ja.md) の指示をプロジェクトの指示に貼ります。

`deploy.config.json` と、そこから生成される `workers/*/wrangler.deploy.jsonc` には自分の値が入るので、git の管理から外してあります。`workers/*/wrangler.jsonc` のプレースホルダーはそのままにしてください。

## 開発

```sh
npm test               # scripts と 3 つの Worker のテスト
npm run type-check

cd ankitalk
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
.venv/bin/python -m pytest -q
```

- Worker を 1 つだけデプロイするには: `npm run deploy -- --only mcp-server`。
- ローカルの開発サーバー (`npx wrangler dev`) は `127.0.0.1` でだけ待ち受けます。
- VM のプログラムを更新するときは、`npm run bundle` で ZIP を作り直し、[プログラムを更新するとき](muse/setup-vm.ja.md#プログラムを更新するとき) のとおり Muse に渡します。

## セキュリティ

- 公開されているのは 3 つの Worker だけです。mcp-server は OAuth トークンがなければ何も返さず、batch-api は Access のサービストークンがなければ何も返しません。`npm run deploy` はデプロイ後に、匿名のリクエストが拒否されることを確認します。
- 認可コードは `claude.ai`、`claude.com` とループバックアドレスにだけ送ります。トークンを確認するたびに、許可した Google アカウントのものかを確かめます。
- シークレットはリポジトリにもチャットにも置きません。Worker のシークレットは `wrangler secret put` で設定し、VM のシークレットはパーミッション 0600 のファイルに置きます。
- 自動で行うのは AnkiWeb の通常の同期だけです。フル同期が必要なときは、何も変えずにジョブを止めます。コレクション全体をアップロードすることはありません。
- 変更の前には毎回コレクションをバックアップします (`.colpkg`)。
- 既存のノートタイプとデッキは変更しません。新しいカードは専用のノートタイプ `EN_TALK_V1` と専用のデッキ (`anki-talk`) を使います。

## 運用

### フル同期が必要でジョブが止まったとき

VM は AnkiWeb にカードを足すだけなので、残すのは AnkiWeb (AnkiDroid) 側です。

1. AnkiDroid で同期します。フル同期を求められたら、AnkiDroid のデータを残す方 (アップロード) を選びます。
2. Muse に頼んで、VM の `data/collection.anki2`、`collection.media`、`collection.media.db2` を `data/old-<日付>/` に移し、`ankitalk sync --config ankitalk.json --allow-initial-download` でコレクションをダウンロードし直してもらいます。
3. 同期されていなかったカードは消えますが、その予約は完了になっていないので、次の毎日のジョブで作り直されます。

### シークレットの入れ替え

| シークレット | 方法 |
|---|---|
| AnkiWeb の同期キー | `ankitalk login --force --key-file ...` で作り直し、Muse に VM の `secrets/ankiweb.json` を置き換えてもらいます。 |
| Access のサービストークン (有効期限 1 年) | 新しいトークンを作ってポリシーに追加します。`ankitalk save-access-token` で作ったファイルを VM に置き、`ALLOWED_SERVICE_TOKEN_CLIENT_ID` を更新してから、古いトークンを削除します。 |
| Google のクライアントシークレット | 新しいシークレットを追加し、`wrangler secret put GOOGLE_CLIENT_SECRET` で更新してから、古いものを無効にします。 |
| 許可する Google アカウント | `wrangler secret put ALLOWED_EMAIL`。変更前に発行したトークンはすぐに使えなくなります。 |

### すべて削除する

1. claude.ai の Connectors で `anki-talk` コネクタを削除します。
2. Muse に頼んで、毎日のジョブ、「anki-talk の予約」の記憶、VM の `~/workspace/anki-talk` を削除してもらいます。
3. 各 Worker のフォルダで `npx wrangler delete` を実行します。D1 データベース `anki-talk`、KV 名前空間 `anki-talk-auth-server-oauth-kv`、Access のアプリケーションとサービストークンも削除します。
4. Google Cloud で OAuth クライアントを削除します。

## クレジットとライセンス

- anki-talk のコードは [MIT License](LICENSE) です。
- カードのデザイン (`ankitalk/src/ankitalk/templates/`) は、sysys さんの「[MuseのクラウドVMでAnkiを自動化し、毎朝自分専用の英語フラッシュカードを作る](https://zenn.dev/sysys/articles/2f80749515cf21)」のテンプレートをもとにしています。
- ankitalk は Python の [anki](https://pypi.org/project/anki/) ライブラリ (AGPL-3.0) を使っています。Worker は [@cloudflare/workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider)、[agents](https://www.npmjs.com/package/agents)、[@modelcontextprotocol/server](https://www.npmjs.com/package/@modelcontextprotocol/server)、[jose](https://github.com/panva/jose) を使っています。それぞれのライセンスに従います。

詳しい解説は [ブログ](https://takloose.com/posts/anki-talk) にあります。
