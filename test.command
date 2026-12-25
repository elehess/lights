#!/bin/bash
# Lights-Testversion: http://localhost:8090 – eigene Kopie der Shows, das installierte Lights bleibt unberührt.
cd "$(dirname "$0")" || exit 1
T="$PWD/.test"; mkdir -p "$T/Shows"
[ -f "$T/Shows/shows.json" ] || cp "$HOME/Documents/LIGHTS Shows/shows.json" "$T/Shows/" 2>/dev/null
[ -f "$T/settings.json" ] || python3 - "$T/settings.json" <<'PY'
import json, os, sys
try: lib = json.load(open(os.path.expanduser("~/Library/Application Support/Lights/settings.json"))).get("library")
except Exception: lib = None
json.dump({"library": lib} if lib else {}, open(sys.argv[1], "w"))
PY
PORT=8090 LIGHTS_TEST_DIR="$T" exec python3 server.py
