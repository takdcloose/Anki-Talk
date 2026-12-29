# 手順書 1: Cloudflare、Google ログイン、Claude のコネクタ

[English](setup-cloudflare-and-google.md) | 日本語

Claude がつなぐ MCP サーバーを公開し、自分の Google アカウントでログインした場合だけ使えるようにする手順です。
すべて個人のアカウントと無料プランで行います。秘密情報 (クライアントシークレット、メールアドレス) はチャットやファイルに書かず、端末で直接入力します。

画面の名称は変わることがあります。

## 全体の流れ

1. Cloudflare にログインし、`npm run init` を実行する
2. Google の OAuth クライアントを作る
3. `npm run deploy` で3つの Worker をデプロイする
4. 認可サーバーに秘密情報を3つ登録する
5. Claude にコネクタを追加し、音声モードで `ping` を呼ぶ

以降、リポジトリを置いたフォルダを `anki-talk/` と書きます。

[README](../README.ja.md) の「デプロイ」の手順を実行済みなら、手順 1 と手順 3 は終わっています。手順 2 と手順 4 から続けてください。もう一度 `npm run init` を実行すると、`deploy.config.json` がすでにあるため止まります (置き換える場合は `--force` を付けます)。

## 1. Cloudflare と npm run init

1. <https://dash.cloudflare.com/sign-up> で個人のアカウントを作ります。無料プランのままで構いません。
2. Cloudflare ダッシュボードの **Workers & Pages** を開き、右側の **Your subdomain** を確認します。未設定の場合はここで決めます。以降、この名前を `<subdomain>` と書きます。
3. ターミナルで次を実行します。`wrangler login` ではブラウザが開くので、Cloudflare にログインして許可します。

   ```sh
   cd anki-talk
   npm install
   npx wrangler login
   npm run init -- --subdomain <subdomain>
   ```

   `npm run init` は D1 データベース `anki-talk` を作り (すでにあればそれを使い)、`deploy.config.json` を書きます。このファイルは git に入りません。

公開 URL は次の3つになります。

| Worker | URL |
|---|---|
| 認可サーバー | `https://anki-talk-auth-server.<subdomain>.workers.dev` |
| MCP サーバー | `https://anki-talk-mcp-server.<subdomain>.workers.dev/mcp` |
| batch API | `https://anki-talk-batch-api.<subdomain>.workers.dev` |

## 2. Google の OAuth クライアント

個人の Google アカウントで <https://console.cloud.google.com/> を開いて作業します。

1. 新しいプロジェクトを作ります (名前は `anki-talk` など)。
2. **Google Auth Platform** (旧「OAuth 同意画面」) を開き、アプリを設定します。
   - アプリ名: `anki-talk`
   - 対象 (Audience): **External (外部)**。個人のアカウントでは External しか選べません。
   - 公開ステータスは **Testing (テスト)** のままにします。
   - **Test users (テストユーザー)** に、ログインに使う自分の Google アカウントを追加します。テスト中は、ここに登録したアカウントしかログインできません。
3. **Clients (クライアント)** → **Create client** で OAuth クライアントを作ります。

   | 項目 | 入力する値 |
   |---|---|
   | Application type | **Web application** |
   | Name | `anki-talk` (任意) |
   | Authorized JavaScript origins | 空欄のまま |
   | Authorized redirect URIs | `https://anki-talk-auth-server.<subdomain>.workers.dev/callback` |

4. 表示される **クライアント ID** と **クライアント シークレット** を控えます。チャットには貼らないでください。

要求するスコープは `openid` と `email` だけなので、Google の審査は要りません。anki-talk は Google のデータ (Gmail、ドライブなど) にはアクセスしません。

## 3. デプロイ

```sh
npm run deploy
```

次の順に実行し、1つでも失敗すると止まります。

1. 各 Worker のフォルダに `wrangler.deploy.jsonc` を作る (`wrangler.jsonc` の仮の値を `deploy.config.json` の値で置き換えたもの。git に入りません)
2. D1 の表を作る (マイグレーション)
3. auth-server、mcp-server、batch-api の順にデプロイする
4. 認証なしの要求が拒否されることを確かめる

最後に `OK` が3行出れば完了です。この時点では秘密情報が未登録なので、誰もログインできません (ログイン画面は 503 を返します)。batch API は、Access を設定するまですべての要求に 503 を返します。

## 4. 秘密情報の登録

認可サーバーに3つ登録します。それぞれ値の入力を求められるので、端末に直接入力します。

```sh
cd anki-talk/workers/auth-server
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ALLOWED_EMAIL
```

| 名前 | 値 |
|---|---|
| `GOOGLE_CLIENT_ID` | 手順 2 のクライアント ID |
| `GOOGLE_CLIENT_SECRET` | 手順 2 のクライアント シークレット |
| `ALLOWED_EMAIL` | 利用を許可する Google アカウントのメールアドレス (1件) |

登録するとすぐに反映されます。再デプロイは不要です。

## 5. Claude にコネクタを追加

Claude の無料プランでも、カスタムコネクタを1つ追加できます ([Claude のドキュメント](https://claude.com/docs/connectors/custom/add-unlisted))。

1. ブラウザで <https://claude.ai/customize/connectors> を開きます。
2. **Add** → **Add custom connector** を選びます。
3. URL に `https://anki-talk-mcp-server.<subdomain>.workers.dev/mcp` を入力します。名前は `anki-talk` にします。
4. ログイン方法は自動で検出された設定 (OAuth) のままにして **Add** を押します。
5. **Connect** を押します。anki-talk の許可画面 (英語) が開くので、アプリ名が Claude で、アクセス権の送り先が `claude.ai` であることを確かめて **Allow** を押します。
6. Google のログイン画面で、`ALLOWED_EMAIL` に登録したアカウントを選びます。
7. Android の Claude アプリで新しい会話を開き、**+** からコネクタ `anki-talk` をオンにします。音声モードで「ping を呼んで」と話し、「pong」と返ってくれば完了です。

## うまくいかないとき

認可サーバーの画面は英語で表示されます。

| 症状 | 原因と対処 |
|---|---|
| `npm run deploy` が「No deploy.config.json」で止まる | 手順 1 の `npm run init` を実行します。 |
| 許可画面の代わりに "Setup is not complete" と出る | 手順 4 の秘密情報が未登録です。 |
| Google の画面で `redirect_uri_mismatch` と出る | 手順 2 のリダイレクト URI が違います。末尾は `/callback` で、サブドメインも一致させます。 |
| Google の画面で「アクセスをブロック」と出る | 手順 2 のテストユーザーに自分のアカウントを追加します。 |
| "This Google account cannot use anki-talk" と出る | `ALLOWED_EMAIL` と違うアカウントでログインしています。コネクタの接続をやり直します。 |
| "Google sign-in failed" と出る | クライアント ID かシークレットが違う可能性があります。`cd workers/auth-server && npx wrangler tail` で `google_sign_in_failed` の `reason` を確認します。 |
| Claude に "This app's redirect target is not allowed" と出る | Claude のコールバック先が `claude.ai` / `claude.com` 以外に変わった可能性があります。`workers/auth-server/wrangler.jsonc` の `ALLOWED_REDIRECT_HOSTS` を確認します。 |
