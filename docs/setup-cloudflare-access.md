# Setup 2: Protect the batch API with Cloudflare Access

English | [日本語](setup-cloudflare-access.ja.md)

`anki-talk-batch-api` is an API that only the scripts on the Muse VM call.
Cloudflare Access sits in front of it and lets through only requests that carry one specific service token. The Worker also checks the JWT that Access adds before it does anything.

Right after `npm run deploy`, the batch API answers `503` to every request until Access is set up.

Screen names may change over time.

## 1. Turn on Zero Trust

1. Open **Zero Trust** in the Cloudflare dashboard. The first time, a setup starts.
2. Choose a **team name**. Your team domain becomes `https://<team-name>.cloudflareaccess.com`.
3. Choose the **Free** plan. If you are asked for a payment method, follow the instructions on screen (you are not charged within the Free plan).

You can check the team name later in **Zero Trust → Settings**.

## 2. Create a service token

1. In **Zero Trust → Access controls → Service credentials → Service tokens**, choose **Create Service Token**.
2. Name: `anki-talk-muse`
3. Duration: **1 year** is recommended. When the token expires, the daily job stops, so note the renewal date.
4. Note the **Client ID** and **Client Secret** that are shown. **The Client Secret is shown only on this screen.** Save it somewhere safe, such as a password manager, and do not paste it into a chat. You put it on the Muse VM in [Setup 3](../muse/setup-vm.md).

## 3. Protect the Worker with Access

1. Open **Workers & Pages → anki-talk-batch-api → Access**.
2. Choose **Protect this Worker behind Access**, then **All traffic**.
3. For the policy, choose **Cloudflare account** for now and press **Apply Access** (you replace it in step 4).

## 4. Allow only the service token

1. In **Zero Trust → Access controls → Applications**, **Edit** the application created in step 3.
2. Under **Policies**, add a new policy:
   - Action: **Service Auth**
   - Include: **Service Token** → `anki-talk-muse`
3. Delete the **Cloudflare account** policy you chose in step 3. Only the `Service Auth` policy should remain.
4. Note the application's **Application Audience (AUD) Tag**.

If you cannot find the AUD tag on screen, you can read it from the response headers of a request without a token. The AUD tag is not a secret.

```sh
curl -s -o /dev/null -D - -A 'Mozilla/5.0' \
  https://anki-talk-batch-api.<subdomain>.workers.dev/v1/health | grep -i cf-access-aud
```

## 5. Set the values on the Worker

Run the following in a terminal. When asked for a value, type it in directly.

```sh
cd anki-talk/workers/batch-api
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
npx wrangler secret put ALLOWED_SERVICE_TOKEN_CLIENT_ID
```

| Name | Value |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` |
| `ACCESS_AUD` | The AUD tag from step 4 |
| `ALLOWED_SERVICE_TOKEN_CLIENT_ID` | The Client ID from step 2 (it ends with `.access`). Not the Client Secret. |

## 6. Check that it works

Paste the following into a terminal and run it (for zsh). It asks for the Client ID and the Client Secret. The secret is not shown on screen.

```sh
B=https://anki-talk-batch-api.<subdomain>.workers.dev
read -r "CF_ID?Client ID: "; read -rs "CF_SECRET?Client Secret: "; echo
echo "--- With the token (expected: 200 and {\"ok\":true}):"
curl -s -A 'anki-talk-check/1.0' -w ' [%{http_code}]\n' \
  -H "CF-Access-Client-Id: $CF_ID" -H "CF-Access-Client-Secret: $CF_SECRET" "$B/v1/health"
echo "--- Without the token (expected: 403, blocked by Access):"
curl -s -o /dev/null -A 'anki-talk-check/1.0' -w '[%{http_code}]\n' "$B/v1/health"
unset CF_ID CF_SECRET
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `{"error":"not_configured"}` (503) with the token | The values from step 5 are not set, or `ACCESS_TEAM_DOMAIN` has the wrong format (it must start with `https://` and end with `.cloudflareaccess.com`). Run `cd workers/batch-api && npx wrangler tail`: the `reason` of `access_denied` in the log tells you which value is the problem (the values themselves are not logged). |
| `{"error":"access_denied"}` (403) with the token | `ACCESS_AUD` or `ALLOWED_SERVICE_TOKEN_CLIENT_ID` is wrong. Check the `reason` with `wrangler tail`, as above. |
| A sign-in page (HTML) comes back with the token | The policy's Action in step 4 is not **Service Auth**. |
| `{"error":"not_configured"}` comes back without the token | Access is not in front of the Worker yet (step 3). |
