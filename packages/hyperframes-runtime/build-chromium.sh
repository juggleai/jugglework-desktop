#!/bin/sh
set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
: "${HF_BUILD_ROOT:?set HF_BUILD_ROOT to an approved existing temporary directory}"
case "$HF_BUILD_ROOT" in /*) ;; *) exit 64;; esac
test "$(uname -m)" = arm64
src=$(dirname "$(realpath "$0")")
out=$(mktemp -d "$(realpath "$HF_BUILD_ROOT")/hf-chromium.XXXXXXXX")
export TMPDIR="$out/" CLANG_MODULE_CACHE_PATH="$out/cache"
mkdir "$out/bin"
exe="$out/bin/hyperframes-runtime"
id=dev.juggle.hyperframes.chromium
plutil -create xml1 "$out/info.plist"
plutil -insert CFBundleIdentifier -string "$id" "$out/info.plist"
plutil -insert CFBundleExecutable -string hyperframes-runtime "$out/info.plist"
plutil -insert CFBundleVersion -string 1 "$out/info.plist"
plutil -create xml1 "$out/rights.plist"
for key in app-sandbox virtualization; do
    plutil -insert "com\.apple\.security\.$key" -bool true "$out/rights.plist"
done
xcrun --sdk macosx swiftc -swift-version 5 -target arm64-apple-macos14.0 \
    -module-cache-path "$out/cache" -parse-as-library -O "$src/ChromiumHost.swift" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$out/info.plist" -o "$exe"
codesign --force --sign - --timestamp=none --options runtime --identifier "$id" \
    --entitlements "$out/rights.plist" "$exe"
codesign --verify --strict "$exe"
codesign -d --entitlements - --xml "$exe" > "$out/signed.plist"
plutil -convert xml1 "$out/signed.plist"
cmp "$out/rights.plist" "$out/signed.plist"
test ! -e "$out/resources"
for mode in --preflight --render; do
    status=0
    "$exe" "$mode" </dev/null > "$out/result" 2> "$out/error" || status=$?
    test "$status" = 69
    test ! -s "$out/result"
    grep -Fxq 'hyperframes: resources unavailable' "$out/error"
done
if [ -n "${HF_BOOT_DIR:-}" ] || [ -n "${HF_ROOTFS:-}" ]; then
    : "${HF_BOOT_DIR:?}" "${HF_ROOTFS:?}"
    bundle="$out/HyperFrames.app"
    mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
    install -m 644 "$out/info.plist" "$bundle/Contents/Info.plist"
    install -m 755 "$exe" "$bundle/Contents/MacOS/hyperframes-runtime"
    exe="$bundle/Contents/MacOS/hyperframes-runtime"
    for name in vmlinuz initramfs; do
        install -m 444 "$HF_BOOT_DIR/$name" "$bundle/Contents/Resources/$name"
    done
    install -m 444 "$HF_ROOTFS" "$bundle/Contents/Resources/rootfs.img"
    shasum -a 256 "$bundle"/Contents/Resources/* >&2
    codesign --force --sign - --timestamp=none --options runtime --identifier "$id" --entitlements "$out/rights.plist" "$bundle"
    codesign --verify --strict "$bundle"
fi
printf '%s\n' "$exe"
