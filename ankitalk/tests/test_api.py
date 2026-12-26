from __future__ import annotations

import json
import socketserver
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from ankitalk.api import USER_AGENT, ApiError, BatchApi
from ankitalk.keyfile import AccessToken
from ankitalk.vocabulary import Export, VocabularyEntry

TOKEN = AccessToken("client-1.access", "secret-value-never-printed")


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def server_bind(self):
        # HTTPServer.server_bind looks up the host name, which can hang; it is not needed here.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class FakeBatchApi:
    """A local stand-in for the batch API that records requests and checks the token headers."""

    def __init__(self):
        self.requests: list[dict] = []
        self.responses: dict[tuple[str, str], tuple[int, object]] = {}
        # Paths whose next N requests are processed, then answered by closing the connection,
        # like the Muse VM's network path sometimes does.
        self.drop_responses: dict[str, int] = {}
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _handle(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                fake.requests.append(
                    {"method": self.command, "path": self.path, "body": body, "headers": dict(self.headers)}
                )
                if (
                    self.headers.get("CF-Access-Client-Id") != TOKEN.client_id
                    or self.headers.get("CF-Access-Client-Secret") != TOKEN.client_secret
                ):
                    status, payload = 403, {"error": "access_denied"}
                else:
                    key = (self.command, self.path.split("?")[0])
                    status, payload = fake.responses.get(key, (404, {"error": "not_found"}))
                    if callable(payload):
                        payload = payload(body)
                        if isinstance(payload, tuple):
                            status, payload = payload
                data = json.dumps(payload).encode()
                path_only = self.path.split("?")[0]
                if fake.drop_responses.get(path_only, 0) > 0:
                    fake.drop_responses[path_only] -= 1
                    self.close_connection = True
                    return
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = _handle
            do_POST = _handle

        self.server = _Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def server():
    fake = FakeBatchApi()
    yield fake
    fake.close()


def client(url: str, token: AccessToken = TOKEN, sleeps: list | None = None) -> BatchApi:
    """A client that retries without actually waiting."""
    return BatchApi(url, token, sleep=(sleeps.append if sleeps is not None else (lambda _: None)))


def export(*items: tuple[str, bool]) -> Export:
    return Export(entries=[VocabularyEntry(text, text.lower(), flag) for text, flag in items], skipped=0)


def test_sends_the_token_and_its_own_user_agent(server):
    server.responses[("POST", "/v1/reservations")] = (201, {"status": "reserved"})
    result = client(server.url).reserve("keep me posted", context="Please keep me posted.")
    assert result == {"status": "reserved"}
    request = server.requests[0]
    assert request["headers"]["User-Agent"] == USER_AGENT
    assert request["body"] == {"expression": "keep me posted", "context": "Please keep me posted."}


def test_reports_refusals_without_the_secret(server):
    api = client(server.url, AccessToken("other.access", "wrong"))
    with pytest.raises(ApiError) as error:
        api.pending()
    assert error.value.status == 403
    assert "Access service token" in str(error.value)
    assert "wrong" not in str(error.value) and TOKEN.client_secret not in str(error.value)
    assert TOKEN.client_secret not in repr(TOKEN)


def test_reports_server_errors_with_their_message(server):
    server.responses[("POST", "/v1/reservations")] = (400, {"error": "invalid_reservation", "message": "expression is empty."})
    with pytest.raises(ApiError, match="expression is empty") as error:
        client(server.url).reserve("")
    assert error.value.code == "invalid_reservation"


def test_reports_an_unreachable_server_after_retrying():
    sleeps: list = []
    with pytest.raises(ApiError, match="could not reach"):
        client("http://127.0.0.1:9", sleeps=sleeps).pending()
    assert sleeps == [2, 5, 10]


def test_retries_when_the_connection_drops_without_a_response(server):
    server.responses[("GET", "/v1/reservations/pending")] = (200, {"total": 0, "reservations": []})
    server.drop_responses["/v1/reservations/pending"] = 2
    sleeps: list = []
    assert client(server.url, sleeps=sleeps).pending() == {"total": 0, "reservations": []}
    assert len(sleeps) == 2
    assert len(server.requests) == 3


def test_retries_a_brief_server_error_but_not_a_refusal(server):
    server.responses[("GET", "/v1/vocabulary")] = (503, {"error": "busy"})
    sleeps: list = []
    with pytest.raises(ApiError, match="HTTP 503"):
        client(server.url, sleeps=sleeps).vocabulary_meta()
    assert len(server.requests) == 4
    server.requests.clear()
    server.responses[("POST", "/v1/reservations")] = (400, {"error": "invalid_reservation"})
    with pytest.raises(ApiError):
        client(server.url).reserve("")
    assert len(server.requests) == 1


def test_reports_results(server):
    server.responses[("POST", "/v1/reservations/7/result")] = (200, lambda body: {"echo": body})
    api = client(server.url)
    assert api.report_done(7) == {"echo": {"outcome": "done"}}
    assert api.report_failed(7, "x" * 900)["echo"]["error"] == "x" * 500


def test_uploads_the_vocabulary_in_chunks_and_commits_with_the_count(server, monkeypatch):
    monkeypatch.setattr("ankitalk.api.CHUNK_SIZE", 2)
    upload_id = "123e4567-e89b-12d3-a456-426614174000"
    server.responses[("GET", "/v1/vocabulary")] = (200, {"count": 0, "contentHash": None})
    server.responses[("POST", "/v1/vocabulary/uploads")] = (201, {"upload_id": upload_id})
    staged = iter([2, 2])  # the server merged two spellings of one expression
    server.responses[("POST", f"/v1/vocabulary/uploads/{upload_id}/entries")] = (
        200,
        lambda body: {"accepted": len(body["expressions"]), "skipped": 0, "staged": next(staged)},
    )
    server.responses[("POST", f"/v1/vocabulary/uploads/{upload_id}/commit")] = (200, {"count": 2})

    data = export(("keep me posted", True), ("call it a day", False), ("break the ice", True))
    result = client(server.url).upload_vocabulary(data)
    assert result == {"status": "uploaded", "count": 2, "conversation": 2, "skipped_by_server": 0}

    chunks = [r["body"]["expressions"] for r in server.requests if r["path"].endswith("/entries")]
    assert chunks == [
        [{"expression": "keep me posted", "conversation": True}, {"expression": "call it a day", "conversation": False}],
        [{"expression": "break the ice", "conversation": True}],
    ]
    commit = next(r for r in server.requests if r["path"].endswith("/commit"))
    # Committed with the server's own count of distinct entries.
    assert commit["body"] == {"expected_count": 2, "content_hash": data.content_hash()}


def test_treats_a_commit_whose_answer_was_lost_as_done(server):
    upload_id = "123e4567-e89b-12d3-a456-426614174000"
    commit_path = f"/v1/vocabulary/uploads/{upload_id}/commit"
    data = export(("keep me posted", True))
    meta = {"count": 0, "contentHash": None}

    def commit(body):
        if meta["contentHash"] is None:  # the first attempt commits
            meta.update(count=1, contentHash=body["content_hash"])
            return {"count": 1}
        return 404, {"error": "invalid_vocabulary", "message": "No such upload."}  # the upload is gone

    server.responses[("GET", "/v1/vocabulary")] = (200, lambda body: dict(meta))
    server.responses[("POST", "/v1/vocabulary/uploads")] = (201, {"upload_id": upload_id})
    server.responses[("POST", f"/v1/vocabulary/uploads/{upload_id}/entries")] = (200, {"accepted": 1, "skipped": 0, "staged": 1})
    server.responses[("POST", commit_path)] = (200, commit)
    server.drop_responses[commit_path] = 1  # the first commit's answer is lost

    assert client(server.url).upload_vocabulary(data)["status"] == "uploaded"
    assert [r["path"] for r in server.requests].count(commit_path) == 2


def test_does_not_hide_a_real_missing_upload(server):
    upload_id = "123e4567-e89b-12d3-a456-426614174000"
    server.responses[("GET", "/v1/vocabulary")] = (200, {"count": 0, "contentHash": None})
    server.responses[("POST", "/v1/vocabulary/uploads")] = (201, {"upload_id": upload_id})
    server.responses[("POST", f"/v1/vocabulary/uploads/{upload_id}/entries")] = (200, {"accepted": 1, "skipped": 0, "staged": 1})
    server.responses[("POST", f"/v1/vocabulary/uploads/{upload_id}/commit")] = (404, {"error": "invalid_vocabulary"})
    with pytest.raises(ApiError, match="HTTP 404"):
        client(server.url).upload_vocabulary(export(("keep me posted", True)))


def test_skips_an_unchanged_vocabulary(server):
    data = export(("keep me posted", True))
    server.responses[("GET", "/v1/vocabulary")] = (200, {"count": 1, "contentHash": data.content_hash()})
    assert client(server.url).upload_vocabulary(data) == {"status": "unchanged", "count": 1}
    assert [r["path"] for r in server.requests] == ["/v1/vocabulary"]
