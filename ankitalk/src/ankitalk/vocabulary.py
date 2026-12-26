"""Reading every expression in the collection, for the batch API's vocabulary.

Every note contributes one expression. Notes in the decks chosen for
conversation are marked so Claude uses them; the rest are still uploaded so
that reserving an expression the owner already has is caught as a duplicate.
"""

from __future__ import annotations

import hashlib
import html
import re
from collections import defaultdict
from dataclasses import dataclass

from anki.collection import Collection

from . import notetype as nt
from .config import Config
from .expressions import clean_text, normalize_expression

MAX_ENTRY_LENGTH = 200

_SOUND = re.compile(r"\[sound:[^\]]*\]")
_CLOZE = re.compile(r"\{\{c\d+::(.*?)(?:::[^}]*)?\}\}", re.DOTALL)
_BREAK = re.compile(r"<br\s*/?>|</div>|</p>|</li>", re.IGNORECASE)
_TAG = re.compile(r"<[^>]*>")
_MARK = re.compile(r"<mark>(.*?)</mark>", re.IGNORECASE | re.DOTALL)
_FIELD_SEPARATOR = "\x1f"


class VocabularyConfigError(ValueError):
    """The settings name a deck or field that the collection does not have."""


def plain_text(field_html: str) -> str:
    """The visible text of a field: no HTML, no audio tags, cloze deletions shown as their answer."""
    text = _SOUND.sub(" ", field_html)
    text = _CLOZE.sub(lambda match: match.group(1), text)
    text = _BREAK.sub(" ", text)
    text = _TAG.sub("", text)
    return clean_text(html.unescape(text).replace("\xa0", " "))


def _expression_from_note(fields: list[str], field_names: list[str], notetype_name: str, chosen: str | None) -> str:
    if notetype_name == nt.NOTETYPE_NAME and chosen is None:
        match = _MARK.search(fields[field_names.index(nt.FIELD_SENTENCE)])
        return plain_text(match.group(1)) if match else ""
    index = field_names.index(chosen) if chosen else 0
    return plain_text(fields[index])


@dataclass(frozen=True)
class VocabularyEntry:
    expression: str
    normalized: str
    conversation: bool


@dataclass(frozen=True)
class Export:
    entries: list[VocabularyEntry]
    skipped: int

    @property
    def conversation_count(self) -> int:
        return sum(1 for entry in self.entries if entry.conversation)

    def content_hash(self) -> str:
        """Changes whenever an entry, its spelling, or its conversation flag changes."""
        lines = sorted(f"{int(entry.conversation)}\t{entry.normalized}\t{entry.expression}" for entry in self.entries)
        return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


def _in_decks(deck_name: str, chosen: tuple[str, ...]) -> bool:
    return any(deck_name == name or deck_name.startswith(name + "::") for name in chosen)


def _check_settings(col: Collection, config: Config) -> None:
    deck_names = {deck.name for deck in col.decks.all_names_and_ids()}
    missing_decks = [name for name in config.conversation_decks or () if name not in deck_names]
    if missing_decks:
        raise VocabularyConfigError(
            f"conversation_decks has decks that do not exist: {missing_decks}. Existing decks: {sorted(deck_names)}"
        )
    for notetype_name, field_name in config.expression_fields.items():
        notetype = col.models.by_name(notetype_name)
        if notetype is None:
            raise VocabularyConfigError(f"expression_fields names a note type that does not exist: {notetype_name}")
        names = [field["name"] for field in notetype["flds"]]
        if field_name not in names:
            raise VocabularyConfigError(f"The note type {notetype_name} has no field {field_name}. Fields: {names}")


def export_vocabulary(col: Collection, config: Config) -> Export:
    _check_settings(col, config)
    notetypes = {int(model["id"]): model for model in col.models.all()}
    deck_names = {int(deck.id): deck.name for deck in col.decks.all_names_and_ids()}

    note_decks: dict[int, set[int]] = defaultdict(set)
    for note_id, deck_id in col.db.all("select nid, did from cards"):
        note_decks[int(note_id)].add(int(deck_id))

    entries: dict[str, VocabularyEntry] = {}
    skipped = 0
    for note_id, notetype_id, fields_blob in col.db.all("select id, mid, flds from notes"):
        notetype = notetypes.get(int(notetype_id))
        if notetype is None:
            skipped += 1
            continue
        names = [field["name"] for field in notetype["flds"]]
        expression = _expression_from_note(
            fields_blob.split(_FIELD_SEPARATOR), names, notetype["name"], config.expression_fields.get(notetype["name"])
        )
        normalized = normalize_expression(expression)
        if not expression or not normalized or len(expression) > MAX_ENTRY_LENGTH:
            skipped += 1
            continue
        decks = [deck_names.get(deck_id, "") for deck_id in note_decks.get(int(note_id), ())]
        conversation = config.conversation_decks is None or any(_in_decks(name, config.conversation_decks) for name in decks)
        existing = entries.get(normalized)
        if existing is None:
            entries[normalized] = VocabularyEntry(expression, normalized, conversation)
        elif conversation and not existing.conversation:
            entries[normalized] = VocabularyEntry(existing.expression, normalized, True)
    return Export(entries=sorted(entries.values(), key=lambda entry: entry.normalized), skipped=skipped)


def describe_collection(col: Collection, config: Config | None, examples: int = 3) -> dict:
    """Decks and note types with counts and sample expressions, to choose the settings."""
    fields_setting = config.expression_fields if config else {}
    decks = []
    for deck in sorted(col.decks.all_names_and_ids(), key=lambda deck: deck.name):
        cards = col.db.scalar("select count() from cards where did = ?", int(deck.id))
        decks.append({"name": deck.name, "cards": cards})

    notetypes = []
    for model in col.models.all():
        count = col.db.scalar("select count() from notes where mid = ?", int(model["id"]))
        if not count:
            continue
        names = [field["name"] for field in model["flds"]]
        chosen = fields_setting.get(model["name"])
        source = chosen or ("<mark> in " + nt.FIELD_SENTENCE if model["name"] == nt.NOTETYPE_NAME else names[0])
        samples = []
        for (blob,) in col.db.all("select flds from notes where mid = ? limit ?", int(model["id"]), examples):
            samples.append(_expression_from_note(blob.split(_FIELD_SEPARATOR), names, model["name"], chosen))
        notetypes.append(
            {"name": model["name"], "notes": count, "fields": names, "expression_from": source, "examples": samples}
        )
    return {"decks": decks, "notetypes": notetypes}
