# anki-talk

English | [日本語](README.ja.md)

Practice English conversation in Claude's voice mode, connected to your Anki deck. Everything runs on free plans.

- **Talk:** At the start of a conversation, Claude loads expressions from your Anki collection and uses them as you talk. When something you say could be said with one of your expressions, Claude tells you ("You could also say that with ...").
- **Save:** Say "remember that" during the conversation, and the expression is reserved. You can also reserve from a Muse chat on your phone.

<p align="center">
  <img src="docs/images/claude.png" alt="A Claude voice conversation that uses an expression from Anki" width="260">
</p>

- **Review:** By the next morning, AnkiDroid has a card with an illustration, an example sentence, two audio clips (the expression and the sentence) and synonyms.

<p align="center">
  <img src="docs/images/card-front.png" alt="The front of an anki-talk card: the expression, the illustration, the example sentence and the audio" width="260">
  <img src="docs/images/card-back.png" alt="The back of an anki-talk card: the pronunciation, the meaning in Japanese, the example sentence and the synonyms" width="260">
</p>

- **Talk again:** New cards join your vocabulary and show up in the next conversation.

```mermaid
flowchart LR
    A[Talk with Claude] -->|remember that| B[Reservation]
    B -->|daily job| C[Anki card]
    C -->|review in AnkiDroid| D[Vocabulary]
    D -->|loaded at the start of a conversation| A
```

## Architecture

```mermaid
flowchart LR
    A[Claude<br>voice mode] -->|OAuth + MCP| B[mcp-server]
    B -->|token check| C[auth-server<br>Google sign-in]
    B --> D[(D1<br>vocabulary and reservations)]
    E[batch-api<br>Cloudflare Access] --> D
    F[Muse VM<br>ankitalk] -->|service token| E
    F -->|add cards and sync| G[AnkiWeb]
    G <--> H[AnkiDroid]
```

| Folder | Runs on | What it does |
|---|---|---|
| `workers/auth-server` | Cloudflare Workers | OAuth authorization server. Issues tokens only to one allowed Google account. |
| `workers/mcp-server` | Cloudflare Workers | The Claude connector. Tools: `get_vocabulary`, `remember_expression`, `list_pending`, `ping`. |
| `workers/batch-api` | Cloudflare Workers | API for the Muse VM only. Admits one Cloudflare Access service token. |
| `workers/shared` | | Code shared by the Workers, and the D1 schema (`migrations/`). |
| `ankitalk` | Muse VM | Creates cards, syncs with AnkiWeb, uploads the vocabulary, runs the daily job (Python). |
| `muse` | | Instructions for Muse (setup, daily job, "remember that"). |
| `scripts` | Your computer | `npm run init`, `npm run deploy`, `npm run bundle`. |
| `docs` | | Setup guides. `docs/notes` holds notes from building the project. |

## Requirements

All of these have a free plan that is enough.

| Service | Used for |
|---|---|
| [Claude](https://claude.ai) (Free) | Voice conversation. The free plan allows one custom connector. |
| [Cloudflare](https://dash.cloudflare.com) (Workers Free, D1, Zero Trust Free) | The three Workers and the database. |
| [Google Cloud](https://console.cloud.google.com) | An OAuth client for sign-in. |
| Muse (Meta's AI agent) | The VM that makes cards, and the daily job. |
| [AnkiWeb](https://ankiweb.net) and AnkiDroid (Android) | Your flashcards. AnkiMobile for iOS is paid. |

On your computer you need Node.js 20 or later, Python 3.12 or later, and git.

## Deploy

Do these steps in order. Each step needs the one before it.

1. **Find your workers.dev subdomain.** Create a Cloudflare account, open **Workers & Pages** in the dashboard, and note the name under **Your subdomain**. If it is not set, choose one. You pass exactly this name in step 4. A different name makes the Worker URLs wrong, and the check in step 5 fails.

2. **Get the code.**

   ```sh
   git clone https://github.com/<your-user>/anki-talk.git
   cd anki-talk
   npm install
   ```

3. **Sign in to Cloudflare.**

   ```sh
   npx wrangler login
   ```

4. **Create the database and the config file.** This creates the D1 database `anki-talk` (or reuses it) and writes `deploy.config.json`.

   ```sh
   npm run init -- --subdomain <your workers.dev subdomain>
   ```

5. **Deploy the Workers.** This deploys the three Workers and checks that they refuse anonymous requests.

   ```sh
   npm run deploy
   ```

   Nobody can use anki-talk yet: sign-in answers 503 until its secrets are set (step 6), and the batch API answers 503 until Cloudflare Access is set up (step 7). The secrets can only be set once the Workers exist, which is why these steps come after the deploy.

6. **Set up Google sign-in and the Claude connector.** Follow [Setup 1](docs/setup-cloudflare-and-google.md). Sections 1 and 3 of that guide are steps 1–5 above, so do only sections 2, 4 and 5.

7. **Protect the batch API with Cloudflare Access.** Follow [Setup 2](docs/setup-cloudflare-access.md).

8. **Set up the Muse VM.** Follow [Setup 3](muse/setup-vm.md).

9. **Add the conversation instructions to a Claude project.** Copy [docs/claude-instructions.md](docs/claude-instructions.md) into the project's instructions.

`deploy.config.json` and the `workers/*/wrangler.deploy.jsonc` files generated from it hold your own values, so git ignores them. Leave the placeholders in `workers/*/wrangler.jsonc` as they are.

## Development

```sh
npm test               # tests for the scripts and the three Workers
npm run type-check

cd ankitalk
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
.venv/bin/python -m pytest -q
```

- To deploy one Worker only: `npm run deploy -- --only mcp-server`.
- The local development server (`npx wrangler dev`) listens on `127.0.0.1` only.
- To update the program on the VM, rebuild the ZIP with `npm run bundle` and hand it to Muse as described in [updating the program](muse/setup-vm.md#updating-the-program).

## Security

- Only the three Workers are public. mcp-server returns nothing without an OAuth token, and batch-api returns nothing without the Access service token. After deploying, `npm run deploy` checks that anonymous requests are refused.
- Authorization codes are sent only to `claude.ai`, `claude.com` and loopback addresses. Every token check confirms the token belongs to the allowed Google account.
- Secrets are never kept in the repository or in a chat. Worker secrets are set with `wrangler secret put`; secrets on the VM live in files with mode 0600.
- Only normal AnkiWeb syncs run automatically. When a full sync is needed, the job stops without changing anything. It never uploads a whole collection.
- The collection is backed up (`.colpkg`) before every change.
- Existing note types and decks are never changed. New cards use their own note type, `EN_TALK_V1`, in their own deck (`anki-talk`).

## Operations

### The daily job stopped because a full sync is needed

The VM only adds cards to AnkiWeb, so the side to keep is AnkiWeb (AnkiDroid).

1. Sync AnkiDroid. If it asks for a full sync, choose the option that keeps AnkiDroid's data (upload).
2. Ask Muse to move `data/collection.anki2`, `collection.media` and `collection.media.db2` on the VM into `data/old-<date>/`, then to download the collection again with `ankitalk sync --config ankitalk.json --allow-initial-download`.
3. Cards that had not been synced are lost, but their reservations were never marked done, so the next daily job makes them again.

### Rotating secrets

| Secret | How |
|---|---|
| AnkiWeb sync key | Recreate it with `ankitalk login --force --key-file ...` and ask Muse to replace `secrets/ankiweb.json` on the VM. |
| Access service token (valid for one year) | Create a new token and add it to the policy. Put the file made by `ankitalk save-access-token` on the VM, update `ALLOWED_SERVICE_TOKEN_CLIENT_ID`, then delete the old token. |
| Google client secret | Add a new secret, update it with `wrangler secret put GOOGLE_CLIENT_SECRET`, then disable the old one. |
| Allowed Google account | `wrangler secret put ALLOWED_EMAIL`. Tokens issued before the change stop working right away. |

### Removing everything

1. Remove the `anki-talk` connector in claude.ai's Connectors.
2. Ask Muse to delete the daily job, the "anki-talk reservation" memory, and `~/workspace/anki-talk` on the VM.
3. Run `npx wrangler delete` in each Worker's folder. Also delete the D1 database `anki-talk`, the KV namespace `anki-talk-auth-server-oauth-kv`, and the Access application and service token.
4. Delete the OAuth client in Google Cloud.

## Credits and license

- The code of anki-talk is under the [MIT License](LICENSE).
- The card design (`ankitalk/src/ankitalk/templates/`) is based on the template in "[MuseのクラウドVMでAnkiを自動化し、毎朝自分専用の英語フラッシュカードを作る](https://zenn.dev/sysys/articles/2f80749515cf21)" by sysys.
- ankitalk uses the Python [anki](https://pypi.org/project/anki/) library (AGPL-3.0). The Workers use [@cloudflare/workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider), [agents](https://www.npmjs.com/package/agents), [@modelcontextprotocol/server](https://www.npmjs.com/package/@modelcontextprotocol/server) and [jose](https://github.com/panva/jose). Each comes with its own license.

A detailed walkthrough (in Japanese) is on [my blog](https://takloose.com/posts/anki-talk).
