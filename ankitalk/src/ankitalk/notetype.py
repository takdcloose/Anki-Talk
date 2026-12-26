"""The EN_TALK_V1 note type.

Created once and never changed afterwards: adding or renaming fields of an
existing note type is a schema change, which forces a full sync with AnkiWeb.
If the design needs new fields, create EN_TALK_V2 instead.
"""

from __future__ import annotations

from importlib import resources

from anki.collection import Collection
from anki.models import NotetypeDict

NOTETYPE_NAME = "EN_TALK_V1"
TEMPLATE_NAME = "Vocabulary"

# Field names follow the Zenn article's note type, plus 見出し音声 (the expression's own pronunciation).
FIELD_SENTENCE = "センテンス"
FIELD_SENTENCE_AUDIO = "音声"
FIELD_MEANING_EN = "説明（英語）"
FIELD_MEANING_JA = "説明（日本語）"
FIELD_TRANSLATION_JA = "和訳"
FIELD_IPA = "発音"
FIELD_PART_OF_SPEECH = "品詞"
FIELD_SYNONYMS = "同義語"
FIELD_FREQUENCY = "頻出度レベル"
FIELD_WORD_PARTS = "語の分解"
FIELD_PART_MEANINGS = "パーツの意味"
FIELD_VISUAL = "Visual"
FIELD_EXPRESSION_AUDIO = "見出し音声"

FIELDS: tuple[str, ...] = (
    FIELD_SENTENCE,
    FIELD_SENTENCE_AUDIO,
    FIELD_MEANING_EN,
    FIELD_MEANING_JA,
    FIELD_TRANSLATION_JA,
    FIELD_IPA,
    FIELD_PART_OF_SPEECH,
    FIELD_SYNONYMS,
    FIELD_FREQUENCY,
    FIELD_WORD_PARTS,
    FIELD_PART_MEANINGS,
    FIELD_VISUAL,
    FIELD_EXPRESSION_AUDIO,
)


class NotetypeMismatchError(RuntimeError):
    """A note type named EN_TALK_V1 exists but is not the one this code creates."""


def _template(name: str) -> str:
    return resources.files("ankitalk").joinpath("templates", name).read_text(encoding="utf-8")


def ensure_notetype(col: Collection) -> NotetypeDict:
    """Returns EN_TALK_V1, creating it if it does not exist. Never modifies an existing one."""
    existing = col.models.by_name(NOTETYPE_NAME)
    if existing is not None:
        names = tuple(field["name"] for field in existing["flds"])
        if names != FIELDS:
            raise NotetypeMismatchError(
                f"The note type {NOTETYPE_NAME} has fields {list(names)}, expected {list(FIELDS)}. "
                "It was not changed, because changing fields forces a full sync. "
                "Create a new note type version instead."
            )
        return existing

    models = col.models
    notetype = models.new(NOTETYPE_NAME)
    for name in FIELDS:
        models.add_field(notetype, models.new_field(name))
    template = models.new_template(TEMPLATE_NAME)
    template["qfmt"] = _template("front.html")
    template["afmt"] = _template("back.html")
    models.add_template(notetype, template)
    notetype["css"] = _template("style.css")
    models.set_sort_index(notetype, FIELDS.index(FIELD_SENTENCE))
    models.add(notetype)

    created = models.by_name(NOTETYPE_NAME)
    if created is None:  # pragma: no cover - the library just stored it
        raise RuntimeError(f"Could not create the note type {NOTETYPE_NAME}")
    return created
