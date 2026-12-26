from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

import pytest
from anki.collection import Collection


def png_bytes(width: int = 40, height: int = 30, color: tuple[int, int, int] = (90, 140, 220)) -> bytes:
    """A real, valid PNG (solid colour), made without extra libraries."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    row = b"\x00" + bytes(color) * width
    raw = row * height
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def mp3_bytes(seed: int = 0) -> bytes:
    """Bytes that start like an MPEG audio frame. Enough for the content check, not playable."""
    return b"\xff\xfb\x90\x64" + bytes([seed % 256]) * 400


@pytest.fixture
def col(tmp_path: Path):
    collection = Collection(str(tmp_path / "collection.anki2"))
    yield collection
    collection.close()


@pytest.fixture
def media_dir(tmp_path: Path) -> Path:
    directory = tmp_path / "job"
    directory.mkdir()
    (directory / "image.png").write_bytes(png_bytes())
    (directory / "sentence.mp3").write_bytes(mp3_bytes(1))
    (directory / "expression.mp3").write_bytes(mp3_bytes(2))
    return directory


@pytest.fixture
def spec_dict() -> dict:
    return {
        "reservation_id": 12,
        "sentence": "Please <mark>keep me posted</mark> on the delivery time.",
        "meaning_en": "To keep someone updated about something.",
        "meaning_ja": "随時知らせる、進捗を教えてもらう",
        "translation_ja": "配達時間について随時知らせてください。",
        "ipa": "/kiːp miː ˈpoʊstɪd/",
        "part_of_speech": "Phrase",
        "synonyms": "keep me updated, let me know",
        "image": "image.png",
        "sentence_audio": "sentence.mp3",
        "expression_audio": "expression.mp3",
    }


@pytest.fixture
def spec_file(media_dir: Path, spec_dict: dict) -> Path:
    path = media_dir / "card.json"
    path.write_text(json.dumps(spec_dict, ensure_ascii=False), encoding="utf-8")
    return path
