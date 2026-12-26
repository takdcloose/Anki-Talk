"""Building EN_TALK_V1 notes from a card spec (JSON plus media files).

The card spec comes from the Muse agent, so every value is treated as untrusted:
text is HTML-escaped, the only markup allowed is one <mark>…</mark> in the
sentence, and media files are checked by their content before they are stored.
"""

from __future__ import annotations

import hashlib
import html
import re
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from anki.collection import Collection
from anki.notes import Note

from . import notetype as nt
from .expressions import clean_text, normalize_expression

TAG = "ankitalk"
RESERVATION_TAG_PREFIX = "ankitalk::reservation-"

MAX_TEXT_LENGTH = 600
MAX_SENTENCE_LENGTH = 300
MAX_EXPRESSION_LENGTH = 100
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_AUDIO_BYTES = 2 * 1024 * 1024

_MARK = re.compile(r"&lt;mark&gt;(.+?)&lt;/mark&gt;", re.IGNORECASE)
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")

# Optional text fields: spec key -> note field.
_OPTIONAL_TEXT = {
    "ipa": nt.FIELD_IPA,
    "part_of_speech": nt.FIELD_PART_OF_SPEECH,
    "frequency": nt.FIELD_FREQUENCY,
    "word_parts": nt.FIELD_WORD_PARTS,
    "part_meanings": nt.FIELD_PART_MEANINGS,
}
# Required text fields: spec key -> note field.
_REQUIRED_TEXT = {
    "meaning_en": nt.FIELD_MEANING_EN,
    "meaning_ja": nt.FIELD_MEANING_JA,
    "translation_ja": nt.FIELD_TRANSLATION_JA,
    "synonyms": nt.FIELD_SYNONYMS,
}


class CardSpecError(ValueError):
    """A card spec that cannot become a card. The message names the problem."""


@dataclass(frozen=True)
class MediaFile:
    path: Path
    extension: str


@dataclass(frozen=True)
class CardSpec:
    reservation_id: int | None
    expression: str
    normalized: str
    sentence_html: str
    texts: dict[str, str]
    image: MediaFile
    sentence_audio: MediaFile
    expression_audio: MediaFile


def _text(value: Any, key: str, *, required: bool, max_length: int = MAX_TEXT_LENGTH) -> str:
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise CardSpecError(f"{key} is required.")
        return ""
    if not isinstance(value, str):
        raise CardSpecError(f"{key} must be text.")
    if _CONTROL.search(value):
        raise CardSpecError(f"{key} contains control characters.")
    cleaned = clean_text(value)
    if len(cleaned) > max_length:
        raise CardSpecError(f"{key} is too long (at most {max_length} characters).")
    return cleaned


def _sentence(value: Any) -> tuple[str, str]:
    """Escapes the sentence and restores exactly one <mark>. Returns (html, marked expression)."""
    sentence = _text(value, "sentence", required=True, max_length=MAX_SENTENCE_LENGTH)
    escaped = html.escape(sentence, quote=True)
    marks = _MARK.findall(escaped)
    if len(marks) != 1:
        raise CardSpecError("sentence must contain exactly one <mark>…</mark> around the expression.")
    expression = html.unescape(marks[0]).strip()
    if not expression or not re.search(r"[A-Za-z]", expression):
        raise CardSpecError("The <mark> in sentence must contain the English expression.")
    if len(expression) > MAX_EXPRESSION_LENGTH:
        raise CardSpecError(f"The marked expression is too long (at most {MAX_EXPRESSION_LENGTH} characters).")
    if "&lt;mark" in _MARK.sub("", escaped).lower():
        raise CardSpecError("sentence has a <mark> that is not closed.")
    restored = _MARK.sub(lambda match: f"<mark>{match.group(1)}</mark>", escaped)
    return restored, expression


def sentence_parts(value: Any) -> tuple[str, str]:
    """The sentence as card HTML and the marked expression. Raises CardSpecError."""
    return _sentence(value)


def plain_sentence(sentence_html: str) -> str:
    """The sentence as plain text, for reading aloud."""
    return html.unescape(re.sub(r"</?mark>", "", sentence_html))


def _sniff_image(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _sniff_mp3(data: bytes) -> bool:
    if data.startswith(b"ID3"):
        return True
    return len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0


def _media(value: Any, key: str, base_dir: Path, *, kind: str) -> MediaFile:
    if not isinstance(value, str) or not value.strip():
        raise CardSpecError(f"{key} is required: the path of the {kind} file.")
    path = Path(value)
    if not path.is_absolute():
        path = base_dir / path
    if not path.is_file():
        raise CardSpecError(f"{key}: file not found: {path}")
    limit = MAX_IMAGE_BYTES if kind == "image" else MAX_AUDIO_BYTES
    size = path.stat().st_size
    if size == 0 or size > limit:
        raise CardSpecError(f"{key}: the file must be between 1 byte and {limit} bytes, got {size}.")
    data = path.read_bytes()
    if kind == "image":
        extension = _sniff_image(data)
        if extension is None:
            raise CardSpecError(f"{key}: not a PNG, JPEG or WebP image.")
    else:
        if not _sniff_mp3(data):
            raise CardSpecError(f"{key}: not an MP3 file.")
        extension = "mp3"
    return MediaFile(path=path, extension=extension)


def parse_card_spec(raw: Any, base_dir: Path) -> CardSpec:
    """Checks a card spec. Relative media paths are resolved against base_dir."""
    if not isinstance(raw, dict):
        raise CardSpecError("The card spec must be a JSON object.")
    reservation_id = raw.get("reservation_id")
    if reservation_id is not None and (
        not isinstance(reservation_id, int) or isinstance(reservation_id, bool) or reservation_id <= 0
    ):
        raise CardSpecError("reservation_id must be a positive integer.")

    sentence_html, expression = _sentence(raw.get("sentence"))
    texts = {field: _text(raw.get(key), key, required=True) for key, field in _REQUIRED_TEXT.items()}
    texts.update({field: _text(raw.get(key), key, required=False) for key, field in _OPTIONAL_TEXT.items()})

    return CardSpec(
        reservation_id=reservation_id,
        expression=expression,
        normalized=normalize_expression(expression),
        sentence_html=sentence_html,
        texts=texts,
        image=_media(raw.get("image"), "image", base_dir, kind="image"),
        sentence_audio=_media(raw.get("sentence_audio"), "sentence_audio", base_dir, kind="audio"),
        expression_audio=_media(raw.get("expression_audio"), "expression_audio", base_dir, kind="audio"),
    )


def _store_media(col: Collection, media: MediaFile) -> str:
    """Adds a media file under its final, content-derived name and returns that name.

    The name never changes after this, and a different file can never get the
    same name, so AnkiWeb and AnkiDroid always see the file the note refers to.
    """
    digest = hashlib.sha256(media.path.read_bytes()).hexdigest()[:32]
    name = f"ankitalk-{digest}.{media.extension}"
    with tempfile.TemporaryDirectory() as staging:
        staged = Path(staging) / name
        shutil.copyfile(media.path, staged)
        stored = col.media.add_file(str(staged))
    if stored != name:
        raise RuntimeError(f"Anki stored {name} as {stored}; refusing to continue with a renamed file.")
    return name


def _marked_expression(sentence_field: str) -> str | None:
    match = re.search(r"<mark>(.+?)</mark>", sentence_field, re.IGNORECASE | re.DOTALL)
    return html.unescape(re.sub(r"<[^>]+>", "", match.group(1))) if match else None


def find_existing_note(col: Collection, spec: CardSpec) -> int | None:
    """A note already made for this reservation, or an EN_TALK_V1 note for the same expression."""
    if spec.reservation_id is not None:
        found = col.find_notes(f'"tag:{RESERVATION_TAG_PREFIX}{spec.reservation_id}"')
        if found:
            return int(found[0])
    for note_id in col.find_notes(f'"note:{nt.NOTETYPE_NAME}"'):
        note = col.get_note(note_id)
        marked = _marked_expression(note[nt.FIELD_SENTENCE])
        if marked is not None and normalize_expression(marked) == spec.normalized:
            return int(note_id)
    return None


@dataclass(frozen=True)
class AddResult:
    note_id: int
    created: bool


def add_card(col: Collection, spec: CardSpec, deck_name: str) -> AddResult:
    """Adds one note, or returns the existing one for the same reservation or expression."""
    existing = find_existing_note(col, spec)
    if existing is not None:
        return AddResult(note_id=existing, created=False)

    notetype = nt.ensure_notetype(col)
    deck_id = col.decks.id(deck_name, create=True)
    if deck_id is None:  # pragma: no cover - create=True always returns an id
        raise RuntimeError(f"Could not create the deck {deck_name}")

    image = _store_media(col, spec.image)
    sentence_audio = _store_media(col, spec.sentence_audio)
    expression_audio = _store_media(col, spec.expression_audio)

    note: Note = col.new_note(notetype)
    note[nt.FIELD_SENTENCE] = spec.sentence_html
    for field, value in spec.texts.items():
        note[field] = html.escape(value, quote=True)
    # One synonym per line: the spec separates them with " / ".
    note[nt.FIELD_SYNONYMS] = "<br>".join(
        html.escape(part.strip(), quote=True) for part in spec.texts[nt.FIELD_SYNONYMS].split(" / ") if part.strip()
    )
    note[nt.FIELD_VISUAL] = f'<img src="{image}">'
    note[nt.FIELD_SENTENCE_AUDIO] = f"[sound:{sentence_audio}]"
    note[nt.FIELD_EXPRESSION_AUDIO] = f"[sound:{expression_audio}]"
    note.tags = [TAG] + ([f"{RESERVATION_TAG_PREFIX}{spec.reservation_id}"] if spec.reservation_id else [])
    col.add_note(note, deck_id)
    return AddResult(note_id=int(note.id), created=True)
