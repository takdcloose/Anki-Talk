"""Settings for the Muse VM, read from one JSON file (see config.example.json).

Relative paths in the file are resolved against the folder the file is in.
The file itself holds no secrets: the AnkiWeb sync key and the Access service
token live in their own 0600 files, which this file only points to.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_NEW_CARD_DECK = "anki-talk"
DEFAULT_TTS_COMMAND = ("/opt/hatch/bin/tts", "speak", "--language", "en")


class ConfigError(ValueError):
    """The settings file is missing or wrong. The message says what to fix."""


@dataclass(frozen=True)
class Config:
    collection: Path
    backup_dir: Path
    ankiweb_key_file: Path
    access_token_file: Path
    api_url: str
    # Deck that new cards go into. Created on first use, separate from existing decks.
    new_card_deck: str = DEFAULT_NEW_CARD_DECK
    # Decks whose expressions Claude uses in conversation (subdecks included). None means every deck.
    conversation_decks: tuple[str, ...] | None = None
    # Note type name -> field that holds the expression. Unlisted note types use their first field.
    expression_fields: dict[str, str] = field(default_factory=dict)
    # Text-to-speech command. "--output <file> --text-stdin" is appended; the text goes in on stdin.
    tts_command: tuple[str, ...] = DEFAULT_TTS_COMMAND


def _path(base: Path, data: dict, key: str) -> Path:
    value = data.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{key} must be a path.")
    path = Path(value).expanduser()
    return path if path.is_absolute() else (base / path)


def _deck_name(value: object, key: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{key} must be a deck name.")
    return value.strip()


def load_config(path: Path) -> Config:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ConfigError(f"No settings file at {path}. Copy config.example.json and fill it in.") from None
    except ValueError as error:
        raise ConfigError(f"{path} is not valid JSON: {error}") from None
    if not isinstance(data, dict):
        raise ConfigError(f"{path} must contain a JSON object.")
    base = path.parent

    api_url = data.get("api_url")
    parsed = urlparse(api_url) if isinstance(api_url, str) else None
    if not parsed or parsed.scheme != "https" or not parsed.hostname or parsed.path not in ("", "/"):
        raise ConfigError("api_url must be the https:// address of the batch API, with no path.")
    if "NOT-SET" in api_url:
        raise ConfigError(
            "api_url still has the placeholder from config.example.json. "
            "Build the bundle with `npm run bundle` (it fills api_url), or write your batch API's address."
        )

    decks = data.get("conversation_decks")
    if decks is not None:
        if not isinstance(decks, list) or not decks:
            raise ConfigError("conversation_decks must be null (every deck) or a non-empty list of deck names.")
        decks = tuple(_deck_name(deck, "conversation_decks") for deck in decks)

    fields = data.get("expression_fields") or {}
    if not isinstance(fields, dict) or not all(
        isinstance(name, str) and isinstance(value, str) and value for name, value in fields.items()
    ):
        raise ConfigError('expression_fields must map note type names to field names, e.g. {"Basic": "Front"}.')

    tts = data.get("tts_command", list(DEFAULT_TTS_COMMAND))
    if not isinstance(tts, list) or not tts or not all(isinstance(part, str) and part for part in tts):
        raise ConfigError('tts_command must be a list of strings, e.g. ["/opt/hatch/bin/tts", "speak", "--language", "en"].')

    return Config(
        collection=_path(base, data, "collection"),
        backup_dir=_path(base, data, "backup_dir"),
        ankiweb_key_file=_path(base, data, "ankiweb_key_file"),
        access_token_file=_path(base, data, "access_token_file"),
        api_url=api_url.rstrip("/"),
        new_card_deck=_deck_name(data.get("new_card_deck", DEFAULT_NEW_CARD_DECK), "new_card_deck"),
        conversation_decks=decks,
        expression_fields=dict(fields),
        tts_command=tuple(tts),
    )
