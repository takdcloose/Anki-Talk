# 手順書 2: batch API を Cloudflare Access で保護する

[English](setup-cloudflare-access.md) | 日本語

`anki-talk-batch-api` は、Muse の VM のスクリプトだけが呼ぶ API です。
Cloudflare Access を前に置き、決まった1つのサービストークンを持つ要求だけを通します。Worker 自身も、Access が付ける JWT を検証してから処理します。

`npm run deploy` の直後の batch API は、Access の設定が終わるまですべての要求に `503` を返します。

画面の名称は変わることがあります。

## 1. Zero Trust を有効にする

1. Cloudflare ダッシュボードで **Zero Trust** を開きます。初回はセットアップが始まります。
2. **チーム名** を決めます。チームのドメインは `https://<team-name>.cloudflareaccess.com` になります。
3. プランは **Free** を選びます。支払い方法の登録を求められた場合は、画面の案内に従います (Free プランの範囲では請求されません)。

チーム名は後から **Zero Trust → Settings** で確認できます。

## 2. サービストークンを作る

1. **Zero Trust → Access controls → Service credentials → Service tokens** で **Create Service Token** を選びます。
2. 名前: `anki-talk-muse`
3. 有効期間: **1 year** を勧めます。期限が切れると毎日のジョブが止まるので、更新日を控えておきます。
4. 表示される **Client ID** と **Client Secret** を控えます。**Client Secret はこの画面でしか表示されません。** パスワード管理アプリなど安全な場所に保存し、チャットには貼らないでください。Muse の VM に置くのは [手順書 3](../muse/setup-vm.ja.md) です。

## 3. Worker を Access で保護する

1. **Workers & Pages → anki-talk-batch-api → Access** タブを開きます。
2. **Protect this Worker behind Access** を選び、**All traffic** を選びます。
3. 認証ポリシーは、いったん **Cloudflare account** を選んで **Apply Access** を押します (手順 4 で置き換えます)。

## 4. サービストークンだけを通すポリシーにする

1. **Zero Trust → Access controls → Applications** で、手順 3 で作られたアプリケーションを **Edit** します。
2. **Policies** で新しいポリシーを追加します。
   - Action: **Service Auth**
   - Include: **Service Token** → `anki-talk-muse`
3. 手順 3 で選んだ **Cloudflare account** のポリシーを削除します。残るポリシーは `Service Auth` の1つだけにします。
4. アプリケーションの **Application Audience (AUD) Tag** を控えます。

AUD タグが画面で見つからないときは、トークンなしの要求に対する応答のヘッダーで確かめられます。AUD タグは秘密情報ではありません。

```sh
curl -s -o /dev/null -D - -A 'Mozilla/5.0' \
  https://anki-talk-batch-api.<subdomain>.workers.dev/v1/health | grep -i cf-access-aud
```

## 5. Worker に設定値を登録する

ターミナルで次を実行し、値の入力を求められたら直接入力します。

```sh
cd anki-talk/workers/batch-api
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
npx wrangler secret put ALLOWED_SERVICE_TOKEN_CLIENT_ID
```

| 名前 | 値 |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` |
| `ACCESS_AUD` | 手順 4 の AUD タグ |
| `ALLOWED_SERVICE_TOKEN_CLIENT_ID` | 手順 2 の Client ID (末尾が `.access`)。Client Secret ではありません。 |

## 6. 動作を確かめる

次をターミナルに貼って実行します (zsh 用)。Client ID と Client Secret の入力を求められます。Secret は画面に表示されません。

```sh
B=https://anki-talk-batch-api.<subdomain>.workers.dev
read -r "CF_ID?Client ID: "; read -rs "CF_SECRET?Client Secret: "; echo
echo "--- トークンあり (200 と {\"ok\":true} が正しい):"
curl -s -A 'anki-talk-check/1.0' -w ' [%{http_code}]\n' \
  -H "CF-Access-Client-Id: $CF_ID" -H "CF-Access-Client-Secret: $CF_SECRET" "$B/v1/health"
echo "--- トークンなし (Access に止められて 403 が正しい):"
curl -s -o /dev/null -A 'anki-talk-check/1.0' -w '[%{http_code}]\n' "$B/v1/health"
unset CF_ID CF_SECRET
```

## うまくいかないとき

| 症状 | 原因と対処 |
|---|---|
| トークンありで `{"error":"not_configured"}` (503) | 手順 5 の設定値が未登録か、`ACCESS_TEAM_DOMAIN` の形式が違います (`https://` で始まり `.cloudflareaccess.com` で終わる)。`cd workers/batch-api && npx wrangler tail` を実行すると、ログの `access_denied` の `reason` に、どの設定値の問題かが出ます (値は出ません)。 |
| トークンありで `{"error":"access_denied"}` (403) | `ACCESS_AUD` か `ALLOWED_SERVICE_TOKEN_CLIENT_ID` が違います。上と同じく `wrangler tail` で `reason` を確認します。 |
| トークンありでログイン画面の HTML が返る | 手順 4 のポリシーの Action が **Service Auth** になっていません。 |
| トークンなしで `{"error":"not_configured"}` が返る | Access がまだ前に入っていません (手順 3)。 |
