#!/bin/sh
set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
work=$(getconf DARWIN_USER_TEMP_DIR)opencode/hf-squash
test ! -L "$work"
mkdir -p "$work"
cd "$work"
export TMPDIR="$PWD" CLANG_MODULE_CACHE_PATH="$PWD/cache" HOME="$PWD"
cd "$(mktemp -d "$PWD/build.XXXXXXXX")"
# Homebrew/homebrew-core Formula/s/squashfs.rb: 4.7.5 + Darwin stat backport.
fetch() {
  curl -qfsSL --proto '=https' --retry 2 -o "$1" "$2"
  printf '%s  %s\n' "$3" "$1" | shasum -a 256 -c -
}
repo=https://github.com/plougher/squashfs-tools
fetch source.tgz "$repo/archive/refs/tags/4.7.5.tar.gz" 547b7b7f4d2e44bf91b6fc554664850c69563701deab9fd9cd7e21f694c88ea6
fetch darwin.patch "$repo/commit/f88f4a659d6ab432a57e90fe2f6191149c6b343f.patch?full_index=1" 3f3f568514c57fd50f508fef67e0e293a9668067801f42d4471b429a79bd1575
tar xzf source.tgz
cd squashfs-tools-4.7.5
patch -p1 < ../darwin.patch
cd squashfs-tools
make -s -j4 EXTRA_CFLAGS=-std=gnu99 XATTR_SUPPORT=0 XZ_SUPPORT=0 ZSTD_SUPPORT=0 LZO_SUPPORT=0 LZ4_SUPPORT=0 mksquashfs unsquashfs
install -m 700 mksquashfs unsquashfs "$work/"
