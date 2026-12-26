from __future__ import annotations

import io
import json
import logging
import os
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace

import pytest
from anki.errors import SyncError, SyncErrorKind
from anki.sync import SyncOutput

from ankitalk import cli
from ankitalk.keyfile import KeyFileError, SyncCredentials, read_key_file, scrub, write_key_file
from ankitalk.sync import MediaSyncTimeout, SyncStopped, run_sync, wait_for_media_sync

SECRET = "hkey-0123456789abcdef-do-not-print"
CREDENTIALS = SyncCredentials(hkey=SECRET)


class FakeCollection:
    """Stands in for anki.collection.Collection. Records every call; talks to no server."""

    def __init__(self, required: int, *, notes: int = 5, media_polls: int = 2, new_endpoint: str = "", error=None):
        self.out = SyncOutput(required=required, new_endpoint=new_endpoint, server_message="")
        self.notes = notes
        self.media_polls = media_polls
        self.error = error
        self.calls: list[tuple] = []
        self.db = object()

    def note_count(self) -> int:
        return self.notes

    def card_count(self) -> int:
        return self.notes

    def sync_collection(self, auth, sync_media):
        self.calls.append(("sync_collection", auth.hkey, auth.endpoint, sync_media))
        if self.error:
            raise self.error
        return self.out

    def sync_media(self, auth):
        self.calls.append(("sync_media", auth.endpoint))

    def media_sync_status(self):
        self.calls.append(("media_status",))
        active = self.media_polls > 0
        self.media_polls -= 1
        return SimpleNamespace(active=active)

    def abort_media_sync(self):
        self.calls.append(("abort_media_sync",))

    def close_for_full_sync(self):
        self.calls.append(("close_for_full_sync",))
        self.db = None

    def full_upload_or_download(self, *, auth, server_usn, upload):
        self.calls.append(("full_upload_or_download", upload, server_usn))
        self.notes = 1234

    def reopen(self, after_full_sync=False):
        self.calls.append(("reopen", after_full_sync))
        self.db = object()

    def names(self) -> list[str]:
        return [call[0] for call in self.calls]


def sync(col, **options):
    return run_sync(col, CREDENTIALS, sleep=lambda _: None, **options)


class TestRunSync:
    def test_normal_sync_then_waits_for_media(self):
        col = FakeCollection(SyncOutput.NO_CHANGES, media_polls=3)
        report = sync(col)
        assert report.action == "synced"
        assert col.calls[0] == ("sync_collection", SECRET, "", False)
        assert col.names()[1] == "sync_media"
        # Polled until the media sync reported it was no longer active.
        assert col.names().count("media_status") == 4
        assert "full_upload_or_download" not in col.names()

    def test_uses_and_reports_a_new_endpoint(self):
        col = FakeCollection(SyncOutput.NO_CHANGES, new_endpoint="https://sync7.ankiweb.net/")
        report = sync(col)
        assert report.new_endpoint == "https://sync7.ankiweb.net/"
        assert ("sync_media", "https://sync7.ankiweb.net/") in col.calls

    def test_uses_the_stored_endpoint(self):
        col = FakeCollection(SyncOutput.NO_CHANGES)
        run_sync(col, SyncCredentials(SECRET, "https://sync3.ankiweb.net/"), sleep=lambda _: None)
        assert col.calls[0][2] == "https://sync3.ankiweb.net/"

    @pytest.mark.parametrize(
        "required, reason",
        [(SyncOutput.FULL_SYNC, "full_sync_conflict"), (SyncOutput.FULL_UPLOAD, "full_upload_required")],
    )
    def test_stops_without_changing_anything_when_a_full_sync_is_needed(self, required, reason):
        col = FakeCollection(required)
        with pytest.raises(SyncStopped) as stopped:
            sync(col, allow_initial_download=True)
        assert stopped.value.reason == reason
        assert col.names() == ["sync_collection"]

    def test_never_downloads_without_the_flag(self):
        col = FakeCollection(SyncOutput.FULL_DOWNLOAD, notes=0)
        with pytest.raises(SyncStopped) as stopped:
            sync(col)
        assert stopped.value.reason == "initial_download_not_allowed"
        assert col.names() == ["sync_collection"]

    def test_never_downloads_over_a_collection_with_notes(self):
        col = FakeCollection(SyncOutput.FULL_DOWNLOAD, notes=3)
        with pytest.raises(SyncStopped) as stopped:
            sync(col, allow_initial_download=True)
        assert stopped.value.reason == "local_not_empty"
        assert col.names() == ["sync_collection"]

    def test_downloads_into_an_empty_collection_when_allowed(self):
        col = FakeCollection(SyncOutput.FULL_DOWNLOAD, notes=0)
        report = sync(col, allow_initial_download=True)
        assert report.action == "downloaded"
        assert col.names()[:4] == ["sync_collection", "close_for_full_sync", "full_upload_or_download", "reopen"]
        assert ("full_upload_or_download", False, None) in col.calls  # a download, never an upload
        assert ("reopen", True) in col.calls
        assert "sync_media" in col.names()

    def test_reports_a_refused_key_as_a_stop(self):
        error = SyncError("auth failed", None, None, None, SyncErrorKind.AUTH)
        with pytest.raises(SyncStopped) as stopped:
            sync(FakeCollection(SyncOutput.NO_CHANGES, error=error))
        assert stopped.value.reason == "auth_failed"

    def test_lets_other_sync_errors_through(self):
        error = SyncError("server is busy", None, None, None, SyncErrorKind.OTHER)
        with pytest.raises(SyncError):
            sync(FakeCollection(SyncOutput.NO_CHANGES, error=error))


class TestWaitForMediaSync:
    def test_aborts_after_the_timeout(self):
        col = FakeCollection(SyncOutput.NO_CHANGES, media_polls=10**6)
        now = [0.0]

        def sleep(seconds):
            now[0] += seconds

        with pytest.raises(MediaSyncTimeout):
            wait_for_media_sync(col, 5, sleep=sleep, clock=lambda: now[0])
        assert col.names()[-1] == "abort_media_sync"

    def test_surfaces_a_failed_media_sync(self):
        class Failing(FakeCollection):
            def media_sync_status(self):
                raise RuntimeError("media sync failed")

        with pytest.raises(RuntimeError, match="media sync failed"):
            wait_for_media_sync(Failing(SyncOutput.NO_CHANGES), 5, sleep=lambda _: None)


class TestKeyFile:
    def test_round_trip_with_owner_only_permissions(self, tmp_path):
        path = tmp_path / "secrets" / "ankiweb.json"
        write_key_file(path, SyncCredentials(SECRET, "https://sync2.ankiweb.net/"), overwrite=False)
        assert os.stat(path).st_mode & 0o777 == 0o600
        assert read_key_file(path) == SyncCredentials(SECRET, "https://sync2.ankiweb.net/")

    def test_refuses_to_overwrite_unless_asked(self, tmp_path):
        path = tmp_path / "ankiweb.json"
        write_key_file(path, CREDENTIALS, overwrite=False)
        with pytest.raises(KeyFileError, match="already exists"):
            write_key_file(path, CREDENTIALS, overwrite=False)
        write_key_file(path, SyncCredentials("other-key"), overwrite=True)
        assert read_key_file(path).hkey == "other-key"

    def test_refuses_a_file_others_can_read(self, tmp_path):
        path = tmp_path / "ankiweb.json"
        write_key_file(path, CREDENTIALS, overwrite=False)
        os.chmod(path, 0o644)
        with pytest.raises(KeyFileError, match="chmod 600") as error:
            read_key_file(path)
        assert SECRET not in str(error.value)

    def test_refuses_missing_malformed_and_odd_files(self, tmp_path):
        with pytest.raises(KeyFileError, match="ankitalk login"):
            read_key_file(tmp_path / "missing.json")
        bad = tmp_path / "bad.json"
        bad.write_text("{not json")
        os.chmod(bad, 0o600)
        with pytest.raises(KeyFileError, match="not a valid key file"):
            read_key_file(bad)
        empty = tmp_path / "empty.json"
        empty.write_text(json.dumps({"hkey": " "}))
        os.chmod(empty, 0o600)
        with pytest.raises(KeyFileError, match="no sync key"):
            read_key_file(empty)
        target = tmp_path / "target.json"
        write_key_file(target, CREDENTIALS, overwrite=False)
        link = tmp_path / "link.json"
        link.symlink_to(target)
        with pytest.raises(KeyFileError, match="not a regular file"):
            read_key_file(link)

    @pytest.mark.parametrize("endpoint", ["http://sync.ankiweb.net/", "https://evil.example/", "https://ankiweb.net.evil.example/"])
    def test_refuses_an_endpoint_that_is_not_ankiweb(self, tmp_path, endpoint):
        with pytest.raises(KeyFileError, match="ankiweb.net"):
            write_key_file(tmp_path / "k.json", SyncCredentials(SECRET, endpoint), overwrite=False)

    def test_keeps_the_key_out_of_repr_and_scrubbed_text(self):
        assert SECRET not in repr(CREDENTIALS)
        assert scrub(f"error near {SECRET}!", CREDENTIALS) == "error near ***!"


class TestSyncCommand:
    def run(self, args: list[str]) -> tuple[int, dict]:
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            code = cli.main(args)
        return code, json.loads(buffer.getvalue())

    def args(self, tmp_path: Path, *extra: str) -> list[str]:
        return [
            "sync",
            "--collection", str(tmp_path / "collection.anki2"),
            "--key-file", str(tmp_path / "ankiweb.json"),
            "--backup-dir", str(tmp_path / "backups"),
            *extra,
        ]

    def test_backs_up_then_syncs_and_never_prints_the_key(self, tmp_path, col, monkeypatch, caplog):
        col.close()
        write_key_file(tmp_path / "ankiweb.json", CREDENTIALS, overwrite=False)
        seen = {}

        def fake_run_sync(collection, credentials, **options):
            seen["backups"] = list((tmp_path / "backups").glob("*.colpkg"))
            seen["credentials"] = credentials
            raise RuntimeError(f"network failure while using {credentials.hkey}")

        monkeypatch.setattr(cli, "run_sync", fake_run_sync)
        caplog.set_level(logging.DEBUG)
        code, output = self.run(self.args(tmp_path))
        assert code == cli.EXIT_FAILED
        assert seen["backups"], "the backup must exist before the sync starts"
        assert seen["credentials"].hkey == SECRET
        assert SECRET not in json.dumps(output)
        assert "***" in output["error"]
        assert SECRET not in caplog.text

    def test_reports_a_stop_with_its_own_exit_code(self, tmp_path, col, monkeypatch):
        col.close()
        write_key_file(tmp_path / "ankiweb.json", CREDENTIALS, overwrite=False)

        def stopped(*_args, **_options):
            raise SyncStopped("full_sync_conflict", "Nothing was changed.")

        monkeypatch.setattr(cli, "run_sync", stopped)
        code, output = self.run(self.args(tmp_path))
        assert code == cli.EXIT_STOPPED
        assert output == {"status": "stopped", "reason": "full_sync_conflict", "message": "Nothing was changed."}

    def test_saves_a_new_endpoint_in_the_key_file(self, tmp_path, col, monkeypatch):
        col.close()
        key_file = tmp_path / "ankiweb.json"
        write_key_file(key_file, CREDENTIALS, overwrite=False)
        from ankitalk.sync import SyncReport

        monkeypatch.setattr(
            cli, "run_sync", lambda *_a, **_o: SyncReport("synced", "https://sync5.ankiweb.net/", None)
        )
        code, output = self.run(self.args(tmp_path))
        assert code == cli.EXIT_OK
        assert output["status"] == "synced"
        assert read_key_file(key_file) == SyncCredentials(SECRET, "https://sync5.ankiweb.net/")
        assert os.stat(key_file).st_mode & 0o777 == 0o600

    def test_refuses_an_unsafe_key_file_before_opening_the_collection(self, tmp_path):
        key_file = tmp_path / "ankiweb.json"
        key_file.write_text(json.dumps({"hkey": SECRET}))
        os.chmod(key_file, 0o644)
        code, output = self.run(self.args(tmp_path))
        assert code == cli.EXIT_BAD_INPUT
        assert SECRET not in json.dumps(output)
        assert not (tmp_path / "collection.anki2").exists()

    def test_does_not_create_a_collection_without_the_initial_download_flag(self, tmp_path):
        write_key_file(tmp_path / "ankiweb.json", CREDENTIALS, overwrite=False)
        code, output = self.run(self.args(tmp_path))
        assert code == cli.EXIT_BAD_INPUT
        assert "No collection" in output["error"]
