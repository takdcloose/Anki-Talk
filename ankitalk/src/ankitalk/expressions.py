"""Comparison key for expressions.

Must behave exactly like normalizeExpression() in workers/shared/src/expressions.ts,
so that the card builder and the Workers agree on what counts as the same expression.
tests/test_expressions.py checks the same cases as the TypeScript tests.
"""

from __future__ import annotations

import re
import unicodedata

_QUOTES = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201a": "'",
        "\u201b": "'",
        "\u2032": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u201e": '"',
        "\u201f": '"',
        "\u2033": '"',
    }
)
_WHITESPACE = re.compile(r"\s+")
_LEADING = re.compile(r"^[\"'`(\[]+")
_TRAILING_QUOTES = re.compile(r"[\"'`)\]]+$")
_TRAILING_PUNCTUATION = re.compile(r"[.,!?;:\u3002\u3001\uff01\uff1f]+$")


def clean_text(value: str) -> str:
    """NFKC, ASCII quotes, and runs of whitespace collapsed to one space."""
    return _WHITESPACE.sub(" ", unicodedata.normalize("NFKC", value).translate(_QUOTES)).strip()


def normalize_expression(expression: str) -> str:
    """Case, surrounding quotes and trailing punctuation do not matter."""
    key = clean_text(expression).lower()
    while True:
        previous = key
        key = _LEADING.sub("", key)
        key = _TRAILING_QUOTES.sub("", key)
        key = _TRAILING_PUNCTUATION.sub("", key).strip()
        if key == previous:
            return key
