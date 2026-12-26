#!/bin/bash
# Pushes the current project files into the installed app (~/Library/Application Support/Lights).
# Open Lights windows reload themselves (the page watches its own file); the server restarts only
# when server.py changed. Shows live in ~/Documents/LIGHTS Shows and are never touched.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="$HOME/Library/Application Support/Lights"
[ -d "$DEST" ] || { echo "Lights is not installed yet – open the DMG first"; exit 1; }
mkdir -p "$DEST/pixel"
restart=0
cmp -s server.py "$DEST/server.py" || restart=1
cp server.py index.html "$DEST/"
mkdir -p "$DEST/vdj"; cp vdj/*.xml "$DEST/vdj/"
cp pixel/index.html pixel/lights.html pixel/remote.html pixel/remote-icon.png pixel/app-icon-192.png pixel/app-icon-512.png pixel/lights.webmanifest pixel/sw.js pixel/scene.js pixel/wave.js pixel/demo.js "$DEST/pixel/"
cp -R pixel/scene "$DEST/pixel/"                  # textures and models of the "Szene" view
if [ "$restart" = 1 ]; then
  pid="$(lsof -ti tcp:8080 -sTCP:LISTEN 2>/dev/null || true)"     # the Lights server owns port 8080
  [ -n "$pid" ] && kill $pid 2>/dev/null || true
  sleep 1
  (cd "$DEST" && nohup /usr/bin/python3 -u server.py >> "$HOME/Library/Logs/Lights.log" 2>&1 &)
  echo "server restarted"
fi
echo "deployed to $DEST"
