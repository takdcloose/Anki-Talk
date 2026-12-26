from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from anki.collection import Collection

from ankitalk import notetype as nt
from ankitalk.api import ApiError
from ankitalk.audio import AudioError, synthesize
from ankitalk.process import process_reservations
from ankitalk.sync import SyncReport, SyncStopped

from .conftest import mp3_bytes, png_bytes
from .helpers import make_config, write_json


class FakeApi:
    def __init__(self, pending: list[int], *, fail_done: bool = False):
        self._pending = pending
        self.fail_done = fail_done
        self.done: list[int] = []
        self.failed: dict[int, str] = {}
        self.uploads: list = []

    def pending(self):
        return {"total": len(self._pending), "reservations": [{"id": rid} for rid in self._pending]}

    def report_done(self, rid):
        if self.fail_done:
            raise ApiError("batch API down")
        self.done.append(rid)
        return {"id": rid, "status": "done"}

    def report_failed(self, rid, reason):
        self.failed[rid] = reason
        return {"id": rid, "status": "pending"}

    def upload_vocabulary(self, export):
        self.uploads.append(export)
        return {"status": "uploaded", "count": len(export.entries)}


class FakeSync:
    def __init__(self, outcomes: list):
        self.outcomes = outcomes
        self.calls = 0

    def __call__(self, col):
        outcome = self.outcomes[min(self.calls, len(self.outcomes) - 1)]
        self.calls += 1
        if isinstance(outcome, BaseException):
            raise outcome
        return SyncReport("synced", None, None)


def fake_speak(text: str, path: Path, command) -> Path:
    path.write_bytes(mp3_bytes(len(text)))
    return path


@pytest.fixture
def setup(tmp_path):
    config = make_config(tmp_path)
    Collection(str(config.collection)).close()
    specs = tmp_path / "specs"
    specs.mkdir()
    (specs / "image.png").write_bytes(png_bytes())

    def spec(rid: int, expression: str, **extra) -> Path:
        data = {
            "sentence": f"Let's <mark>{expression}</mark> now.",
            "meaning_en": "meaning",
            "meaning_ja": "意味",
            "translation_ja": "和訳",
            "synonyms": "similar one / similar two",
            "image": "image.png",
        } | extra
        return write_json(specs / f"card-{rid}.json", data)

    return config, specs, spec


def notes(config) -> list[str]:
    col = Collection(str(config.collection))
    try:
        return sorted(col.get_note(nid)[nt.FIELD_SENTENCE] for nid in col.find_notes(""))
    finally:
        col.close()


def test_adds_cards_syncs_then_reports_done(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")
    spec(2, "call it a day")
    api, sync = FakeApi([1, 2]), FakeSync([None])

    summary = process_reservations(config, specs, api=api, sync=sync, speak=fake_speak)
    assert summary.status == "done"
    assert summary.added == [1, 2]
    assert api.done == [1, 2]
    assert sync.calls == 2  # before adding, and after
    assert len(notes(config)) == 2
    assert (specs / "audio-1-sentence.mp3").is_file() and (specs / "audio-1-expression.mp3").is_file()
    assert [entry.expression for entry in api.uploads[0].entries] == ["call it a day", "keep me posted"]


def test_puts_new_cards_in_the_configured_deck(setup, tmp_path):
    config, specs, spec = setup
    config = make_config(tmp_path, new_card_deck="Talk::New")
    spec(1, "keep me posted")
    process_reservations(config, specs, api=FakeApi([1]), sync=FakeSync([None]), speak=fake_speak)
    col = Collection(str(config.collection))
    try:
        card = col.get_card(col.find_cards("")[0])
        assert col.decks.name(card.did) == "Talk::New"
    finally:
        col.close()


def test_stops_before_anything_when_the_first_sync_needs_a_decision(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")
    api = FakeApi([1])
    summary = process_reservations(
        config, specs, api=api, sync=FakeSync([SyncStopped("full_sync_conflict", "x")]), speak=fake_speak
    )
    assert summary.status == "stopped"
    assert notes(config) == []
    assert api.done == [] and api.failed == {} and api.uploads == []


def test_does_not_report_done_when_the_second_sync_fails_and_finishes_next_time(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")
    api = FakeApi([1])
    summary = process_reservations(config, specs, api=api, sync=FakeSync([None, RuntimeError("network")]), speak=fake_speak)
    assert summary.status == "partial"
    assert api.done == []
    assert len(notes(config)) == 1  # the card stays local

    # The next run finds the card, syncs, and only then reports it done. No second card.
    api_next = FakeApi([1])
    summary = process_reservations(config, specs, api=api_next, sync=FakeSync([None]), speak=fake_speak)
    assert summary.already_in_anki == [1]
    assert api_next.done == [1]
    assert len(notes(config)) == 1


def test_fails_only_the_reservation_with_a_bad_spec(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")
    write_json(specs / "card-2.json", {"sentence": "no mark here"})
    spec(3, "break the ice", reservation_id=99)
    api = FakeApi([1, 2, 3, 4])

    summary = process_reservations(config, specs, api=api, sync=FakeSync([None]), speak=fake_speak)
    assert summary.status == "partial"
    assert api.done == [1]
    assert set(api.failed) == {2, 3, 4}
    assert "mark" in api.failed[2]
    assert "reservation 99" in api.failed[3]
    assert "No card spec" in api.failed[4]


def test_fails_a_reservation_when_speech_cannot_be_made(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")

    def broken(text, path, command):
        raise AudioError("tts is down")

    api = FakeApi([1])
    summary = process_reservations(config, specs, api=api, sync=FakeSync([None]), speak=broken)
    assert api.failed == {1: "AudioError: tts is down"}
    assert notes(config) == []
    assert summary.status == "partial"


def test_keeps_audio_the_spec_already_has(setup):
    config, specs, spec = setup
    (specs / "own-sentence.mp3").write_bytes(mp3_bytes(7))
    (specs / "own-expression.mp3").write_bytes(mp3_bytes(8))
    spec(1, "keep me posted", sentence_audio="own-sentence.mp3", expression_audio="own-expression.mp3")
    calls = []
    process_reservations(
        config, specs, api=FakeApi([1]), sync=FakeSync([None]), speak=lambda *a: calls.append(a) or fake_speak(*a)
    )
    assert calls == []


def test_reports_problems_with_the_batch_api_without_losing_cards(setup):
    config, specs, spec = setup
    spec(1, "keep me posted")
    summary = process_reservations(config, specs, api=FakeApi([1], fail_done=True), sync=FakeSync([None]), speak=fake_speak)
    assert summary.status == "partial"
    assert any("Could not report reservation 1" in problem for problem in summary.problems)
    assert len(notes(config)) == 1


class TestSynthesize:
    def test_runs_the_command_with_text_on_stdin(self, tmp_path):
        seen = {}

        def runner(args, **kwargs):
            seen["args"], seen["input"] = args, kwargs["input"]
            Path(args[args.index("--output") + 1]).write_bytes(mp3_bytes())
            return subprocess.CompletedProcess(args, 0, b"", b"")

        out = synthesize("Keep me posted.", tmp_path / "a.mp3", ["tts", "speak"], runner=runner)
        assert out.is_file()
        assert seen["args"] == ["tts", "speak", "--output", str(tmp_path / "a.mp3"), "--text-stdin"]
        assert seen["input"] == b"Keep me posted."

    def test_reports_failures(self, tmp_path):
        failing = lambda args, **kw: subprocess.CompletedProcess(args, 2, b"", b"no voice")  # noqa: E731
        with pytest.raises(AudioError, match="exit code 2: no voice"):
            synthesize("hi", tmp_path / "a.mp3", ["tts"], runner=failing)
        silent = lambda args, **kw: subprocess.CompletedProcess(args, 0, b"", b"")  # noqa: E731
        with pytest.raises(AudioError, match="did not write"):
            synthesize("hi", tmp_path / "a.mp3", ["tts"], runner=silent)
        with pytest.raises(AudioError, match="not found"):
            synthesize("hi", tmp_path / "a.mp3", ["/no/such/tts"])
        with pytest.raises(AudioError, match="no text"):
            synthesize("  ", tmp_path / "a.mp3", ["tts"])
