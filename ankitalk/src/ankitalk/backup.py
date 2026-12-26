"""Collection backups, taken before anything changes the collection."""

from __future__ import annotations

import time
from pathlib import Path

from anki.collection import Collection


class BackupError(RuntimeError):
    """The backup could not be created, so nothing else may run."""


def backup_collection(col: Collection, backup_dir: Path) -> Path:
    """Writes a full backup (.colpkg) of the collection, and returns its path.

    Anki names backups by the second and prunes old ones by its own schedule,
    so the newest file written since this call started is the one returned.
    """
    backup_dir.mkdir(parents=True, exist_ok=True)
    started = time.time() - 2
    created = col.create_backup(backup_folder=str(backup_dir), force=True, wait_for_completion=True)
    recent = [path for path in backup_dir.glob("*.colpkg") if path.stat().st_mtime >= started]
    if not created or not recent:
        raise BackupError(f"No backup was written to {backup_dir}")
    return max(recent, key=lambda path: path.stat().st_mtime)
