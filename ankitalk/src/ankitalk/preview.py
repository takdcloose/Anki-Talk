"""Renders a note's card as standalone HTML files, to check the design in a browser."""

from __future__ import annotations

import html
import re
import shutil
from pathlib import Path

from anki.collection import Collection
from anki.sound import SoundOrVideoTag

_PLAY = re.compile(r"\[anki:play:[qa]:(\d+)\]")
_IMG = re.compile(r'<img src="([^"]+)"')
# Close to how Anki and AnkiDroid draw a [sound:] tag.
_REPLAY_CSS = (
    ".replay-button{width:32px;height:32px;border-radius:50%;border:1px solid #c7c7cc;"
    "background:#f2f2f7;color:#1a1a1a;font-size:13px;padding:0;margin:0 4px;vertical-align:middle;cursor:pointer}"
    ".nightMode .replay-button{background:#3a3a3c;border-color:#48484a;color:#f2f2f7}"
)


def _page(title: str, body: str, css: str, night: bool) -> str:
    classes = "card nightMode night_mode" if night else "card"
    return (
        "<!doctype html>\n<html lang=\"ja\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        f"<title>{html.escape(title)}</title><style>body{{margin:0}}{_REPLAY_CSS}{css}</style></head>"
        f"<body class=\"{classes}\">{body}</body></html>\n"
    )


def _with_players(text: str, tags: list) -> tuple[str, list[str]]:
    files: list[str] = []

    def player(match: re.Match[str]) -> str:
        tag = tags[int(match.group(1))]
        if not isinstance(tag, SoundOrVideoTag):
            return ""
        files.append(tag.filename)
        # A small round button, like Anki's replay button, rather than the browser's wide player.
        return (
            '<button type="button" class="replay-button" aria-label="play" '
            "onclick=\"this.nextElementSibling.play()\">&#9654;</button>"
            f'<audio preload="none" src="{html.escape(tag.filename)}"></audio>'
        )

    return _PLAY.sub(player, text), files


def write_preview(col: Collection, note_id: int, out_dir: Path) -> list[Path]:
    """Writes front/back pages in light and dark mode, and copies the media they use."""
    out_dir.mkdir(parents=True, exist_ok=True)
    card = col.get_note(note_id).cards()[0]
    output = card.render_output(reload=True)
    front, front_media = _with_players(output.question_text, card.question_av_tags())
    back, back_media = _with_players(output.answer_text, card.answer_av_tags())

    media_dir = Path(col.media.dir())
    for name in {*front_media, *back_media, *_IMG.findall(front), *_IMG.findall(back)}:
        source = media_dir / name
        if source.is_file() and "/" not in name and not name.startswith("."):
            shutil.copyfile(source, out_dir / name)

    written = []
    for side, body in (("front", front), ("back", back)):
        for night in (False, True):
            path = out_dir / f"{side}{'-dark' if night else ''}.html"
            path.write_text(_page(f"{side} preview", body, output.css, night), encoding="utf-8")
            written.append(path)
    return written
