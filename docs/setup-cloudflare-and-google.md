# Setup 1: Cloudflare, Google sign-in and the Claude connector

English | [日本語](setup-cloudflare-and-google.ja.md)

This guide makes the MCP server that Claude connects to public, and lets only your own Google account sign in to it.
Everything uses personal accounts and free plans. Never write secrets (the client secret, your email address) in a chat or a file. Type them straight into the terminal.

Screen names may change over time.

## Overview

1. Sign in to Cloudflare and run `npm run init`.
2. Create a Google OAuth client.
3. Deploy the three Workers with `npm run deploy`.
4. Set three secrets on the auth server.
5. Add the connector to Claude and call `ping` in voice mode.

In this guide, `anki-talk/` is the folder where you cloned the repository.

If you have already followed the "Deploy" steps in the README, steps 1 and 3 are done. Continue with steps 2 and 4. Running `npm run init` again stops because `deploy.config.json` already exists (add `--force` to replace it).

## 1. Cloudflare and npm run init

1. Create a personal account at <https://dash.cloudflare.com/sign-up>. The free plan is enough.
2. In the Cloudflare dashboard, open **Workers & Pages** and find **Your subdomain** on the right. If it is not set, choose one here. In this guide, this name is written as `<subdomain>`.
3. Run the following in a terminal. `wrangler login` opens a browser: sign in to Cloudflare and allow access.

   ```sh
   cd anki-talk
   npm install
   npx wrangler login
   npm run init -- --subdomain <subdomain>
   ```

   `npm run init` creates the D1 database `anki-talk` (or uses it if it already exists) and writes `deploy.config.json`. Git ignores this file.

The three public URLs are:

| Worker | URL |
|---|---|
| Auth server | `https://anki-talk-auth-server.<subdomain>.workers.dev` |
| MCP server | `https://anki-talk-mcp-server.<subdomain>.workers.dev/mcp` |
| Batch API | `https://anki-talk-batch-api.<subdomain>.workers.dev` |

## 2. Google OAuth client

Open <https://console.cloud.google.com/> with your personal Google account.

1. Create a new project (for example, `anki-talk`).
2. Open **Google Auth Platform** (formerly "OAuth consent screen") and set up the app:
   - App name: `anki-talk`
   - Audience: **External**. Personal accounts can only choose External.
   - Leave the publishing status as **Testing**.
   - Under **Test users**, add the Google account you will sign in with. While the app is in testing, only accounts listed here can sign in.
3. Go to **Clients** → **Create client** and create an OAuth client:

   | Field | Value |
   |---|---|
   | Application type | **Web application** |
   | Name | `anki-talk` (any name) |
   | Authorized JavaScript origins | Leave empty |
   | Authorized redirect URIs | `https://anki-talk-auth-server.<subdomain>.workers.dev/callback` |

4. Note the **Client ID** and **Client secret** that are shown. Do not paste them into a chat.

The only scopes requested are `openid` and `email`, so Google's app review is not needed. anki-talk does not access any of your Google data (Gmail, Drive and so on).

## 3. Deploy

```sh
npm run deploy
```

It runs these steps in order and stops if any of them fails:

1. Writes `wrangler.deploy.jsonc` in each Worker's folder (`wrangler.jsonc` with its placeholders replaced by the values in `deploy.config.json`; git ignores it).
2. Creates the D1 tables (migrations).
3. Deploys auth-server, mcp-server and batch-api, in that order.
4. Checks that requests without credentials are refused.

It is done when three `OK` lines are printed. At this point the secrets are not set, so nobody can sign in (the sign-in page answers 503). The batch API answers 503 to every request until Access is set up.

## 4. Set the secrets

Set three secrets on the auth server. Each command asks for the value: type it straight into the terminal.

```sh
cd anki-talk/workers/auth-server
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ALLOWED_EMAIL
```

| Name | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | The client ID from step 2 |
| `GOOGLE_CLIENT_SECRET` | The client secret from step 2 |
| `ALLOWED_EMAIL` | The email address of the one Google account allowed to use anki-talk |

The secrets take effect right away. You do not need to deploy again.

## 5. Add the connector to Claude

Even the free Claude plan can add one custom connector ([Claude documentation](https://claude.com/docs/connectors/custom/add-unlisted)).

1. Open <https://claude.ai/customize/connectors> in a browser.
2. Choose **Add** → **Add custom connector**.
3. Enter `https://anki-talk-mcp-server.<subdomain>.workers.dev/mcp` as the URL, and `anki-talk` as the name.
4. Leave the sign-in method as detected (OAuth) and press **Add**.
5. Press **Connect**. The anki-talk consent page opens. Check that the app name is Claude and that access is sent to `claude.ai`, then press **Allow**.
6. On the Google sign-in page, choose the account you set as `ALLOWED_EMAIL`.
7. In the Claude app on Android, start a new conversation and turn on the `anki-talk` connector from **+**. In voice mode, say "call ping". If Claude answers "pong", you are done.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `npm run deploy` stops with "No deploy.config.json" | Run `npm run init` from step 1. |
| "Setup is not complete" appears instead of the consent page | The secrets from step 4 are not set. |
| Google shows `redirect_uri_mismatch` | The redirect URI from step 2 is wrong. It must end with `/callback`, and the subdomain must match. |
| Google shows "Access blocked" | Add your account to the test users in step 2. |
| "This Google account cannot use anki-talk" appears | You signed in with an account other than `ALLOWED_EMAIL`. Connect the connector again. |
| "Google sign-in failed" appears | The client ID or secret may be wrong. Run `cd workers/auth-server && npx wrangler tail` and check the `reason` of `google_sign_in_failed`. |
| Claude shows "This app's redirect target is not allowed" | Claude's callback may have moved to a host other than `claude.ai` / `claude.com`. Check `ALLOWED_REDIRECT_HOSTS` in `workers/auth-server/wrangler.jsonc`. |
