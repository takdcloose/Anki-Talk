# Setup 3: Put anki-talk on the Muse VM and check it works

English | [日本語](setup-vm.ja.md)

In this guide you prepare some files on your computer (Mac or Linux), put them on the Muse VM, and check that one test card reaches AnkiDroid.
Finish [Setup 1](../docs/setup-cloudflare-and-google.md) and [Setup 2](../docs/setup-cloudflare-access.md) first.

The work has three parts: preparing on your computer, asking Muse, and checking that it works. Below, `anki-talk/` means the folder where you cloned the repository.

## 1. Prepare on your computer

### 1-1. Sync AnkiDroid

The first thing the VM does is download your whole collection from AnkiWeb. Before that, sync AnkiDroid so that AnkiWeb is up to date.

### 1-2. Build the ZIP

```sh
cd anki-talk
npm run bundle
```

This creates `dist/anki-talk-muse.zip`. It holds only the program and the instructions for Muse. It holds no secrets. The `ankitalk/config.example.json` inside it gets your own batch API URL from `deploy.config.json`.

### 1-3. Create the two secret files

Install ankitalk on your computer and run the commands below in a terminal. When they ask for input, type it directly into the terminal. You need Python 3.12 or later (this example uses [uv](https://docs.astral.sh/uv/)).

```sh
cd anki-talk/ankitalk
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e .
mkdir -p -m 700 ~/anki-talk-secrets
.venv/bin/ankitalk login --key-file ~/anki-talk-secrets/ankiweb.json
.venv/bin/ankitalk save-access-token --file ~/anki-talk-secrets/access-token.json
```

- `login`: Enter your AnkiWeb email address and password. The password is not saved. Only the sync key is written to the file.
- `save-access-token`: Enter the Client ID and Client Secret of the Cloudflare service token `anki-talk-muse`.

Both files are created so that only you can read them (mode 0600).

## 2. Ask Muse

1. Attach these three files to a Muse chat:
   - `dist/anki-talk-muse.zip`
   - `~/anki-talk-secrets/ankiweb.json`
   - `~/anki-talk-secrets/access-token.json`
2. Send the request below.

Attach the secret files as files. Do not paste their contents into the chat.

### Request (send everything below to Muse)

```text
Please set up anki-talk on your VM. Use the three attached files.

Rules
- ankiweb.json and access-token.json are secrets. Do not show, summarize or quote their contents. Do not open them with cat or similar commands. Only move them and change their permissions.
- Do not touch the Anki collection or AnkiWeb with any command that is not in these steps.
- For each step, report only the status in the command's output (JSON), and the error if there is one.

Steps
1. Extract the ZIP.
   cd ~/workspace && python3 -m zipfile -e <path of the attached anki-talk-muse.zip> .
   Check that ~/workspace/anki-talk/ankitalk and ~/workspace/anki-talk/muse exist.
2. Create a virtual environment, install, and run the tests.
   cd ~/workspace/anki-talk
   python3 -m venv .venv
   .venv/bin/pip install -e './ankitalk[test]'
   .venv/bin/python -m pytest -q ankitalk/tests
   Report whether all tests passed.
3. Put the secrets in place.
   mkdir -p ~/workspace/anki-talk/secrets && chmod 700 ~/workspace/anki-talk/secrets
   Move (do not copy) the attached ankiweb.json and access-token.json into ~/workspace/anki-talk/secrets/, and chmod 600 them.
   Check that no copy is left where the attachments were.
4. Create the config file.
   cp ~/workspace/anki-talk/ankitalk/config.example.json ~/workspace/anki-talk/ankitalk.json
   Do not change its contents.
5. Check that the batch API can be reached.
   ~/workspace/anki-talk/.venv/bin/ankitalk pending --config ~/workspace/anki-talk/ankitalk.json
6. Download the collection from AnkiWeb (first time only).
   ~/workspace/anki-talk/.venv/bin/ankitalk sync --config ~/workspace/anki-talk/ankitalk.json --allow-initial-download
   Report the status in the output (it should be downloaded) and notes (the number of notes).
   If the status is stopped, report the message as it is and stop.
7. List the decks and note types.
   ~/workspace/anki-talk/.venv/bin/ankitalk inspect --config ~/workspace/anki-talk/ankitalk.json
   Show decks (name and card count), notetypes (name, note count, expression_from, examples) and vocabulary from the output as tables.
```

## 3. Choose the settings

1. Look at the lists from step 7 and decide the settings in the table below.
2. Ask Muse to change them, for example: "Set conversation_decks in ankitalk.json to [...]".
3. Ask Muse to run `inspect` again, and check the `vocabulary` count.

| Setting | Meaning | Default |
|---|---|---|
| `conversation_decks` | The decks Claude reads words from for conversations. Subdecks are included. | `null` (all decks) |
| `expression_fields` | For each note type, the field that holds the expression. Set it only for note types whose `examples` are not expressions. | `{}` (the first field) |
| `new_card_deck` | Where new cards go. A new deck, separate from your existing decks. | `"anki-talk"` |

- Words in decks you did not choose are still in the vocabulary and are used to find duplicate reservations. They are just not used in conversations.
- The `new_card_deck` deck is created automatically with the first card. If you limit the conversation decks, add this deck to `conversation_decks` too, so that the expressions on new cards also come up in conversations.

## 4. Check everything with one test card

1. In a Claude voice conversation or a Muse chat, reserve one expression (for example: "覚えて: call it a day").
2. Ask Muse: "Run the Job instructions in ~/workspace/anki-talk/muse/daily_job.md once now. Do not add them to the schedule."
3. Check that the report lists the expression you reserved as an added expression.
4. Sync AnkiDroid, and check that the `anki-talk` deck has a card with:
   - an illustration, an example sentence, and two play buttons (the expression and the sentence)
   - on the back: the Japanese explanation, the pronunciation, synonyms, and a collapsible details section
5. Check that the card counts and review schedules of your existing decks have not changed.
6. Start a new Claude voice conversation, and check that words from Anki come up in it.

If the illustration does not show, ask Muse to remake the card with a PNG as `image` in `card-<id>.json`. Some devices cannot show WebP.

## 5. Schedule the daily job and set up "remember that"

1. Ask Muse: "Add the Job instructions in ~/workspace/anki-talk/muse/daily_job.md as a job that runs every day at 5:00 (Asia/Tokyo)." You can change the time.
2. Ask Muse: "Save the Instructions in ~/workspace/anki-talk/muse/remember.md to your long-term memory." Try it in a new chat by saying "覚えて: call it a day".
3. Add the [conversation instructions](../docs/claude-instructions.md) to a Claude project.

## 6. Delete the secrets from your computer

Once the secrets are on the VM, you no longer need the files on your computer.

```sh
rm ~/anki-talk-secrets/ankiweb.json ~/anki-talk-secrets/access-token.json
rmdir ~/anki-talk-secrets
```

If you need them again, create them again with step 1-3.

## Updating the program

1. Rebuild the ZIP with `npm run bundle`.
2. Attach the ZIP to a Muse chat and send the request below.

`ankitalk.json`, `secrets` and `data` are not in the ZIP, so they are not overwritten.

```text
Please update the anki-talk program with the attached ZIP. Do not open the files in secrets.
1. cd ~/workspace && python3 -m zipfile -e <path of the attached ZIP> .
2. cd ~/workspace/anki-talk && .venv/bin/pip install -e './ankitalk[test]' && .venv/bin/python -m pytest -q ankitalk/tests
3. Show me the last line of the test results.
```
