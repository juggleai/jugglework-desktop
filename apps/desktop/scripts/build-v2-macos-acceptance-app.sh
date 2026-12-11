#!/bin/bash
# Minimal isolated main/preloads only; no legacy dependencies, release hooks or downloads.
set -euo pipefail
umask 077
[[ $(uname -sm) = 'Darwin arm64' && ($# = 2 || $# = 3) ]] || { echo 'usage: bash build-v2-macos-acceptance-app.sh PINNED_OPENCODE BUILT_ELECTRON_RENDERER [PRIVATE_BUILD_PARENT]' >&2; exit 2; }
desktop=$(cd "$(dirname "$0")/.." && pwd -P)
pin=52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815
[[ -f "$2/isolated-session-read.html" && -f "$2/index.html" ]]
temp=$(cd "$(getconf DARWIN_USER_TEMP_DIR)" && pwd -P)
out=$(mktemp -d "${3:-$temp}/jw-v2-app-XXXXXXXX")
name='JuggleWork Isolation Candidate'
app="$out/$name.app"
res="$app/Contents/Resources"
ditto "$desktop/node_modules/electron/dist/Electron.app" "$app"
mv "$app/Contents/MacOS/Electron" "$app/Contents/MacOS/$name"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $name" "$app/Contents/Info.plist"
rm "$res/default_app.asar"
mkdir -p "$res/app/electron" "$res/sidecars" "$out/build-home"
for f in main.mjs isolated-session-read.mjs isolated-session-{read,input}-preload.cjs; do cp "$desktop/electron/$f" "$res/app/electron/"; done
printf '%s\n' '{"name":"jugglework-isolation-candidate","main":"electron/main.mjs","type":"module"}' > "$res/app/package.json"
ditto "$2" "$res/app-dist"
install -m 755 "$1" "$res/sidecars/opencode"
actual=$(shasum -a 256 "$res/sidecars/opencode"); [[ ${actual%% *} = "$pin" ]]
bun=$(command -v bun)
(cd "$out/build-home" && env -i HOME="$out/build-home" PATH='/usr/bin:/bin:/opt/homebrew/bin' "$bun" build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig "$desktop/scripts/packaged-verified-server.ts" --outfile "$res/sidecars/verified-workspace-server") >&2
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier local.jugglework.isolation-candidate' "$app/Contents/Info.plist"
# Ad-hoc outer seal only; never re-sign the pinned engine or use a keychain identity.
codesign --force --sign - --timestamp=none "$app"
codesign --verify "$app"
printf '%s\n' "$app"
