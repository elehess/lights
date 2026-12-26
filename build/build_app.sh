#!/bin/bash
# Builds dist/Lights.app and dist/Lights-<version>.dmg from this project.
#   ./build/build_app.sh 1.0.0
# The app carries the project files as payload. On launch it installs them to
# ~/Library/Application Support/Lights (only when the payload is newer), starts the
# light server in the background and opens Lights as its own Chrome app window.
set -euo pipefail
cd "$(dirname "$0")/.."
VER="${1:-1.0.0}"
OUT=dist; APP="$OUT/Lights.app"
rm -rf "$APP" "$OUT/dmg"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/payload/pixel"

# payload: everything the app needs, nothing else
cp server.py index.html update.json "$APP/Contents/Resources/payload/"
cp pixel/index.html pixel/lights.html pixel/remote.html pixel/remote-icon.png pixel/app-icon-192.png pixel/app-icon-512.png pixel/lights.webmanifest pixel/sw.js pixel/scene.js pixel/wave.js pixel/demo.js "$APP/Contents/Resources/payload/pixel/"
cp -R pixel/scene "$APP/Contents/Resources/payload/pixel/"                  # textures and models of the "Szene" view
cp -R vdj "$APP/Contents/Resources/payload/"
echo "$VER" > "$APP/Contents/Resources/payload/VERSION"
BUILD="$(date -u +%Y%m%d%H%M)"; echo "$BUILD" > "$APP/Contents/Resources/payload/BUILD"      # tells two builds of the same version apart
# the same files as an update package for the in-app updater
python3 build/manifest.py "$APP/Contents/Resources/payload" "$VER" "$BUILD"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Lights</string>
  <key>CFBundleDisplayName</key><string>Lights</string>
  <key>CFBundleIdentifier</key><string>local.lights.app</string>
  <key>CFBundleExecutable</key><string>Lights</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><true/>
  <key>NSDesktopFolderUsageDescription</key><string>Lights liest hier deine Songs, um sie abzuspielen.</string>
  <key>NSDocumentsFolderUsageDescription</key><string>Lights liest hier deine Songs, um sie abzuspielen.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>Lights liest hier deine Songs, um sie abzuspielen.</string>
  <key>NSRemovableVolumesUsageDescription</key><string>Lights liest hier deine Songs, um sie abzuspielen.</string>
  <key>NSNetworkVolumesUsageDescription</key><string>Lights liest hier deine Songs, um sie abzuspielen.</string>
  <key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>Lights</string><key>CFBundleURLSchemes</key><array><string>lights</string></array></dict></array>
</dict></plist>
PLIST

# a real program in front: macOS never asks for folders on behalf of a script
clang -Wall -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 build/launcher.c -o "$APP/Contents/MacOS/Lights"
cat > "$APP/Contents/Resources/launch.sh" <<'LAUNCH'
#!/bin/bash
# Lights launcher: install/update, start the server, open the window.
# LSUIElement keeps it out of the Dock: the window has its own icon, a second one would only sit there.
say() { osascript -e "activate" -e "display dialog \"$1\" with title \"Lights\" buttons {\"$2\"} default button 1 with icon note" >/dev/null 2>&1; }
if [ ! -d "/Applications/Google Chrome.app" ] && [ ! -d "$HOME/Applications/Google Chrome.app" ]; then
  say "Lights braucht Google Chrome – nur Chrome kann Bluetooth-Lichter steuern. Die Download-Seite öffnet sich jetzt." "OK"
  open "https://www.google.com/chrome/"; exit 0
fi
if ! xcode-select -p >/dev/null 2>&1; then
  say "Lights braucht einmalig die kostenlosen Befehlszeilen-Werkzeuge von Apple (für Python). Bitte im nächsten Fenster auf Installieren klicken und Lights danach nochmal öffnen." "Weiter"
  xcode-select --install >/dev/null 2>&1; exit 0
fi
HOME_DIR="$HOME/Library/Application Support/Lights"
PAYLOAD="$(cd "$(dirname "$0")/payload" && pwd)"
LOG="$HOME/Library/Logs/Lights.log"
URL="http://localhost:8080/pixel/lights.html"
mkdir -p "$HOME_DIR" "$(dirname "$LOG")"

num() { echo "$(cat "$1/VERSION" 2>/dev/null || echo 0).$(cat "$1/BUILD" 2>/dev/null || echo 0)"; }      # version and build, e.g. 1.6.0.202612260100
new="$(num "$PAYLOAD")"; old="$(num "$HOME_DIR")"; fresh=0
newest="$(printf '%s\n%s\n' "$new" "$old" | sort -V | tail -1)"
if [ ! -f "$HOME_DIR/server.py" ] || { [ "$newest" = "$new" ] && [ "$new" != "$old" ]; }; then
  cp -R "$PAYLOAD/." "$HOME_DIR/"                       # newer app version → install it
  echo "$(date) installed $new (was $old)" >> "$LOG"; fresh=1
fi

up() { curl -s -m 1 http://127.0.0.1:8080/status >/dev/null 2>&1; }
# an older Lights server still running (e.g. after installing a new DMG) → restart it
running="$(curl -s -m 1 http://127.0.0.1:8080/status | sed -n 's/.*"version": "\([^"]*\)".*/\1/p')"
# STARTER 2: started by a real program, so macOS can ask for the music folder; a server from before cannot
if up && { [ "$fresh" = 1 ] || [ "$(cat "$HOME_DIR/STARTER" 2>/dev/null)" != 2 ] || [ "$running" != "$(cat "$HOME_DIR/VERSION")" ]; }; then
  pid="$(lsof -ti tcp:8080 -sTCP:LISTEN 2>/dev/null | head -1)"
  if [ -n "$pid" ] && ps -o command= -p "$pid" | grep -q "server.py"; then kill "$pid"; sleep 1; fi
fi
if ! up; then
  cd "$HOME_DIR"
  nohup /usr/bin/python3 -u server.py >> "$LOG" 2>&1 &
  echo 2 > "$HOME_DIR/STARTER"
  for i in $(seq 1 40); do up && break; sleep 0.25; done
fi

PWA="$HOME/Applications/Chrome Apps.localized/Lights.app"
if [ -d "$PWA" ]; then open "$PWA"                    # installed as its own app (own Dock icon)
else open -na "Google Chrome" --args --app="$URL"; fi  # own window, Bluetooth works in Chrome
LAUNCH
chmod +x "$APP/Contents/Resources/launch.sh"
codesign --force --deep -s - "$APP" >/dev/null 2>&1 || true

# DMG with the usual drag-to-Applications layout
mkdir -p "$OUT/dmg"; cp -R "$APP" "$OUT/dmg/"; ln -s /Applications "$OUT/dmg/Programme"
rm -f "$OUT/Lights-$VER.dmg"
hdiutil create -volname "Lights $VER" -srcfolder "$OUT/dmg" -ov -format UDZO "$OUT/Lights-$VER.dmg" >/dev/null
rm -rf "$OUT/dmg"
echo "built $APP and $OUT/Lights-$VER.dmg"
