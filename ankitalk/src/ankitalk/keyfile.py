"""The AnkiWeb sync key file.

The sync key lets anyone who holds it read and change the AnkiWeb collection,
so it lives in a file only its owner can read (mode 0600), and its value is
never printed, logged, or put into exception messages.
"""

from __future__ import annotations

import json
import os
import stat
import tempfile
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse


class KeyFileError(RuntimeError):
    """The key file is missing, unsafe, or malformed. The message never contains the key."""


@dataclass(frozen=True)
class SyncCredentials:
    hkey: str
    # The sync server AnkiWeb told us to use. None means the default.
    endpoint: str | None = None

    def __repr__(self) -> str:  # keep the key out of tracebacks and debug output
        return f"SyncCredentials(hkey=***, endpoint={self.endpoint!r})"


def _check_endpoint(endpoint: object) -> str | None:
    if endpoint is None or endpoint == "":
        return None
    if not isinstance(endpoint, str):
        raise KeyFileError("endpoint in the key file must be text.")
    parsed = urlparse(endpoint)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not (host == "ankiweb.net" or host.endswith(".ankiweb.net")):
        raise KeyFileError("endpoint in the key file must be an https://….ankiweb.net/ URL.")
    return endpoint


def read_key_file(path: Path) -> SyncCredentials:
    """Reads the key file, refusing one that other users could read or change."""
    data = _read_private_json(path, "ankitalk login")
    hkey = data.get("hkey")
    if not isinstance(hkey, str) or not hkey.strip():
        raise KeyFileError(f"{path} has no sync key.")
    return SyncCredentials(hkey=hkey.strip(), endpoint=_check_endpoint(data.get("endpoint")))


def _read_private_json(path: Path, create_with: str) -> dict:
    try:
        info = path.lstat()
    except FileNotFoundError:
        raise KeyFileError(f"No key file at {path}. Create it with `{create_with}`.") from None
    if not stat.S_ISREG(info.st_mode):
        raise KeyFileError(f"{path} is not a regular file.")
    if hasattr(os, "getuid") and info.st_uid != os.getuid():
        raise KeyFileError(f"{path} belongs to another user.")
    if info.st_mode & 0o077:
        raise KeyFileError(f"{path} can be read by other users. Run: chmod 600 {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise KeyFileError(f"{path} is not a valid key file.") from None
    if not isinstance(data, dict):
        raise KeyFileError(f"{path} is not a valid key file.")
    return data


def _write_private_json(path: Path, data: dict, *, overwrite: bool) -> None:
    if not overwrite and path.exists():
        raise KeyFileError(f"{path} already exists. Pass --force to replace it.")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    body = json.dumps(data).encode("utf-8")
    descriptor, temporary = tempfile.mkstemp(prefix=".ankitalk-key-", dir=path.parent)
    try:
        os.fchmod(descriptor, 0o600)
        os.write(descriptor, body)
        os.fsync(descriptor)
        os.close(descriptor)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.close(descriptor)
        except OSError:
            pass
        Path(temporary).unlink(missing_ok=True)
        raise


def write_key_file(path: Path, credentials: SyncCredentials, *, overwrite: bool) -> None:
    """Writes the key file with mode 0600, atomically. Refuses to overwrite unless asked."""
    _check_endpoint(credentials.endpoint)
    _write_private_json(path, {"hkey": credentials.hkey, "endpoint": credentials.endpoint}, overwrite=overwrite)


@dataclass(frozen=True)
class AccessToken:
    """A Cloudflare Access service token for the batch API."""

    client_id: str
    client_secret: str

    def __repr__(self) -> str:
        return f"AccessToken(client_id={self.client_id!r}, client_secret=***)"


def read_access_token(path: Path) -> AccessToken:
    data = _read_private_json(path, "ankitalk save-access-token")
    client_id, client_secret = data.get("client_id"), data.get("client_secret")
    if not isinstance(client_id, str) or not client_id.strip().endswith(".access"):
        raise KeyFileError(f"{path} has no valid client_id (it ends with .access).")
    if not isinstance(client_secret, str) or not client_secret.strip():
        raise KeyFileError(f"{path} has no client_secret.")
    return AccessToken(client_id.strip(), client_secret.strip())


def write_access_token(path: Path, token: AccessToken, *, overwrite: bool) -> None:
    _write_private_json(path, {"client_id": token.client_id, "client_secret": token.client_secret}, overwrite=overwrite)


def scrub(text: str, credentials: SyncCredentials | None) -> str:
    """Removes the sync key from text before it is printed."""
    if credentials and credentials.hkey:
        return text.replace(credentials.hkey, "***")
    return text
