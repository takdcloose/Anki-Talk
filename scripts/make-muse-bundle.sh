#!/bin/bash
# npm run bundle
#
# Builds dist/anki-talk-muse.zip: the ankitalk package and the Muse instructions,
# to attach to a Muse chat. The api_url in ankitalk/config.example.json is filled
# from deploy.config.json. The ZIP contains no secrets, collections or virtual environments.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist/anki-talk-muse.zip"
mkdir -p "$root/dist"
rm -f "$out"

cd "$root"
python3 - "$out" <<'PY'
import json
import re
import sys
import zipfile
from pathlib import Path

out = Path(sys.argv[1])
try:
    deploy = json.loads(Path("deploy.config.json").read_text(encoding="utf-8"))
except FileNotFoundError:
    sys.exit("Error: no deploy.config.json. Run `npm run init -- --subdomain <your workers.dev subdomain>` first.")
subdomain = deploy.get("workers_subdomain", "")
if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", subdomain):
    sys.exit("Error: workers_subdomain in deploy.config.json is not a valid subdomain.")

example = Path("ankitalk/config.example.json")
filled = example.read_text(encoding="utf-8").replace("SUBDOMAIN-NOT-SET", subdomain)
if "NOT-SET" in filled:
    sys.exit("Error: ankitalk/config.example.json has a placeholder this script does not know.")

skip_dirs = {".venv", "__pycache__", ".pytest_cache", "build", "dist"}
skip_suffixes = {".pyc", ".anki2", ".colpkg", ".apkg"}
files = []
for top in ("ankitalk", "muse"):
    for path in sorted(Path(top).rglob("*")):
        if not path.is_file():
            continue
        if any(part in skip_dirs or part.endswith(".egg-info") for part in path.parts):
            continue
        if path.suffix in skip_suffixes or path.name.startswith(".") or "secret" in path.name.lower():
            continue
        files.append(path)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as bundle:
    for path in files:
        target = Path("anki-talk") / path
        if path == example:
            bundle.writestr(str(target), filled)
        else:
            bundle.write(path, target)
print(f"{out} ({len(files)} files, api_url for {subdomain})")
PY
