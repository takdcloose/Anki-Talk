"""Speech for cards, made with the Muse VM's text-to-speech command.

The command comes from the settings (tts_command), so it can be changed
without touching code. Text goes in on stdin, never on the command line.
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable, Sequence
from pathlib import Path

TTS_TIMEOUT_SECONDS = 120
DEFAULT_TTS_COMMAND = ("/opt/hatch/bin/tts", "speak", "--language", "en")


class AudioError(RuntimeError):
    """Speech could not be made. The message says why."""


Runner = Callable[..., subprocess.CompletedProcess]


def synthesize(
    text: str,
    output: Path,
    command: Sequence[str] = DEFAULT_TTS_COMMAND,
    *,
    runner: Runner = subprocess.run,
) -> Path:
    """Writes `text` as speech to `output` (MP3) and checks the result."""
    if not text.strip():
        raise AudioError("There is no text to read aloud.")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.unlink(missing_ok=True)
    try:
        result = runner(
            [*command, "--output", str(output), "--text-stdin"],
            input=text.encode("utf-8"),
            capture_output=True,
            timeout=TTS_TIMEOUT_SECONDS,
            check=False,
        )
    except FileNotFoundError:
        raise AudioError(f"The speech command was not found: {command[0]}") from None
    except subprocess.TimeoutExpired:
        raise AudioError(f"The speech command did not finish within {TTS_TIMEOUT_SECONDS} seconds.") from None
    if result.returncode != 0:
        detail = (result.stderr or b"").decode("utf-8", "replace").strip()[:300]
        raise AudioError(f"The speech command failed with exit code {result.returncode}: {detail}")
    if not output.is_file() or output.stat().st_size == 0:
        raise AudioError("The speech command did not write an audio file.")
    return output
