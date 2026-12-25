#!/bin/bash
# Publishes a new Lights version:  ./build/release.sh 1.2.0
# Needs the section "## 1.2.0" in CHANGELOG.md – that text is what users see under "Was ist neu".
# Builds the DMG + update zip, commits, tags and creates the GitHub release. Every installed
# Lights then shows "Update 1.2.0" within the hour (or on next start).
set -euo pipefail
cd "$(dirname "$0")/.."
VER="$1"; GH="${GH:-gh}"
NOTES="$(awk -v v="## $VER" '$0==v{f=1;next} /^## /{f=0} f' CHANGELOG.md | sed -e '/./,$!d')"
[ -n "$NOTES" ] || { echo "CHANGELOG.md has no section '## $VER'"; exit 1; }
python3 build/build_web.py                              # start page of the phone app (docs/, GitHub Pages)
./build/build_app.sh "$VER"
git add -A && git commit -qm "Lights $VER" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" || true
# pushes with the login of gh; one big request, GitHub refuses the scene files in pieces
push() { git -c http.postBuffer=209715200 -c credential.helper= -c "credential.helper=!$(command -v "$GH") auth git-credential" push -q "$@"; }
git tag -f "v$VER"
push origin HEAD:main
push -f origin "v$VER"
printf '%s\n' "$NOTES" > dist/notes.md
U="dist/lights-update-$VER"
if "$GH" release view "v$VER" >/dev/null 2>&1; then      # the same version again with small fixes: the new build number tells installed copies
  "$GH" release upload "v$VER" --clobber "dist/Lights-$VER.dmg" "$U.zip" "$U-small.zip"
  "$GH" release upload "v$VER" --clobber "$U.json"       # last, so nobody is offered packages that are not there yet
  "$GH" release edit "v$VER" --notes-file dist/notes.md
else
  "$GH" release create "v$VER" --title "Lights $VER" --notes-file dist/notes.md "dist/Lights-$VER.dmg" "$U.zip" "$U-small.zip" "$U.json"
fi
echo "released $VER"
