from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from ankitalk import cards, notetype as nt
from ankitalk.cards import CardSpecError, add_card, parse_card_spec
from ankitalk.cli import EXIT_BAD_INPUT, EXIT_OK, main

from .conftest import mp3_bytes, png_bytes


def parse(spec_dict: dict, media_dir: Path, **changes):
    raw = copy.deepcopy(spec_dict)
    for key, value in changes.items():
        if value is None:
            raw.pop(key, None)
        else:
            raw[key] = value
    return parse_card_spec(raw, media_dir)


class TestParseCardSpec:
    def test_reads_a_valid_spec(self, spec_dict, media_dir):
        spec = parse(spec_dict, media_dir)
        assert spec.reservation_id == 12
        assert spec.expression == "keep me posted"
        assert spec.normalized == "keep me posted"
        assert spec.sentence_html == "Please <mark>keep me posted</mark> on the delivery time."
        assert spec.texts[nt.FIELD_MEANING_JA] == "随時知らせる、進捗を教えてもらう"
        assert spec.texts[nt.FIELD_WORD_PARTS] == ""
        assert spec.image.extension == "png"
        assert spec.sentence_audio.path == media_dir / "sentence.mp3"

    def test_escapes_markup_in_the_sentence_except_the_mark(self, spec_dict, media_dir):
        spec = parse(spec_dict, media_dir, sentence='Say <b>"hi"</b> & <mark>break the ice</mark> <script>x</script>')
        assert spec.sentence_html == (
            "Say &lt;b&gt;&quot;hi&quot;&lt;/b&gt; &amp; <mark>break the ice</mark> &lt;script&gt;x&lt;/script&gt;"
        )
        assert spec.expression == "break the ice"

    @pytest.mark.parametrize(
        "sentence, message",
        [
            ("No highlight at all.", "exactly one <mark>"),
            ("<mark>one</mark> and <mark>two</mark>", "exactly one <mark>"),
            ("Open <mark>but never closed", "exactly one <mark>"),
            ("<mark>keep</mark> and <mark>dangling", "not closed"),
            ("<mark>覚えて</mark> と言った", "English expression"),
            ("<mark>   </mark> blank", "English expression"),
        ],
    )
    def test_requires_one_english_mark(self, spec_dict, media_dir, sentence, message):
        with pytest.raises(CardSpecError, match=message):
            parse(spec_dict, media_dir, sentence=sentence)

    @pytest.mark.parametrize("key", ["sentence", "meaning_en", "meaning_ja", "translation_ja", "synonyms"])
    def test_requires_the_main_texts(self, spec_dict, media_dir, key):
        with pytest.raises(CardSpecError, match=key):
            parse(spec_dict, media_dir, **{key: None})
        with pytest.raises(CardSpecError, match=key):
            parse(spec_dict, media_dir, **{key: "   "})

    def test_rejects_control_characters_and_long_text(self, spec_dict, media_dir):
        with pytest.raises(CardSpecError, match="control characters"):
            parse(spec_dict, media_dir, meaning_en="bad\x00text")
        with pytest.raises(CardSpecError, match="too long"):
            parse(spec_dict, media_dir, meaning_en="a" * 601)
        with pytest.raises(CardSpecError, match="must be text"):
            parse(spec_dict, media_dir, synonyms=["a", "b"])

    @pytest.mark.parametrize("value", [0, -3, "12", True, 1.5])
    def test_rejects_a_bad_reservation_id(self, spec_dict, media_dir, value):
        with pytest.raises(CardSpecError, match="reservation_id"):
            parse(spec_dict, media_dir, reservation_id=value)

    def test_allows_a_card_without_a_reservation(self, spec_dict, media_dir):
        assert parse(spec_dict, media_dir, reservation_id=None).reservation_id is None

    @pytest.mark.parametrize("key", ["image", "sentence_audio", "expression_audio"])
    def test_requires_each_media_file(self, spec_dict, media_dir, key):
        with pytest.raises(CardSpecError, match=key):
            parse(spec_dict, media_dir, **{key: None})
        with pytest.raises(CardSpecError, match="file not found"):
            parse(spec_dict, media_dir, **{key: "missing.bin"})

    def test_checks_media_content_not_the_file_name(self, spec_dict, media_dir):
        (media_dir / "fake.png").write_bytes(b"<html>not an image</html>")
        with pytest.raises(CardSpecError, match="not a PNG, JPEG or WebP"):
            parse(spec_dict, media_dir, image="fake.png")
        (media_dir / "fake.mp3").write_bytes(png_bytes())
        with pytest.raises(CardSpecError, match="not an MP3"):
            parse(spec_dict, media_dir, sentence_audio="fake.mp3")
        (media_dir / "empty.mp3").write_bytes(b"")
        with pytest.raises(CardSpecError, match="between 1 byte"):
            parse(spec_dict, media_dir, expression_audio="empty.mp3")

    def test_accepts_webp_and_jpeg_images(self, spec_dict, media_dir):
        (media_dir / "image.webp").write_bytes(b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 40)
        (media_dir / "image.jpg").write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 40)
        assert parse(spec_dict, media_dir, image="image.webp").image.extension == "webp"
        assert parse(spec_dict, media_dir, image="image.jpg").image.extension == "jpg"

    def test_rejects_oversized_media(self, spec_dict, media_dir):
        (media_dir / "huge.mp3").write_bytes(mp3_bytes() + b"\x00" * cards.MAX_AUDIO_BYTES)
        with pytest.raises(CardSpecError, match="between 1 byte"):
            parse(spec_dict, media_dir, sentence_audio="huge.mp3")


class TestAddCard:
    def test_adds_a_note_with_every_field_and_its_media(self, col, spec_dict, media_dir):
        result = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        assert result.created
        note = col.get_note(result.note_id)
        assert note.note_type()["name"] == nt.NOTETYPE_NAME
        assert note[nt.FIELD_SENTENCE] == "Please <mark>keep me posted</mark> on the delivery time."
        assert note[nt.FIELD_MEANING_EN] == "To keep someone updated about something."
        assert note[nt.FIELD_IPA] == "/kiːp miː ˈpoʊstɪd/"
        assert set(note.tags) == {"ankitalk", "ankitalk::reservation-12"}
        assert col.decks.name(note.cards()[0].did) == "anki-talk"

        media = Path(col.media.dir())
        image = note[nt.FIELD_VISUAL].removeprefix('<img src="').removesuffix('">')
        sentence_audio = note[nt.FIELD_SENTENCE_AUDIO].removeprefix("[sound:").removesuffix("]")
        expression_audio = note[nt.FIELD_EXPRESSION_AUDIO].removeprefix("[sound:").removesuffix("]")
        assert image.startswith("ankitalk-") and image.endswith(".png")
        assert (media / image).read_bytes() == (media_dir / "image.png").read_bytes()
        assert (media / sentence_audio).read_bytes() == (media_dir / "sentence.mp3").read_bytes()
        assert (media / expression_audio).read_bytes() == (media_dir / "expression.mp3").read_bytes()
        assert sentence_audio != expression_audio

    def test_escapes_text_fields(self, col, spec_dict, media_dir):
        result = add_card(col, parse(spec_dict, media_dir, synonyms='<img src=x onerror="alert(1)">'), "anki-talk")
        assert col.get_note(result.note_id)[nt.FIELD_SYNONYMS] == "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"

    def test_puts_each_synonym_on_its_own_line(self, col, spec_dict, media_dir):
        synonyms = "keep me updated（ほぼ同じ） / keep me in the loop / and/or <b>"
        result = add_card(col, parse(spec_dict, media_dir, synonyms=synonyms), "anki-talk")
        assert col.get_note(result.note_id)[nt.FIELD_SYNONYMS] == (
            "keep me updated(ほぼ同じ)<br>keep me in the loop<br>and/or &lt;b&gt;"
        )

    def test_does_not_add_the_same_reservation_twice(self, col, spec_dict, media_dir):
        first = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        again = add_card(col, parse(spec_dict, media_dir, sentence="Please <mark>Keep me posted.</mark>"), "anki-talk")
        assert again == cards.AddResult(note_id=first.note_id, created=False)
        assert col.note_count() == 1

    def test_does_not_add_the_same_expression_from_another_reservation(self, col, spec_dict, media_dir):
        first = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        again = add_card(
            col,
            parse(spec_dict, media_dir, reservation_id=99, sentence="Can you <mark>KEEP ME POSTED</mark>?"),
            "anki-talk",
        )
        assert again.note_id == first.note_id and not again.created
        assert col.note_count() == 1

    def test_adds_different_expressions(self, col, spec_dict, media_dir):
        add_card(col, parse(spec_dict, media_dir), "anki-talk")
        second = add_card(
            col, parse(spec_dict, media_dir, reservation_id=13, sentence="Let's <mark>call it a day</mark>."), "anki-talk"
        )
        assert second.created
        assert col.note_count() == 2

    def test_reuses_the_stored_file_for_identical_media(self, col, spec_dict, media_dir):
        first = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        second = add_card(
            col, parse(spec_dict, media_dir, reservation_id=13, sentence="Let's <mark>call it a day</mark>."), "anki-talk"
        )
        assert col.get_note(first.note_id)[nt.FIELD_VISUAL] == col.get_note(second.note_id)[nt.FIELD_VISUAL]

    def test_leaves_other_note_types_alone(self, col, spec_dict, media_dir):
        basic = col.models.by_name("Basic")
        note = col.new_note(basic)
        note["Front"] = "keep me posted"
        note["Back"] = "知らせて"
        col.add_note(note, col.decks.id("Default"))
        fields_before = [field["name"] for field in basic["flds"]]

        result = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        assert result.created
        assert [field["name"] for field in col.models.by_name("Basic")["flds"]] == fields_before
        assert col.get_note(note.id)["Front"] == "keep me posted"


class TestCli:
    def test_backs_up_then_adds(self, tmp_path, col, spec_file, capsys):
        collection = col.path
        col.close()
        backups = tmp_path / "backups"

        code = main(["add-card", "--collection", collection, "--spec", str(spec_file), "--backup-dir", str(backups)])
        output = json.loads(capsys.readouterr().out)
        assert code == EXIT_OK
        assert output["status"] == "added"
        assert output["reservation_id"] == 12
        assert Path(output["backup"]).is_file()
        assert Path(output["backup"]).parent == backups

        code = main(["add-card", "--collection", collection, "--spec", str(spec_file), "--backup-dir", str(backups)])
        output = json.loads(capsys.readouterr().out)
        assert code == EXIT_OK
        assert output["status"] == "exists"

        col.reopen()

    def test_reports_a_bad_spec_without_touching_the_collection(self, tmp_path, col, spec_file, capsys):
        collection = col.path
        col.close()
        spec_file.write_text(json.dumps({"sentence": "no mark"}), encoding="utf-8")
        backups = tmp_path / "backups"

        code = main(["add-card", "--collection", collection, "--spec", str(spec_file), "--backup-dir", str(backups)])
        output = json.loads(capsys.readouterr().out)
        assert code == EXIT_BAD_INPUT
        assert output["status"] == "invalid"
        assert not backups.exists()
        col.reopen()
        assert col.note_count() == 0

    def test_writes_a_preview(self, tmp_path, col, spec_dict, media_dir, capsys):
        result = add_card(col, parse(spec_dict, media_dir), "anki-talk")
        collection = col.path
        col.close()
        out = tmp_path / "preview"

        code = main(["preview", "--collection", collection, "--note-id", str(result.note_id), "--out", str(out)])
        assert code == EXIT_OK
        front = (out / "front.html").read_text(encoding="utf-8")
        back = (out / "back.html").read_text(encoding="utf-8")
        assert "<mark>keep me posted</mark>" in front
        assert front.count("<audio") == 2
        assert "随時知らせる" in back
        assert 'class="card nightMode night_mode"' in (out / "back-dark.html").read_text(encoding="utf-8")
        assert any(path.suffix == ".png" for path in out.iterdir())
        col.reopen()
