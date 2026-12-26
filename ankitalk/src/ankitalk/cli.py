"""Command line entry point: `python -m ankitalk <command>`.

Every command prints one JSON object on stdout and exits with:
0 success, 1 failure, 2 bad input, 3 stopped and waiting for the owner's decision.
Commands that touch the collection or the batch API read their paths from
--config (see config.example.json).
"""

from __future__ import annotations

import argparse
import getpass
import json
import sys
import tempfile
from pathlib import Path

from anki.collection import Collection
from anki.errors import SyncError, SyncErrorKind

from .api import ApiError, BatchApi
from .backup import BackupError, backup_collection
from .cards import CardSpecError, add_card, parse_card_spec
from .config import Config, ConfigError, load_config
from .keyfile import (
    AccessToken,
    KeyFileError,
    SyncCredentials,
    read_access_token,
    read_key_file,
    scrub,
    write_access_token,
    write_key_file,
)
from .notetype import NotetypeMismatchError
from .preview import write_preview
from .process import process_reservations
from .sync import DEFAULT_MEDIA_TIMEOUT_SECONDS, MediaSyncTimeout, SyncStopped, run_sync
from .vocabulary import VocabularyConfigError, describe_collection, export_vocabulary

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_BAD_INPUT = 2
EXIT_STOPPED = 3

DEFAULT_DECK = "anki-talk"


def _print(result: dict) -> None:
    print(json.dumps(result, ensure_ascii=False))


class BadInput(Exception):
    pass


def _config(args: argparse.Namespace) -> Config | None:
    if not getattr(args, "config", None):
        return None
    try:
        return load_config(Path(args.config))
    except ConfigError as error:
        raise BadInput(str(error)) from None


def _require_config(args: argparse.Namespace) -> Config:
    config = _config(args)
    if config is None:
        raise BadInput("--config is required.")
    return config


def _pick(args: argparse.Namespace, name: str, config: Config | None, config_value) -> str:
    value = getattr(args, name, None) or (str(config_value) if config is not None else None)
    if not value:
        raise BadInput(f"--{name.replace('_', '-')} or --config is required.")
    return value


def _open_collection(path: Path, *, create: bool = False) -> Collection:
    if not path.is_file() and not create:
        raise BadInput(f"No collection at {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    return Collection(str(path))


def _api(config: Config) -> BatchApi:
    try:
        token = read_access_token(config.access_token_file)
    except KeyFileError as error:
        raise BadInput(str(error)) from None
    return BatchApi(config.api_url, token)


def _sync_fn(credentials: SyncCredentials, key_file: Path, *, allow_initial_download: bool = False, media_timeout: float):
    def sync(col: Collection):
        report = run_sync(col, credentials, allow_initial_download=allow_initial_download, media_timeout=media_timeout)
        if report.new_endpoint and report.new_endpoint != credentials.endpoint:
            write_key_file(key_file, SyncCredentials(credentials.hkey, report.new_endpoint), overwrite=True)
        return report

    return sync


# Cards


def cmd_add_card(args: argparse.Namespace) -> int:
    config = _config(args)
    collection = Path(_pick(args, "collection", config, config and config.collection))
    backup_dir = Path(_pick(args, "backup_dir", config, config and config.backup_dir))
    deck = args.deck or (config.new_card_deck if config else DEFAULT_DECK)
    spec_path = Path(args.spec)
    try:
        raw = json.loads(spec_path.read_text(encoding="utf-8"))
        spec = parse_card_spec(raw, base_dir=spec_path.parent)
    except (OSError, json.JSONDecodeError, CardSpecError) as error:
        _print({"status": "invalid", "error": str(error)})
        return EXIT_BAD_INPUT

    col = _open_collection(collection)
    try:
        backup = backup_collection(col, backup_dir)
        result = add_card(col, spec, deck)
    except (BackupError, NotetypeMismatchError) as error:
        _print({"status": "failed", "error": str(error)})
        return EXIT_FAILED
    finally:
        col.close()
    _print(
        {
            "status": "added" if result.created else "exists",
            "note_id": result.note_id,
            "expression": spec.expression,
            "reservation_id": spec.reservation_id,
            "deck": deck,
            "backup": str(backup),
        }
    )
    return EXIT_OK


def cmd_preview(args: argparse.Namespace) -> int:
    config = _config(args)
    col = _open_collection(Path(_pick(args, "collection", config, config and config.collection)))
    try:
        files = write_preview(col, int(args.note_id), Path(args.out))
    finally:
        col.close()
    _print({"status": "written", "files": [str(path) for path in files]})
    return EXIT_OK


# Secrets


def cmd_login(args: argparse.Namespace) -> int:
    """Asks for the AnkiWeb email and password on the terminal and saves only the sync key."""
    key_file = Path(args.key_file)
    if key_file.exists() and not args.force:
        raise BadInput(f"{key_file} already exists. Pass --force to replace it.")
    username = input("AnkiWeb email: ").strip()
    password = getpass.getpass("AnkiWeb password (not shown, not saved): ")
    if not username or not password:
        raise BadInput("Email and password are required.")

    with tempfile.TemporaryDirectory() as scratch:
        # sync_login needs an open collection; a throwaway one is enough.
        col = Collection(str(Path(scratch) / "login.anki2"))
        try:
            auth = col.sync_login(username=username, password=password, endpoint=None)
        except SyncError as error:
            reason = "AnkiWeb rejected the email or password." if error.kind is SyncErrorKind.AUTH else str(error)
            _print({"status": "failed", "error": reason.replace(password, "***")})
            return EXIT_FAILED
        finally:
            col.close()
            del password

    write_key_file(key_file, SyncCredentials(hkey=auth.hkey, endpoint=auth.endpoint or None), overwrite=args.force)
    _print({"status": "saved", "key_file": str(key_file)})
    return EXIT_OK


def cmd_save_access_token(args: argparse.Namespace) -> int:
    """Asks for the Access service token on the terminal and saves it to a 0600 file."""
    path = Path(args.file)
    if path.exists() and not args.force:
        raise BadInput(f"{path} already exists. Pass --force to replace it.")
    client_id = input("Client ID (ends with .access): ").strip()
    client_secret = getpass.getpass("Client Secret (not shown): ").strip()
    if not client_id.endswith(".access") or not client_secret:
        raise BadInput("Enter the Client ID (ending with .access) and the Client Secret.")
    write_access_token(path, AccessToken(client_id, client_secret), overwrite=args.force)
    _print({"status": "saved", "file": str(path)})
    return EXIT_OK


# Sync


def cmd_sync(args: argparse.Namespace) -> int:
    config = _config(args)
    key_file = Path(_pick(args, "key_file", config, config and config.ankiweb_key_file))
    collection = Path(_pick(args, "collection", config, config and config.collection))
    backup_dir = Path(_pick(args, "backup_dir", config, config and config.backup_dir))
    try:
        credentials = read_key_file(key_file)
    except KeyFileError as error:
        raise BadInput(str(error)) from None

    col = _open_collection(collection, create=args.allow_initial_download)
    try:
        backup = backup_collection(col, backup_dir)
        report = _sync_fn(
            credentials, key_file, allow_initial_download=args.allow_initial_download, media_timeout=args.media_timeout
        )(col)
        notes = col.note_count()
    except SyncStopped as stopped:
        _print({"status": "stopped", "reason": stopped.reason, "message": str(stopped)})
        return EXIT_STOPPED
    except (BackupError, MediaSyncTimeout, KeyFileError) as error:
        _print({"status": "failed", "error": scrub(str(error), credentials)})
        return EXIT_FAILED
    except Exception as error:  # anki raises several error types; never let the key reach the output
        _print({"status": "failed", "error": scrub(f"{type(error).__name__}: {error}", credentials)})
        return EXIT_FAILED
    finally:
        if col.db is not None:
            col.close()

    result = {"status": report.action, "notes": notes, "backup": str(backup)}
    if report.server_message:
        result["server_message"] = scrub(report.server_message, credentials)
    _print(result)
    return EXIT_OK


# Vocabulary


def cmd_inspect(args: argparse.Namespace) -> int:
    config = _config(args)
    col = _open_collection(Path(_pick(args, "collection", config, config and config.collection)))
    try:
        result = describe_collection(col, config)
        if config is not None:
            export = export_vocabulary(col, config)
            result["vocabulary"] = {
                "entries": len(export.entries),
                "for_conversation": export.conversation_count,
                "skipped": export.skipped,
                "conversation_decks": list(config.conversation_decks) if config.conversation_decks else "all",
                "new_card_deck": config.new_card_deck,
            }
    except VocabularyConfigError as error:
        raise BadInput(str(error)) from None
    finally:
        col.close()
    _print({"status": "ok", **result})
    return EXIT_OK


def cmd_upload_vocabulary(args: argparse.Namespace) -> int:
    config = _require_config(args)
    api = _api(config)
    col = _open_collection(config.collection)
    try:
        export = export_vocabulary(col, config)
    except VocabularyConfigError as error:
        raise BadInput(str(error)) from None
    finally:
        col.close()
    _print(api.upload_vocabulary(export, force=args.force))
    return EXIT_OK


# Reservations


def cmd_reserve(args: argparse.Namespace) -> int:
    config = _require_config(args)
    if args.stdin:
        # A JSON object on stdin avoids shell quoting of what the owner said.
        try:
            data = json.loads(sys.stdin.read())
        except ValueError:
            raise BadInput("stdin must be a JSON object with an expression.") from None
        if not isinstance(data, dict) or not isinstance(data.get("expression"), str):
            raise BadInput("stdin must be a JSON object with an expression.")
        expression, context, note = data["expression"], data.get("context"), data.get("note")
        if not all(value is None or isinstance(value, str) for value in (context, note)):
            raise BadInput("context and note must be text.")
    else:
        if not args.expression:
            raise BadInput("--expression or --stdin is required.")
        expression, context, note = args.expression, args.context, args.note
    _print(_api(config).reserve(expression, context=context, note=note))
    return EXIT_OK


def cmd_pending(args: argparse.Namespace) -> int:
    _print(_api(_require_config(args)).pending())
    return EXIT_OK


def cmd_report(args: argparse.Namespace) -> int:
    api = _api(_require_config(args))
    if args.failed is not None:
        _print(api.report_failed(args.id, args.failed))
    else:
        _print(api.report_done(args.id))
    return EXIT_OK


def cmd_process(args: argparse.Namespace) -> int:
    config = _require_config(args)
    api = _api(config)
    try:
        credentials = read_key_file(config.ankiweb_key_file)
    except KeyFileError as error:
        raise BadInput(str(error)) from None
    specs_dir = Path(args.specs_dir)
    if not specs_dir.is_dir():
        raise BadInput(f"No folder at {specs_dir}")
    if not config.collection.is_file():
        raise BadInput(f"No collection at {config.collection}")
    try:
        summary = process_reservations(
            config,
            specs_dir,
            api=api,
            sync=_sync_fn(credentials, config.ankiweb_key_file, media_timeout=args.media_timeout),
        )
    except Exception as error:
        _print({"status": "failed", "error": scrub(f"{type(error).__name__}: {error}", credentials)})
        return EXIT_FAILED
    result = summary.as_dict()
    result["problems"] = [scrub(problem, credentials) for problem in result["problems"]]
    _print(result)
    return {"done": EXIT_OK, "partial": EXIT_FAILED, "stopped": EXIT_STOPPED}[summary.status]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ankitalk", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def with_config(sub: argparse.ArgumentParser, required: bool = False) -> argparse.ArgumentParser:
        sub.add_argument("--config", required=required, help="Settings file (see config.example.json)")
        return sub

    add = with_config(commands.add_parser("add-card", help="Back up the collection, then add one card from a card spec."))
    add.add_argument("--collection", help="Path to collection.anki2 (default: from --config)")
    add.add_argument("--spec", required=True, help="Card spec JSON. Relative media paths are resolved from its folder.")
    add.add_argument("--deck", help=f"Deck for new cards (default: new_card_deck from --config, or {DEFAULT_DECK})")
    add.add_argument("--backup-dir", help="Folder for .colpkg backups (default: from --config)")
    add.set_defaults(handler=cmd_add_card)

    preview = with_config(commands.add_parser("preview", help="Write a note's card as HTML files."))
    preview.add_argument("--collection")
    preview.add_argument("--note-id", required=True, type=int)
    preview.add_argument("--out", required=True, help="Output folder")
    preview.set_defaults(handler=cmd_preview)

    login = commands.add_parser("login", help="Get an AnkiWeb sync key and save it to a 0600 file.")
    login.add_argument("--key-file", required=True)
    login.add_argument("--force", action="store_true", help="Replace an existing key file")
    login.set_defaults(handler=cmd_login)

    token = commands.add_parser("save-access-token", help="Save the batch API's Access service token to a 0600 file.")
    token.add_argument("--file", required=True)
    token.add_argument("--force", action="store_true", help="Replace an existing file")
    token.set_defaults(handler=cmd_save_access_token)

    sync = with_config(commands.add_parser("sync", help="Back up, then sync with AnkiWeb (normal syncs only)."))
    sync.add_argument("--collection")
    sync.add_argument("--key-file")
    sync.add_argument("--backup-dir")
    sync.add_argument(
        "--allow-initial-download",
        action="store_true",
        help="First setup only: replace an EMPTY local collection with the AnkiWeb collection.",
    )
    sync.add_argument("--media-timeout", type=float, default=DEFAULT_MEDIA_TIMEOUT_SECONDS)
    sync.set_defaults(handler=cmd_sync)

    inspect = with_config(commands.add_parser("inspect", help="List decks and note types, and what the vocabulary would hold."))
    inspect.add_argument("--collection")
    inspect.set_defaults(handler=cmd_inspect)

    upload = with_config(commands.add_parser("upload-vocabulary", help="Send the collection's expressions to the batch API."), True)
    upload.add_argument("--force", action="store_true", help="Upload even if nothing changed")
    upload.set_defaults(handler=cmd_upload_vocabulary)

    reserve = with_config(commands.add_parser("reserve", help="Reserve an expression to become a card."), True)
    reserve.add_argument("--stdin", action="store_true", help='Read {"expression", "context", "note"} as JSON from stdin')
    reserve.add_argument("--expression")
    reserve.add_argument("--context", help="The sentence where the expression came up")
    reserve.add_argument("--note", help="Anything to put on the card")
    reserve.set_defaults(handler=cmd_reserve)

    pending = with_config(commands.add_parser("pending", help="List reservations that are not cards yet."), True)
    pending.set_defaults(handler=cmd_pending)

    report = with_config(commands.add_parser("report", help="Report a reservation as done, or as failed with a reason."), True)
    report.add_argument("--id", required=True, type=int)
    report.add_argument("--failed", metavar="REASON", help="Record a failure instead of done")
    report.set_defaults(handler=cmd_report)

    process = with_config(commands.add_parser("process", help="The daily job: add the prepared cards, sync, report."), True)
    process.add_argument("--specs-dir", required=True, help="Folder with card-<id>.json files and their images")
    process.add_argument("--media-timeout", type=float, default=DEFAULT_MEDIA_TIMEOUT_SECONDS)
    process.set_defaults(handler=cmd_process)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.handler(args)
    except BadInput as error:
        _print({"status": "invalid", "error": str(error)})
        return EXIT_BAD_INPUT
    except (ApiError, KeyFileError) as error:
        _print({"status": "failed", "error": str(error)})
        return EXIT_FAILED


if __name__ == "__main__":
    sys.exit(main())
