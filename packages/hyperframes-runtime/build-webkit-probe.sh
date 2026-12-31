#!/bin/sh
# Historical diagnostic only. Not the plugin build.
set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
: "${HF_BUILD_ROOT:?set HF_BUILD_ROOT to an approved temporary directory}"
case "$HF_BUILD_ROOT" in /*) ;; *) exit 64;; esac
test "$(uname -m)" = arm64
out=$(mktemp -d "$(realpath "$HF_BUILD_ROOT")/hf.XXXXXXXX")
export TMPDIR="$out/" CLANG_MODULE_CACHE_PATH="$out/cache" ZERO_AR_DATE=1
mkdir "$out/bin" "$out/libexec"
install -m 755 bin/hyperframes-runtime "$out/bin/hyperframes-runtime"
bundle="$out/libexec/HyperFrames.app"
mkdir -p "$bundle/Contents/MacOS"
install -m 644 Info.plist "$bundle/Contents/Info.plist"
identifier=dev.juggle.hyperframes.runtime
if [ "${HF_FRESH_CONTAINER_PROBE:-0}" = 1 ]; then
    identifier=dev.juggle.hyperframes.domprobe
    plutil -replace CFBundleIdentifier -string "$identifier" "$bundle/Contents/Info.plist"
fi
exe="$bundle/Contents/MacOS/hyperframes-runtime"
xcrun swiftc --version >&2
xcrun --sdk macosx --show-sdk-version >&2
compile() {
    xcrun --sdk macosx swiftc -swift-version 5 -target arm64-apple-macos14.0 \
        -module-cache-path "$out/cache" -module-name HyperFramesRuntime -parse-as-library \
        -Onone Composition.swift "$@"
}
compile Runtime.swift -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$bundle/Contents/Info.plist" -o "$exe"
codesign --force --sign "${HF_DEV_SIGN_IDENTITY:--}" --timestamp=none --options runtime --identifier "$identifier" \
    --entitlements Sandbox.plist "$bundle"
codesign --verify --strict "$exe"
codesign -d --entitlements - --xml "$exe" > "$out/signed.plist"
compile SecurityTests.swift -o "$out/security-tests"
"$out/security-tests" "$out/signed.plist"
touch "$out/sandbox-sentinel"
test -r "$out/sandbox-sentinel"
HF_TEST_SENTINEL="$out/sandbox-sentinel" "$exe" --diagnose
for tool in ./bin/hyperframes-runtime "$out/bin/hyperframes-runtime" "$exe"; do
    status=0
    "$tool" --preflight > "$out/result" || status=$?
    test "$status" = 69
    printf '%s\n' '{"protocol":1,"isolated":false}' | cmp - "$out/result"
    status=0
    "$tool" --render </dev/null > "$out/result" || status=$?
    test "$status" = 69
    test ! -s "$out/result"
done
shasum -a 256 "$exe"
if [ "${HF_CHECK_WEBKIT:-0}" = 1 ]; then
    "$exe" --diagnose-dom
    HF_TEST_SENTINEL="$out/sandbox-sentinel" "$exe" --diagnose-webkit
fi
