"""AnkiWeb sync that cannot overwrite the learning history.

Rules:
- Only normal (incremental) syncs run on their own.
- When AnkiWeb asks for a full sync, nothing is changed and the run stops,
  so the owner decides which side wins.
- A full upload is never made by this code.
- A full download only replaces a local collection that is empty, and only
  when the caller asks for it explicitly (first setup on the Muse VM).
- Media sync is awaited, so the job never ends while files are still uploading.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from anki.errors import SyncError, SyncErrorKind
from anki.sync import SyncAuth, SyncOutput

from .keyfile import SyncCredentials

DEFAULT_MEDIA_TIMEOUT_SECONDS = 900
_POLL_SECONDS = 1.0


class SyncStopped(Exception):
    """The sync stopped before changing anything, and needs the owner's decision.

    `reason` is one of:
    - full_sync_conflict: both sides changed in a way only a full sync can resolve.
    - full_upload_required: AnkiWeb is empty and wants this collection uploaded.
    - initial_download_not_allowed: AnkiWeb has data and this collection is empty; rerun with the flag.
    - local_not_empty: a full download was allowed but this collection is not empty.
    - auth_failed: AnkiWeb refused the sync key; run `ankitalk login` again.
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


class MediaSyncTimeout(RuntimeError):
    """The media sync did not finish in time and was aborted."""


class SyncCollection(Protocol):
    """The parts of anki.collection.Collection this module uses (so tests can fake it)."""

    def note_count(self) -> int: ...
    def card_count(self) -> int: ...
    def sync_collection(self, auth: SyncAuth, sync_media: bool) -> SyncOutput: ...
    def sync_media(self, auth: SyncAuth) -> None: ...
    def media_sync_status(self) -> Any: ...
    def abort_media_sync(self) -> None: ...
    def close_for_full_sync(self) -> None: ...
    def full_upload_or_download(self, *, auth: SyncAuth | None, server_usn: int | None, upload: bool) -> None: ...
    def reopen(self, after_full_sync: bool = False) -> None: ...


@dataclass(frozen=True)
class SyncReport:
    # "synced": a normal sync ran (it may have had nothing to send).
    # "downloaded": an empty local collection was replaced by the AnkiWeb collection.
    action: str
    new_endpoint: str | None
    server_message: str | None


def _auth(credentials: SyncCredentials) -> SyncAuth:
    if credentials.endpoint:
        return SyncAuth(hkey=credentials.hkey, endpoint=credentials.endpoint)
    return SyncAuth(hkey=credentials.hkey)


def _is_empty(col: SyncCollection) -> bool:
    return col.note_count() == 0 and col.card_count() == 0


def wait_for_media_sync(
    col: SyncCollection,
    timeout: float,
    *,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    """Waits until the media sync ends. media_sync_status() raises if the sync failed."""
    deadline = clock() + timeout
    while col.media_sync_status().active:
        if clock() >= deadline:
            col.abort_media_sync()
            raise MediaSyncTimeout(f"The media sync did not finish within {int(timeout)} seconds and was aborted.")
        sleep(_POLL_SECONDS)


def run_sync(
    col: SyncCollection,
    credentials: SyncCredentials,
    *,
    allow_initial_download: bool = False,
    media_timeout: float = DEFAULT_MEDIA_TIMEOUT_SECONDS,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> SyncReport:
    """Syncs the collection and its media under the rules in the module docstring."""
    auth = _auth(credentials)
    try:
        # Media is synced separately below, so its completion can be awaited.
        out = col.sync_collection(auth, False)
    except SyncError as error:
        if error.kind is SyncErrorKind.AUTH:
            raise SyncStopped("auth_failed", "AnkiWeb refused the sync key. Run `ankitalk login --force`.") from None
        raise

    new_endpoint = out.new_endpoint or None
    if new_endpoint:
        auth = SyncAuth(hkey=credentials.hkey, endpoint=new_endpoint)
    server_message = out.server_message or None

    if out.required == out.NO_CHANGES:
        action = "synced"
    elif out.required == out.FULL_DOWNLOAD:
        if not allow_initial_download:
            raise SyncStopped(
                "initial_download_not_allowed",
                "This collection is empty and AnkiWeb has data. Nothing was changed. "
                "To copy the AnkiWeb collection here, rerun with --allow-initial-download.",
            )
        if not _is_empty(col):
            raise SyncStopped(
                "local_not_empty",
                "AnkiWeb offered a full download, but this collection is not empty. Nothing was changed.",
            )
        col.close_for_full_sync()
        try:
            # server_usn=None: media is synced on its own afterwards.
            col.full_upload_or_download(auth=auth, server_usn=None, upload=False)
        finally:
            col.reopen(after_full_sync=True)
        action = "downloaded"
    elif out.required == out.FULL_UPLOAD:
        raise SyncStopped(
            "full_upload_required",
            "AnkiWeb wants this collection uploaded, replacing what is on AnkiWeb. "
            "This tool never uploads a full collection. Nothing was changed.",
        )
    else:
        raise SyncStopped(
            "full_sync_conflict",
            "AnkiWeb requires a full sync, which would overwrite one side. Nothing was changed. "
            "Resolve it in the Anki app (AnkiDroid or desktop), then run again.",
        )

    col.sync_media(auth)
    wait_for_media_sync(col, media_timeout, sleep=sleep, clock=clock)
    return SyncReport(action=action, new_endpoint=new_endpoint, server_message=server_message)
