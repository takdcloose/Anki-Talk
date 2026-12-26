"""Client for the batch API (workers/batch-api), used from the Muse VM.

Every request carries the Cloudflare Access service token headers, and a
User-Agent of its own: workers.dev refuses some default library user agents.
"""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Iterable
from typing import Any

from . import __version__
from .keyfile import AccessToken
from .vocabulary import Export

USER_AGENT = f"anki-talk-batch/{__version__}"
TIMEOUT_SECONDS = 30
# Small enough that one request stays well inside the Workers Free plan CPU limit (10 ms).
CHUNK_SIZE = 100
# The network path from the Muse VM sometimes drops a response, so every request is
# retried a few times. Each request is safe to repeat (see the notes on each method).
RETRY_DELAYS_SECONDS = (2, 5, 10)
_RETRY_STATUSES = {429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527}


class ApiError(RuntimeError):
    """The batch API refused a request or could not be reached. Never includes the token."""

    def __init__(self, message: str, status: int | None = None, code: str | None = None, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable


class BatchApi:
    def __init__(
        self,
        base_url: str,
        token: AccessToken,
        *,
        opener: urllib.request.OpenerDirector | None = None,
        retry_delays: Iterable[float] = RETRY_DELAYS_SECONDS,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token
        self._opener = opener or urllib.request.build_opener(_NoRedirect)
        self._retry_delays = tuple(retry_delays)
        self._sleep = sleep
        # Set when the last call needed more than one attempt (its first answer may have been lost).
        self.last_call_retried = False

    def _request(self, method: str, path: str, body: Any = None) -> Any:
        """Sends a request, retrying when the connection drops or the server is briefly unavailable."""
        self.last_call_retried = False
        for attempt, delay in enumerate((*self._retry_delays, None)):
            try:
                return self._request_once(method, path, body)
            except ApiError as error:
                if not error.retryable or delay is None:
                    raise
                self.last_call_retried = True
                self._sleep(delay)
        raise AssertionError("unreachable")  # pragma: no cover

    def _request_once(self, method: str, path: str, body: Any) -> Any:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(f"{self.base_url}{path}", data=data, method=method)
        request.add_header("User-Agent", USER_AGENT)
        request.add_header("Accept", "application/json")
        request.add_header("CF-Access-Client-Id", self._token.client_id)
        request.add_header("CF-Access-Client-Secret", self._token.client_secret)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with self._opener.open(request, timeout=TIMEOUT_SECONDS) as response:
                text = response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raise _http_error(method, path, error) from None
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError) as error:
            reason = getattr(error, "reason", error)
            raise ApiError(f"{method} {path} could not reach the batch API: {reason}", retryable=True) from None
        try:
            return json.loads(text)
        except ValueError:
            raise ApiError(f"{method} {path} returned something that is not JSON.") from None

    # Reservations

    def reserve(self, expression: str, context: str | None = None, note: str | None = None) -> dict:
        """Repeating it is safe: a second try reports the first one as a pending duplicate."""
        body: dict[str, Any] = {"expression": expression}
        if context:
            body["context"] = context
        if note:
            body["note"] = note
        return self._request("POST", "/v1/reservations", body)

    def pending(self, limit: int = 500) -> dict:
        return self._request("GET", f"/v1/reservations/pending?limit={int(limit)}")

    def report_done(self, reservation_id: int) -> dict:
        """Repeating it is safe: the API accepts done more than once."""
        return self._request("POST", f"/v1/reservations/{int(reservation_id)}/result", {"outcome": "done"})

    def report_failed(self, reservation_id: int, error: str) -> dict:
        """A repeat after a lost answer counts one extra failed attempt, which is harmless."""
        return self._request(
            "POST", f"/v1/reservations/{int(reservation_id)}/result", {"outcome": "failed", "error": error[:500]}
        )

    # Vocabulary

    def vocabulary_meta(self) -> dict:
        return self._request("GET", "/v1/vocabulary")

    def upload_vocabulary(self, export: Export, *, force: bool = False) -> dict:
        """Replaces the vocabulary, unless it is unchanged since the last upload."""
        content_hash = export.content_hash()
        if not force and self.vocabulary_meta().get("contentHash") == content_hash:
            return {"status": "unchanged", "count": len(export.entries)}
        upload_id = self._request("POST", "/v1/vocabulary/uploads")["upload_id"]
        items = [{"expression": entry.expression, "conversation": entry.conversation} for entry in export.entries]
        staged = 0
        skipped = 0
        chunks_sent = 0
        for chunk in _chunks(items, CHUNK_SIZE):
            result = self._request("POST", f"/v1/vocabulary/uploads/{upload_id}/entries", {"expressions": chunk})
            chunks_sent += 1
            skipped += int(result.get("skipped", 0))
            # The server counts distinct entries with its own rules; commit with its number.
            staged = int(result.get("staged", staged + int(result.get("accepted", 0))))
        if chunks_sent != len(list(_chunks(items, CHUNK_SIZE))):
            raise ApiError("Not every chunk of the vocabulary was sent; nothing was committed.")
        try:
            meta = self._request(
                "POST",
                f"/v1/vocabulary/uploads/{upload_id}/commit",
                {"expected_count": staged, "content_hash": content_hash},
            )
        except ApiError as error:
            # A retried commit finds its upload gone if the first attempt succeeded but its answer was lost.
            if not (error.status == 404 and self.last_call_retried):
                raise
            meta = self.vocabulary_meta()
            if meta.get("contentHash") != content_hash:
                raise
        return {
            "status": "uploaded",
            "count": meta.get("count"),
            "conversation": export.conversation_count,
            "skipped_by_server": skipped,
        }


def _chunks(items: list, size: int) -> Iterable[list]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


def _http_error(method: str, path: str, error: urllib.error.HTTPError) -> ApiError:
    code = None
    message = ""
    try:
        body = json.loads(error.read().decode("utf-8"))
        code = body.get("error")
        message = body.get("message") or ""
    except (ValueError, AttributeError, OSError):
        pass
    hint = ""
    if error.code in (401, 403) and code in (None, "access_denied"):
        hint = " Check the Access service token file."
    if error.code == 302 or error.code == 301:
        hint = " Cloudflare Access redirected to a login page: the service token was not accepted."
    detail = f": {message}" if message else ""
    return ApiError(
        f"{method} {path} failed with HTTP {error.code} ({code or 'no error code'}){detail}.{hint}",
        error.code,
        code,
        retryable=error.code in _RETRY_STATUSES,
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect means Access wants a browser login; never follow it with the token attached."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None
