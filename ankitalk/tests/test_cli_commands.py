from __future__ import annotations

import io
import json
import os
from contextlib import redirect_stdout

import pytest
from anki.collection import Collection

from ankitalk import cli
from ankitalk.api import BatchApi
from ankitalk.keyfile import read_access_token

from .helpers import add_basic, write_json
from .test_api import TOKEN, FakeBatchApi


def run(args: list[str], stdin: str | None = None, monkeypatch=None) -> tuple[int, dict]:
    if stdin is not None:
        monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    buffer = io.StringIO()
    with redirect_stdout(buffer):
        code = cli.main(args)
    return code, json.loads(buffer.getvalue())


@pytest.fixture
def config_file(tmp_path):
    return write_json(
        tmp_path / "ankitalk.json",
        {
            "collection": "collection.anki2",
            "backup_dir": "backups",
            "ankiweb_key_file": "secrets/ankiweb.json",
            "access_token_file": "secrets/access-token.json",
            "api_url": "https://batch.example",
            "conversation_decks": ["English"],
        },
    )


@pytest.fixture
def server(monkeypatch):
    fake = FakeBatchApi()
    monkeypatch.setattr(cli, "_api", lambda config: BatchApi(fake.url, TOKEN))
    yield fake
    fake.close()


def test_reserve_reads_json_from_stdin_without_shell_quoting(config_file, server, monkeypatch):
    server.responses[("POST", "/v1/reservations")] = (201, lambda body: {"status": "reserved", "got": body})
    said = {"expression": 'say "cheese"', "context": "Everyone, say \"cheese\"! $HOME `ls`", "note": None}
    code, output = run(["reserve", "--config", str(config_file), "--stdin"], json.dumps(said), monkeypatch)
    assert code == cli.EXIT_OK
    assert output["got"] == {"expression": 'say "cheese"', "context": 'Everyone, say "cheese"! $HOME `ls`'}


@pytest.mark.parametrize("stdin", ["not json", "[]", '{"context": "x"}', '{"expression": "x", "note": 3}'])
def test_reserve_rejects_bad_stdin(config_file, server, monkeypatch, stdin):
    code, output = run(["reserve", "--config", str(config_file), "--stdin"], stdin, monkeypatch)
    assert code == cli.EXIT_BAD_INPUT
    assert server.requests == []


def test_reports_an_api_error_as_a_failure(config_file, server):
    code, output = run(["pending", "--config", str(config_file)])
    assert code == cli.EXIT_FAILED
    assert "HTTP 404" in output["error"]


def test_inspect_shows_decks_and_the_vocabulary_split(config_file, tmp_path):
    col = Collection(str(tmp_path / "collection.anki2"))
    add_basic(col, "keep me posted", deck="English")
    add_basic(col, "photosynthesis", deck="Biology")
    col.close()
    code, output = run(["inspect", "--config", str(config_file)])
    assert code == cli.EXIT_OK
    assert output["vocabulary"] == {
        "entries": 2,
        "for_conversation": 1,
        "skipped": 0,
        "conversation_decks": ["English"],
        "new_card_deck": "anki-talk",
    }
    assert {"name": "Biology", "cards": 1} in output["decks"]


def test_inspect_reports_a_misspelled_deck(tmp_path):
    Collection(str(tmp_path / "collection.anki2")).close()
    config = write_json(
        tmp_path / "c.json",
        {
            "collection": "collection.anki2",
            "backup_dir": "b",
            "ankiweb_key_file": "k",
            "access_token_file": "t",
            "api_url": "https://batch.example",
            "conversation_decks": ["Englsh"],
        },
    )
    code, output = run(["inspect", "--config", str(config)])
    assert code == cli.EXIT_BAD_INPUT
    assert "Englsh" in output["error"]


def test_save_access_token_writes_a_private_file(tmp_path, monkeypatch):
    monkeypatch.setattr("builtins.input", lambda prompt: "abc.access")
    monkeypatch.setattr("getpass.getpass", lambda prompt: "the-secret")
    path = tmp_path / "secrets" / "access-token.json"
    code, output = run(["save-access-token", "--file", str(path)])
    assert code == cli.EXIT_OK
    assert "the-secret" not in json.dumps(output)
    assert os.stat(path).st_mode & 0o777 == 0o600
    assert read_access_token(path).client_secret == "the-secret"
    code, _ = run(["save-access-token", "--file", str(path)])
    assert code == cli.EXIT_BAD_INPUT


def test_save_access_token_rejects_a_secret_in_the_id_field(tmp_path, monkeypatch):
    monkeypatch.setattr("builtins.input", lambda prompt: "not-a-client-id")
    monkeypatch.setattr("getpass.getpass", lambda prompt: "s")
    code, _ = run(["save-access-token", "--file", str(tmp_path / "t.json")])
    assert code == cli.EXIT_BAD_INPUT
    assert not (tmp_path / "t.json").exists()
