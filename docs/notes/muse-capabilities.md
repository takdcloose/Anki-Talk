# What the Muse VM can do (results)

> A record from building the project. It keeps, as they were, the prompts and results from checking what the Muse VM can do. It is not a setup guide.

This is a summary of Muse's answer (2026-12-17) to the prompt in `muse-check.md`.
"Verified" means Muse actually ran it. "Described" means Muse only explained how it works and did not try it.

## Environment

| Item | Result | Status |
|---|---|---|
| OS | Ubuntu 24.04.5 LTS, x86_64 | Verified |
| Python | 3.12.3, pip 24.0, git 2.43.0 | Verified |
| Persistent storage | `~/workspace` (`/home/hatch/workspace`). Kept across conversations. About 149 GB free (not guaranteed) | Verified |
| Temporary storage | `/tmp` is a 512 MB tmpfs. Do not keep persistent data there | Verified |

## Outbound HTTPS

- curl, urllib and requests (2.31.0) all got 200 from `https://example.com/` with a custom User-Agent. Verified.
- A POST to the MCP server was not checked. Check it after deploying.

## Anki library

- `pip install anki` in a virtual environment installed **26.11**. Verified.
- `anki.version` does not exist. Get the version with `importlib.metadata.version("anki")` or `anki.buildinfo.version`.
- An empty collection could be created in a temporary directory and closed (no sync). Verified.

## Generated files

- **Images:** Right after generation they are WebP (1600x1600, about 324 KB). Converting to PNG also worked. Verified.
- **Audio:** `/opt/hatch/bin/tts speak --output <path>.mp3 --language en --text-stdin` made an MP3 (128 kbps, 24 kHz, mono). It is a command that scripts can call directly. There are 1,249 voices, which can be filtered by accent (American, British and others) and tone. Verified.

## Scheduled runs

- Muse's schedule feature can register an agent job with a daily repeat, a time and a time zone. The time can be off by a few minutes. Described.
- The OS crontab and background processes are not used, because they cannot be restored after the VM is replaced.
- In a job, the agent can pass the text, images and audio it generates to a script as files. Described.
- Recent conversation history can be searched, but the full verbatim text is not guaranteed. To avoid missing reservations, the conversation history is not relied on.

## Handing over files

- A ZIP attached to the chat is placed in `~/workspace/user`, and Muse can extract it. Described.
- `git clone` also works for public repositories. Private repositories need a separate way to authenticate.
- To replace files, attach a new ZIP again, or upload from System Files in the Android app.

## Secrets

- Values stored in Muse's Secure Vault (the custom connector mechanism) are inserted into the header, query or path **only on requests to the registered HTTPS host**. Scripts cannot read the value itself. Described.
- Methods that need a password login, session cookies or a computed signature may not work with this mechanism.
- Putting a secret in a normal file and reading it from a script is technically possible, but Muse does not recommend it.

## Running scripts from the chat

- An instruction in the chat can run a script on the VM right away. Verified.
- The instruction "when told 覚えて (remember), run this script" can be saved as long-term memory or a custom skill. It has not been checked in a new conversation.

## Decisions for the design

| Item | Decision |
|---|---|
| batch-api authentication | A Cloudflare Access service token. The Client ID and Secret are kept in a protected file on the VM, the same as the sync key. |
| Reservations from Muse | When told "覚えて" (remember) in the chat, Muse runs the reservation script right away. Picking expressions up from the conversation history is not used. |
| Audio | The reservation processing script calls `/opt/hatch/bin/tts` directly. The voice is fixed to one American voice. |
| Images | Added as WebP. Check with the first test card whether AnkiDroid can show it, and convert to PNG if not. |
| Python | Develop and test with Python 3.12 and anki 26.11, the same as the VM. |
| Scheduled runs | Use Muse's schedule feature. |
| Placing files | Attach a ZIP to the chat. |
| AnkiWeb sync key | Kept in a file on the VM that only the owner can read. Secure Vault could not handle it (see below). |

## Open issue: the AnkiWeb sync key

When the `anki` library syncs, the sync key is held inside the Python process, and the library itself talks to AnkiWeb. This is unlikely to fit Secure Vault, where scripts cannot read the value. The key needs to be kept somewhere else.

### Hands-on check with Secure Vault (2026-12-17, `muse-check-ankiweb.md`)

Results from registering a dummy value (`anki-talk-dummy-value`, target host `httpbin.org`).

| Check | Result |
|---|---|
| Send with a placeholder (a string starting with `hsurr:`) as part of the JSON in the `anki-sync` header | **Not replaced.** The placeholder arrived as is. |
| Use a placeholder as the whole value of a custom header | **Not replaced.** |
| Send from urllib with Muse's standard helper `add_surrogate_to_request` | **Not replaced.** |
| Send with `Authorization: Bearer <placeholder>` | HTTP 401 with an empty response. Something on the sending path intervenes, but it is unclear whether the replacement worked. |
| Send from the `anki` library (Rust's reqwest) to httpbin.org with `sync_status` | **Arrived.** It fails with `missing original size` (a response not in Anki's format), as expected. With `/status/418/` it could read the 418. |
| Target hosts | Up to 10 can be listed. Wildcards were not confirmed. |

Conclusion: Secure Vault cannot handle the AnkiWeb sync key. As the user decided, both the sync key and the batch-api service token are kept in files with restricted permissions on the VM.
