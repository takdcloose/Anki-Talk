"""The same cases as workers/mcp-server/test/expressions.test.ts, so both sides agree."""

import pytest

from ankitalk.expressions import clean_text, normalize_expression


def test_ignores_case_and_whitespace():
    assert normalize_expression("  Keep   ME\tposted ") == "keep me posted"


@pytest.mark.parametrize(
    "variant",
    ['"keep me posted."', "'Keep me posted!'", "keep me posted?!", "(keep me posted)", "“keep me posted”。"],
)
def test_ignores_quotes_and_trailing_punctuation(variant):
    assert normalize_expression(variant) == "keep me posted"


def test_treats_typographic_apostrophes_as_ascii():
    assert normalize_expression("It\u2019s up to you") == normalize_expression("it's up to you")


def test_treats_full_width_letters_as_ascii():
    assert normalize_expression("ｋｅｅｐ ｍｅ ｐｏｓｔｅｄ") == "keep me posted"


def test_keeps_punctuation_inside():
    assert normalize_expression("so far, so good.") == "so far, so good"
    assert normalize_expression("What's up?") == "what's up"


def test_clean_text_collapses_newlines():
    assert clean_text(" a\n\n b \t c ") == "a b c"
