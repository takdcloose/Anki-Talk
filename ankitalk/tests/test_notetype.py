import pytest

from ankitalk import notetype as nt


def test_creates_the_note_type_with_the_expected_fields(col):
    created = nt.ensure_notetype(col)
    assert created["name"] == nt.NOTETYPE_NAME
    assert tuple(field["name"] for field in created["flds"]) == nt.FIELDS
    assert len(created["tmpls"]) == 1
    template = created["tmpls"][0]
    assert "{{センテンス}}" in template["qfmt"]
    assert "{{見出し音声}}" in template["qfmt"]
    assert "{{説明（日本語）}}" in template["afmt"]
    assert ".target-text" in created["css"]


def test_back_puts_each_audio_next_to_what_it_reads(col):
    back = nt.ensure_notetype(col)["tmpls"][0]["afmt"]
    heading_audio = back.index("{{見出し音声}}")
    pronunciation = back.index("{{発音}}")
    meaning = back.index("{{説明（日本語）}}")
    sentence = back.index("{{センテンス}}")
    sentence_audio = back.index("{{音声}}")
    assert heading_audio < pronunciation < meaning < sentence < sentence_audio
    # The sentence audio sits inside the sentence block, not in the pronunciation row.
    block = back[back.index('class="sentence sentence-back"') :]
    assert block.index("{{音声}}") < block.index("</div>")


def test_back_shows_synonyms_below_the_sentence_without_unfolding(col):
    back = nt.ensure_notetype(col)["tmpls"][0]["afmt"]
    synonyms = back.index("{{同義語}}")
    assert back.index("{{センテンス}}") < synonyms < back.index("<details")
    assert back.count("{{同義語}}") == 1


def test_templates_credit_the_original_design(col):
    created = nt.ensure_notetype(col)
    template = created["tmpls"][0]
    for text in (template["qfmt"], template["afmt"], created["css"]):
        assert "https://zenn.dev/sysys/articles/2f80749515cf21" in text
    # The credit is an HTML comment, so it never shows on a card.
    assert template["qfmt"].startswith("<!-- ") and template["afmt"].startswith("<!-- ")


def test_running_twice_creates_one_note_type(col):
    first = nt.ensure_notetype(col)
    second = nt.ensure_notetype(col)
    assert first["id"] == second["id"]
    assert [model.name for model in col.models.all_names_and_ids()].count(nt.NOTETYPE_NAME) == 1


def test_creating_the_note_type_is_not_a_schema_change(col):
    # A schema change would force a full sync with AnkiWeb.
    schema_before = col.db.scalar("select scm from col")
    nt.ensure_notetype(col)
    assert col.db.scalar("select scm from col") == schema_before


def test_refuses_to_touch_a_different_note_type_with_the_same_name(col):
    models = col.models
    other = models.new(nt.NOTETYPE_NAME)
    models.add_field(other, models.new_field("Front"))
    template = models.new_template("Card 1")
    template["qfmt"] = "{{Front}}"
    template["afmt"] = "{{Front}}"
    models.add_template(other, template)
    models.add(other)

    with pytest.raises(nt.NotetypeMismatchError):
        nt.ensure_notetype(col)
    unchanged = models.by_name(nt.NOTETYPE_NAME)
    assert [field["name"] for field in unchanged["flds"]] == ["Front"]
