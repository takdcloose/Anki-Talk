"""The daily job, after Muse has written the card specs.

Muse's part (see muse/daily_job.md): list the pending reservations, and for
each one write `card-<id>.json` and its illustration into one folder.
This module does the rest, in an order that keeps every failure safe:

1. Sync from AnkiWeb first. If a full sync is needed, stop before touching anything.
2. Make the speech, then add each card. A bad spec fails only its own reservation.
3. Sync to AnkiWeb, media included.
4. Only if that sync succeeded, report the cards as done. If it failed, the cards
   stay in the local collection; the next run finds them ("exists") and reports them then.
5. Report the failures, so they are retried tomorrow with the reason recorded.
6. Replace the vocabulary in the batch API with what the collection now holds.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from anki.collection import Collection

from .api import ApiError, BatchApi
from .audio import AudioError, synthesize
from .backup import backup_collection
from .cards import CardSpecError, add_card, parse_card_spec, plain_sentence, sentence_parts
from .config import Config
from .sync import SyncReport, SyncStopped
from .vocabulary import export_vocabulary

SyncFn = Callable[[Collection], SyncReport]
Synthesizer = Callable[[str, Path, Sequence[str]], Path]


@dataclass
class ProcessSummary:
    status: str = "done"  # "done", "partial" or "stopped"
    added: list[int] = field(default_factory=list)
    already_in_anki: list[int] = field(default_factory=list)
    reported_done: list[int] = field(default_factory=list)
    failed: dict[int, str] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)
    vocabulary: dict[str, Any] | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "added": self.added,
            "already_in_anki": self.already_in_anki,
            "reported_done": self.reported_done,
            "failed": {str(key): value for key, value in self.failed.items()},
            "problems": self.problems,
            "vocabulary": self.vocabulary,
        }


def _prepare_spec(raw: Any, reservation_id: int, specs_dir: Path, tts_command: Sequence[str], speak: Synthesizer) -> dict:
    """Checks the reservation id, and makes the two speech files if the spec has none."""
    if not isinstance(raw, dict):
        raise CardSpecError("The card spec must be a JSON object.")
    if raw.get("reservation_id", reservation_id) != reservation_id:
        raise CardSpecError(f"The spec is for reservation {raw.get('reservation_id')}, not {reservation_id}.")
    spec = dict(raw, reservation_id=reservation_id)
    sentence_html, expression = sentence_parts(spec.get("sentence"))
    if not spec.get("sentence_audio"):
        path = specs_dir / f"audio-{reservation_id}-sentence.mp3"
        speak(plain_sentence(sentence_html), path, tts_command)
        spec["sentence_audio"] = str(path)
    if not spec.get("expression_audio"):
        path = specs_dir / f"audio-{reservation_id}-expression.mp3"
        speak(expression, path, tts_command)
        spec["expression_audio"] = str(path)
    return spec


def process_reservations(
    config: Config,
    specs_dir: Path,
    *,
    api: BatchApi,
    sync: SyncFn,
    speak: Synthesizer = lambda text, path, command: synthesize(text, path, command),
) -> ProcessSummary:
    summary = ProcessSummary()
    pending = api.pending().get("reservations", [])

    col = Collection(str(config.collection))
    try:
        backup_collection(col, config.backup_dir)
        try:
            sync(col)
        except SyncStopped as stopped:
            summary.status = "stopped"
            summary.problems.append(f"Sync from AnkiWeb stopped ({stopped.reason}): {stopped}")
            return summary

        ready: list[int] = []
        for reservation in pending:
            reservation_id = int(reservation["id"])
            spec_path = specs_dir / f"card-{reservation_id}.json"
            if not spec_path.is_file():
                summary.failed[reservation_id] = "No card spec was prepared for this reservation."
                continue
            try:
                raw = json.loads(spec_path.read_text(encoding="utf-8"))
                spec = parse_card_spec(
                    _prepare_spec(raw, reservation_id, specs_dir, config.tts_command, speak), base_dir=specs_dir
                )
                result = add_card(col, spec, config.new_card_deck)
            except (OSError, ValueError, CardSpecError, AudioError) as error:
                summary.failed[reservation_id] = f"{type(error).__name__}: {error}"
                continue
            (summary.added if result.created else summary.already_in_anki).append(reservation_id)
            ready.append(reservation_id)

        synced = True
        if summary.added:
            try:
                sync(col)
            except SyncStopped as stopped:
                synced = False
                summary.problems.append(f"Sync to AnkiWeb stopped ({stopped.reason}): {stopped}. Cards stay local.")
            except Exception as error:  # network or server trouble: retry tomorrow
                synced = False
                summary.problems.append(f"Sync to AnkiWeb failed: {type(error).__name__}. Cards stay local.")

        if synced:
            for reservation_id in ready:
                try:
                    api.report_done(reservation_id)
                    summary.reported_done.append(reservation_id)
                except ApiError as error:
                    summary.problems.append(f"Could not report reservation {reservation_id} as done: {error}")

        for reservation_id, reason in summary.failed.items():
            try:
                api.report_failed(reservation_id, reason)
            except ApiError as error:
                summary.problems.append(f"Could not report reservation {reservation_id} as failed: {error}")

        try:
            summary.vocabulary = api.upload_vocabulary(export_vocabulary(col, config))
        except (ApiError, ValueError) as error:
            summary.problems.append(f"Vocabulary upload failed: {error}")
    finally:
        if col.db is not None:
            col.close()

    if summary.problems or summary.failed:
        summary.status = "partial"
    return summary
