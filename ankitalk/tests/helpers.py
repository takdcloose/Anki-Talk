from __future__ import annotations

import json
from pathlib import Path

from anki.collection import Collection

from ankitalk.config import Config


def make_config(tmp_path: Path, **overrides) -> Config:
    values = dict(
        collection=tmp_path / "collection.anki2",
        backup_dir=tmp_path / "backups",
        ankiweb_key_file=tmp_path / "secrets" / "ankiweb.json",
        access_token_file=tmp_path / "secrets" / "access-token.json",
        api_url="https://batch.example",
    )
    values.update(overrides)
    return Config(**values)


def add_basic(col: Collection, front: str, deck: str = "Default", back: str = "answer") -> int:
    note = col.new_note(col.models.by_name("Basic"))
    note["Front"] = front
    note["Back"] = back
    col.add_note(note, col.decks.id(deck))
    return int(note.id)


def write_json(path: Path, data) -> Path:
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path
