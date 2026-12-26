from __future__ import annotations

import json
from pathlib import Path

import pytest

from ankitalk.cards import add_card, parse_card_spec
from ankitalk.config import ConfigError, load_config
from ankitalk.vocabulary import VocabularyConfigError, describe_collection, export_vocabulary, plain_text

from .helpers import add_basic, make_config, write_json


class TestPlainText:
    @pytest.mark.parametrize(
        "field, expected",
        [
            ("<b>keep</b> me <i>posted</i>", "keep me posted"),
            ("call it a day[sound:day.mp3]", "call it a day"),
            ('<img src="x.png">break the ice', "break the ice"),
            ("on&nbsp;the&nbsp;fence", "on the fence"),
            ("rock &amp; roll", "rock & roll"),
            ("{{c1::under the weather::sick}} today", "under the weather today"),
            ("line one<br>line two", "line one line two"),
            ("<div>a</div><div>b</div>", "a b"),
        ],
    )
    def test_strips_markup(self, field, expected):
        assert plain_text(field) == expected


class TestExport:
    def test_reads_the_first_field_and_marks_everything_for_conversation_by_default(self, tmp_path, col):
        add_basic(col, "keep me posted")
        add_basic(col, "<b>Call it a day</b>")
        export = export_vocabulary(col, make_config(tmp_path))
        assert [(entry.expression, entry.conversation) for entry in export.entries] == [
            ("Call it a day", True),
            ("keep me posted", True),
        ]

    def test_limits_conversation_to_chosen_decks_and_their_subdecks(self, tmp_path, col):
        add_basic(col, "keep me posted", deck="English::Phrases")
        add_basic(col, "call it a day", deck="English")
        add_basic(col, "photosynthesis", deck="Biology")
        export = export_vocabulary(col, make_config(tmp_path, conversation_decks=("English",)))
        flags = {entry.expression: entry.conversation for entry in export.entries}
        # Every note is uploaded, so reserving a known word is caught; only chosen decks go to Claude.
        assert flags == {"keep me posted": True, "call it a day": True, "photosynthesis": False}
        assert export.conversation_count == 2

    def test_does_not_match_a_deck_that_only_shares_a_prefix(self, tmp_path, col):
        add_basic(col, "keep me posted", deck="English Extra")
        add_basic(col, "call it a day", deck="English")
        flags = {e.expression: e.conversation for e in export_vocabulary(col, make_config(tmp_path, conversation_decks=("English",))).entries}
        assert flags == {"keep me posted": False, "call it a day": True}

    def test_refuses_a_deck_name_that_does_not_exist(self, tmp_path, col):
        add_basic(col, "keep me posted", deck="English")
        with pytest.raises(VocabularyConfigError, match="Englsh"):
            export_vocabulary(col, make_config(tmp_path, conversation_decks=("Englsh",)))

    def test_uses_the_configured_field(self, tmp_path, col):
        add_basic(col, "front side", back="the expression")
        export = export_vocabulary(col, make_config(tmp_path, expression_fields={"Basic": "Back"}))
        assert [entry.expression for entry in export.entries] == ["the expression"]
        with pytest.raises(VocabularyConfigError, match="no field"):
            export_vocabulary(col, make_config(tmp_path, expression_fields={"Basic": "Nope"}))
        with pytest.raises(VocabularyConfigError, match="does not exist"):
            export_vocabulary(col, make_config(tmp_path, expression_fields={"Nope": "Front"}))

    def test_reads_the_mark_of_its_own_cards(self, tmp_path, col, spec_dict, media_dir):
        add_card(col, parse_card_spec(spec_dict, media_dir), "anki-talk")
        export = export_vocabulary(col, make_config(tmp_path))
        assert [entry.expression for entry in export.entries] == ["keep me posted"]

    def test_merges_duplicates_and_keeps_the_conversation_flag(self, tmp_path, col):
        add_basic(col, "Keep me posted.", deck="Other")
        add_basic(col, "keep me posted", deck="English")
        export = export_vocabulary(col, make_config(tmp_path, conversation_decks=("English",)))
        assert len(export.entries) == 1
        assert export.entries[0].conversation is True

    def test_skips_empty_and_overlong_entries(self, tmp_path, col):
        add_basic(col, "<img src='only-a-picture.png'>")
        add_basic(col, "a" * 201)
        add_basic(col, "fine")
        export = export_vocabulary(col, make_config(tmp_path))
        assert [entry.expression for entry in export.entries] == ["fine"]
        assert export.skipped == 2

    def test_hash_changes_with_content_and_flags_only(self, tmp_path, col):
        add_basic(col, "keep me posted", deck="English")
        add_basic(col, "call it a day", deck="Other")
        everything = export_vocabulary(col, make_config(tmp_path)).content_hash()
        assert export_vocabulary(col, make_config(tmp_path)).content_hash() == everything
        chosen = export_vocabulary(col, make_config(tmp_path, conversation_decks=("English",))).content_hash()
        assert chosen != everything
        add_basic(col, "break the ice")
        assert export_vocabulary(col, make_config(tmp_path)).content_hash() != everything


class TestDescribe:
    def test_lists_decks_note_types_and_examples(self, tmp_path, col):
        add_basic(col, "keep me posted", deck="English")
        result = describe_collection(col, None)
        assert {"name": "English", "cards": 1} in result["decks"]
        basic = next(item for item in result["notetypes"] if item["name"] == "Basic")
        assert basic["notes"] == 1
        assert basic["expression_from"] == "Front"
        assert basic["examples"] == ["keep me posted"]


class TestConfig:
    def base(self) -> dict:
        return {
            "collection": "data/collection.anki2",
            "backup_dir": "data/backups",
            "ankiweb_key_file": "secrets/ankiweb.json",
            "access_token_file": "secrets/access-token.json",
            "api_url": "https://batch.example/",
        }

    def test_resolves_paths_against_the_file_and_fills_defaults(self, tmp_path):
        config = load_config(write_json(tmp_path / "ankitalk.json", self.base()))
        assert config.collection == tmp_path / "data" / "collection.anki2"
        assert config.api_url == "https://batch.example"
        assert config.new_card_deck == "anki-talk"
        assert config.conversation_decks is None
        assert config.tts_command[0] == "/opt/hatch/bin/tts"

    def test_reads_decks_and_fields(self, tmp_path):
        data = self.base() | {"conversation_decks": ["English", "Idioms"], "new_card_deck": "Talk", "expression_fields": {"Basic": "Back"}}
        config = load_config(write_json(tmp_path / "ankitalk.json", data))
        assert config.conversation_decks == ("English", "Idioms")
        assert config.new_card_deck == "Talk"
        assert config.expression_fields == {"Basic": "Back"}

    @pytest.mark.parametrize(
        "change, message",
        [
            ({"api_url": "http://batch.example"}, "api_url"),
            ({"api_url": "https://batch.example/v1"}, "api_url"),
            ({"conversation_decks": []}, "conversation_decks"),
            ({"conversation_decks": "English"}, "conversation_decks"),
            ({"new_card_deck": ""}, "new_card_deck"),
            ({"expression_fields": {"Basic": 3}}, "expression_fields"),
            ({"tts_command": "tts"}, "tts_command"),
            ({"collection": ""}, "collection"),
        ],
    )
    def test_rejects_bad_values(self, tmp_path, change, message):
        with pytest.raises(ConfigError, match=message):
            load_config(write_json(tmp_path / "ankitalk.json", self.base() | change))

    def test_the_example_file_has_a_placeholder_that_is_refused(self):
        example = Path(__file__).resolve().parents[1] / "config.example.json"
        data = json.loads(example.read_text())
        assert data["api_url"] == "https://anki-talk-batch-api.SUBDOMAIN-NOT-SET.workers.dev"
        assert data["conversation_decks"] is None
        with pytest.raises(ConfigError, match="placeholder"):
            load_config(example)

    def test_the_example_file_is_valid_once_filled(self, tmp_path):
        example = Path(__file__).resolve().parents[1] / "config.example.json"
        data = json.loads(example.read_text())
        data["api_url"] = data["api_url"].replace("SUBDOMAIN-NOT-SET", "example-sub")
        config = load_config(write_json(tmp_path / "ankitalk.json", data))
        assert config.api_url == "https://anki-talk-batch-api.example-sub.workers.dev"
