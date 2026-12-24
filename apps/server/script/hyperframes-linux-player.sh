#!/bin/bash
# From repo root. Stage the official package outside Docker with:
# npm pack --ignore-scripts @hyperframes/player@0.10.67 --pack-destination "${TMPDIR%/}/opencode"
# The profile and silent MP4 are the verified outputs of the prior README experiment.
set -eu
case "$#:${1-}" in
  0:|1:--aligned24) ;;
  *) printf 'Usage: %s [--aligned24]\n' "$0" >&2; exit 2 ;;
esac
stage="${TMPDIR%/}/opencode"
profile="$stage/hf-playwright-v1.60.0-seccomp.json"
reference="$stage/hf-task12-silent.mp4"
package="$stage/hyperframes-player-0.10.67.tgz"
image=sha256:705ced6b16477623dfb1d92bfe2d822fed7d151c4fee0e8fc6ba5b41605a319c
scripts="$PWD/apps/server/script"
printf '%s  %s\n' \
  cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849 "$profile" \
  a8dd762f395c11f7eb82f2ee43de8d3af35fb0fb05e35f25ada1c8c1f4fdb076 "$reference" \
  1a369f82a4d61c1135b815760498ba7240df239edb24de00b98af7c4935214ae "$package" | shasum -a 256 -c
test "$(docker image inspect "$image" --format '{{.Id}}')" = "$image"
printf 'DOCKER IMAGE: %s\n' "$image"
name="hf-linux-player-$$-$RANDOM"
rc=0
# Send the pinned npm archive over stdin instead of installing in the offline container.
docker run --pull=never --rm --name "$name" --init --network=none --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,exec,size=512m --cap-drop=ALL --cap-add=SYS_CHROOT \
  --security-opt=no-new-privileges --security-opt "seccomp=$profile" --user 65534:65534 \
  --mount "type=bind,src=$scripts/hyperframes-linux-player.mjs,dst=/opt/hyperframes-smoke/hyperframes-linux-player.mjs,readonly" \
  --mount "type=bind,src=$scripts/hyperframes-smoke-fixture.html,dst=/opt/hyperframes-smoke/hyperframes-smoke-fixture.html,readonly" \
  --mount "type=bind,src=$reference,dst=/opt/hyperframes-smoke/hyperframes-linux-player-reference.mp4,readonly" \
  -i "$image" timeout -k 5 60 node hyperframes-linux-player.mjs "$@" < "$package" || rc=$?
remaining=$(docker ps -aq --filter "name=^/${name}$")
if [ -n "$remaining" ]; then
  printf 'TEARDOWN FAIL: %s remains (container exit=%s)\n' "$name" "$rc" >&2
  exit 1
fi
printf 'TEARDOWN: %s removed; container exit=%s\n' "$name" "$rc"
exit "$rc"
