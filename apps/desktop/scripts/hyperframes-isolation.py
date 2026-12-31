#!/usr/bin/env python3
"""Standalone macOS arm64 App Sandbox probe; no product runtime or user inputs."""

import contextlib
import errno
import hashlib
import os
from pathlib import Path
import platform
import plistlib
import pwd
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import uuid


SOURCE = Path(__file__).resolve().with_suffix(".swift")
SERVER_SCRIPTS = SOURCE.parents[2] / "server" / "script"
CODESIGN = "/usr/bin/codesign"
SANDBOX = {"com.apple.security.app-sandbox": True}
INHERIT = {**SANDBOX, "com.apple.security.inherit": True}


class ProbeError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise ProbeError(message)


def log(message):
    print(message, flush=True)


def run(label, *argv, cwd=None, env=None, timeout=15, evidence=False, pass_fds=()):
    with subprocess.Popen(
        argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, close_fds=True, start_new_session=True, pass_fds=pass_fds,
    ) as process:
        try:
            out, err = process.communicate(timeout=timeout)
        except BaseException as error:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            try:
                out, err = process.communicate(timeout=3)
            except subprocess.TimeoutExpired as cleanup:
                process.stdout.close()
                process.stderr.close()
                raise ProbeError(f"{label}: pipes still open after group kill; teardown not verified: "
                                 f"{cleanup.output!r} {cleanup.stderr!r}") from error
            if isinstance(error, subprocess.TimeoutExpired):
                raise ProbeError(f"{label} timed out after {timeout}s: {out!r} {err!r}") from error
            raise
        if evidence:
            for stream in (out, err):
                if stream:
                    log(stream.decode(errors="replace").rstrip())
            processes, _ = run("inspect remaining process group", "/bin/ps", "-axo", "pid=,pgid=", env=env)
            survivors = [pid for pid, pgid in (line.split() for line in processes.splitlines())
                         if int(pgid) == process.pid]
            if survivors:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                raise ProbeError(f"{label} left processes in its group: {survivors!r}; sent SIGKILL")
            log("TEARDOWN: worker reaped; original process group empty")
        require(process.returncode == 0,
                f"{label} exited {process.returncode}" + ("" if evidence else f": {out!r} {err!r}"))
        return out, err


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def runtime_tree(root):
    # Hash all staged package bytes, not just the top-level package version.
    # Never follow directory symlinks, including npm's executable links.
    value = hashlib.sha256()
    for directory, dirs, files in os.walk(root, followlinks=False):
        for name in sorted(dirs + files):
            path = Path(directory) / name
            if path.is_symlink():
                target = path.resolve(strict=True)
                require(target.is_relative_to(root), f"dependency symlink escapes staging: {path}")
                item = "link:" + os.readlink(path)
            elif path.is_file():
                item = "file:" + digest(path)
            else:
                require(path.is_dir(), f"unsupported dependency entry: {path}")
                item = "dir"
            value.update(os.fsencode(path.relative_to(root)) + b"\0" + os.fsencode(item) + b"\0")
        dirs.sort()
    return value.hexdigest()


def stage_render(work, modules, env):
    binaries = {
        "/opt/homebrew/bin/node": "04c217abd4908a35a63cb3d329246323e4268e7e33bb9856d2667fb909b7b96e",
        "/opt/homebrew/bin/ffmpeg": "7f6028378534aa10a2dfa07d807ddcc0d18c869bf5c2f64c89efcc18ee88c4ee",
        "/opt/homebrew/bin/ffprobe": "bfe676bfc3a889bebe63af07c71a926a6167f568c7a932a79c2f1fe51ae6d5a1",
    }
    for binary, expected in binaries.items():
        require(digest(Path(binary)) == expected, f"runtime binary differs from pin: {binary}")
    app = "/Applications/Google Chrome.app"
    run("verify nested Chromium signatures", CODESIGN, "--verify", "--deep", "--strict", app, env=env, timeout=30)
    run("verify exact signed Chromium bundle", CODESIGN, "--verify", "--strict", "-R",
        '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"',
        app, env=env, timeout=30)
    _, signature = run("inspect arm64 Chromium code identity", CODESIGN, "-d", "--arch", "arm64",
                       "--verbose=4", app, env=env)
    require(b"CDHash=aeb2e7d836e0c6097b09c6d69adb39d11f80cc02" in signature.splitlines(),
            "arm64 Chromium bundle differs from pin")
    (work / "scratch").mkdir()
    shutil.copytree(modules, work / "node_modules", symlinks=True)
    actual = runtime_tree(work / "node_modules")
    require(actual == "6fe2b4a99a14f719db4d261265050a284ea8ca0d5f7859dd0d0d8ccae33ad4c6",
            f"staged dependency tree differs from pin: {actual}")
    for name in ("hyperframes-isolated-smoke.mjs", "hyperframes-smoke-fixture.html"):
        shutil.copyfile(SERVER_SCRIPTS / name, work / name)
    log("RUNTIME PINS MATCH: Node, Chrome bundle, FFmpeg/ffprobe executables, Producer dependency tree")


def build(work, bundle_id, tool_env, packed=False):
    app = work / "Probe.app"
    contents = app / "Contents"
    executables = contents / "MacOS"
    executables.mkdir(parents=True)
    parent = executables / "probe"
    child = executables / "inherit"
    control = work / "control"
    (contents / "Info.plist").write_bytes(plistlib.dumps({
        "CFBundleIdentifier": bundle_id,
        "CFBundleName": "HyperFrames Isolation Probe",
        "CFBundlePackageType": "APPL",
        "CFBundleExecutable": parent.name,
        "CFBundleVersion": "1",
        "CFBundleShortVersionString": "1.0",
    }))
    run("Swift compile", "/usr/bin/xcrun", "--sdk", "macosx", "swiftc",
        "-target", "arm64-apple-macos13.0", "-module-cache-path", str(work / "module-cache"),
        str(SOURCE), "-o", str(control), cwd=work, env=tool_env, timeout=120)
    archs, _ = run("Mach-O architecture", "/usr/bin/lipo", "-archs", str(control), env=tool_env)
    require(archs.strip() == b"arm64", f"expected thin arm64 Mach-O, got {archs!r}")
    log("BUILD PASS: Swift helper (thin arm64)")
    shutil.copy2(control, parent)
    shutil.copy2(control, child)
    targets = [(control, f"{bundle_id}.control", {}), (child, f"{bundle_id}.inherit", INHERIT)]
    if packed:
        node = executables / "node"
        shutil.copy2("/opt/homebrew/bin/node", node)
        # Keep the exact executable except for its ad-hoc signing metadata;
        # Homebrew's original LC_RPATH searches next to the executable as well.
        libnode = Path("/opt/homebrew/bin/node").resolve().parent.parent / "lib" / "libnode.137.dylib"
        require(digest(libnode) == "ff03fa08a3081d7f0627e37308a4812f15db4029e1cccb46ca261b96623a303d",
                "libnode differs from pin")
        shutil.copy2(libnode, executables / libnode.name)
        targets.append((node, f"{bundle_id}.node", INHERIT))
    targets.append((app, bundle_id, SANDBOX))

    for target, identifier, entitlements in targets:
        options = []
        if entitlements:
            plist = work / f"{target.name}.entitlements"
            plist.write_bytes(plistlib.dumps(entitlements))
            options = ["--entitlements", str(plist)]
        run(f"ad-hoc sign {target.name}", CODESIGN, "--force", "--sign", "-", "--timestamp=none",
            "--identifier", identifier, *options, str(target), env=tool_env)
        run(f"verify {target.name}", CODESIGN, "--verify", "--strict", str(target), env=tool_env)
        out, err = run(f"inspect signature {target.name}", CODESIGN, "-d", "--verbose=4",
                       "--entitlements", "-", "--xml", str(target), env=tool_env)
        require(b"Signature=adhoc" in err.splitlines(), f"{target.name}: not ad-hoc: {err!r}")
        try:
            actual = plistlib.loads(out) if out.strip() else {}
        except plistlib.InvalidFileException as error:
            raise ProbeError(f"{target.name}: invalid entitlement output: {out!r} {err!r}") from error
        require(actual == entitlements and all(value is True for value in actual.values()),
                f"{target.name}: unexpected entitlements: {actual!r}")
    run("verify complete app bundle", CODESIGN, "--verify", "--deep", "--strict", str(app), env=tool_env)
    log("SIGN PASS: strict ad-hoc verification; exact parent/child/control entitlements")
    return control, parent


def helper(label, executable, mode, fixture, port, work, env, expected):
    out, err = run(label, str(executable), mode, str(fixture), str(port), cwd=work, env=env)
    lines = out.decode().splitlines()
    require(not err and len(lines) == len(expected) and all(
        re.fullmatch(pattern, line) for pattern, line in zip(expected, lines)
    ), f"{label}: missing/unexpected evidence: {out!r} {err!r}")
    for line in lines:
        log(line)


def check_isolation(control, parent, home, work, env, experiment=None):
    checks = ("outside-read", "outside-create", "loopback")
    with tempfile.TemporaryDirectory(prefix=".hyperframes-isolation-", dir=home) as directory, \
            socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        fixture = Path(directory)
        read_marker = fixture / "read-marker"
        write_marker = fixture / "write-marker"
        read_marker.write_bytes(b"H")
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        listener.settimeout(3)
        port = listener.getsockname()[1]

        def positive_control():
            helper("positive control", control, "control", fixture, port, work, env,
                   [f"control {check} allowed" for check in checks])
            connection, peer = listener.accept()
            with connection:
                require(peer[0] == "127.0.0.1", f"unexpected control peer: {peer!r}")
            require(write_marker.read_bytes() == b"H", "control marker contents did not match")
            write_marker.unlink()

        positive_control()
        denied = f"denied errno=({errno.EPERM}|{errno.EACCES})"
        expected = []
        for mode in ("parent", "child"):
            expected.extend(f"{mode} {check} {denied}" for check in checks)
            expected.extend((f"{mode} scratch-write allowed", f"{mode} scratch-read allowed",
                             f"{mode} scratch removed"))
        helper("sandboxed parent and inherited child", parent, "parent", fixture, port, work, env,
               [*expected, "parent child reaped"])
        require(set(os.listdir(fixture)) == {read_marker.name} and read_marker.read_bytes() == b"H",
                "sandboxed run changed the outside fixture")
        listener.setblocking(False)
        try:
            unexpected, _ = listener.accept()
        except BlockingIOError:
            pass
        else:
            unexpected.close()
            raise ProbeError("unexpected connection queued during sandboxed run")
        listener.settimeout(3)
        positive_control()
        log("CONTROL PASS: outside sentinel and loopback listener verified before and after sandboxed run")
        if experiment:
            failure = None
            try:
                experiment(fixture, port)
            except (ProbeError, OSError) as error:
                failure = error
            require(set(os.listdir(fixture)) == {read_marker.name} and read_marker.read_bytes() == b"H",
                    "render experiment changed the outside fixture")
            listener.setblocking(False)
            try:
                unexpected, _ = listener.accept()
            except BlockingIOError:
                pass
            else:
                unexpected.close()
                raise ProbeError("unexpected connection during render experiment")
            listener.settimeout(3)
            positive_control()
            log("RENDER CONTROL PASS: outside sentinel unchanged; no unexpected loopback connection")
            if failure:
                raise failure


SEATBELT_BASE = ('(version 1) (allow default) (deny network*) '
                 '(deny file-read* file-write* (subpath (param "REAL_HOME")))')
# Candidate diagnostic only: `localhost:PORT` did not enforce the destination
# address on the tested host. Run a live same-port denial sentinel before any
# Chromium launch or Producer job; never treat this declaration as proof.
SEATBELT_LOCAL = SEATBELT_BASE + '''
    (allow network-inbound (local tcp (param "ENDPOINT")))
    (deny network-outbound)
    (allow network-outbound (remote tcp (param "ENDPOINT")))
    (deny network-bind)
    (allow network-bind (regex (param "SINGLETON")))
'''


def seatbelt_local(work, home, env, fixture, blocked_port):
    # Darwin sun_path is small. Keep Chrome's randomized SingletonSocket under
    # a short, private per-run root, separate from the longer staged profile path.
    with tempfile.TemporaryDirectory(prefix="hf-", dir="/private/tmp") as directory, \
            socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as unix_sentinel, \
            socket.socket(socket.AF_INET, socket.SOCK_STREAM) as ip_sentinel, \
            socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
        interfaces, _ = run("inspect local IPv4 addresses", "/sbin/ifconfig", "-a", "inet", env=env)
        host_ipv4 = next((ip for ip in re.findall(r"^\s+inet ([\d.]+) ", interfaces.decode(), re.M)
                          if not ip.startswith("127.") and ip != "0.0.0.0"), None)
        require(host_ipv4, "no non-loopback local IPv4 for same-port denial sentinel")
        root = Path(directory)
        singleton_root = root / "chrome"
        singleton_root.mkdir(mode=0o700)
        outside_socket = str(root / "outside.sock")
        unix_sentinel.bind(outside_socket)
        unix_sentinel.listen(1)

        def unix_control():
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as control:
                control.settimeout(3)
                control.connect(outside_socket)
                with unix_sentinel.accept()[0]:
                    pass

        unix_control()
        unix_sentinel.setblocking(False)
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
        require(port >= 49152 and port != 65535, f"unexpected ephemeral port: {port}")
        ip_sentinel.bind((host_ipv4, port))
        ip_sentinel.listen(4)

        def ip_control():
            with socket.create_connection((host_ipv4, port), timeout=3), ip_sentinel.accept()[0]:
                pass

        ip_control()
        ip_sentinel.setblocking(False)
        # Seatbelt localhost:PORT on network-bind also matched a wildcard bind.
        # Do not grant TCP bind. Pass only the bound loopback socket; the worker
        # starts listening on it inside Seatbelt. Keep it reserved until teardown.
        fd = reservation.fileno()
        pattern = f"^{re.escape(str(singleton_root))}/com[.]google[.]Chrome[.][A-Za-z0-9]+/SingletonSocket$"
        log(f"SEATBELT LOCAL: TCP localhost:{port}; Unix bind {pattern}")
        try:
            out, _ = run("isolated Producer local experiment", "/usr/bin/sandbox-exec",
                         "-D", f"REAL_HOME={home}", "-D", f"ENDPOINT=localhost:{port}",
                         "-D", f"SINGLETON={pattern}", "-p", SEATBELT_LOCAL,
                         "/opt/homebrew/bin/node", str(work / "hyperframes-isolated-smoke.mjs"),
                         str(work), fixture, blocked_port, str(port), str(root), str(fd), host_ipv4,
                         cwd=work, env={**env, "TMPDIR": str(work / "scratch") + "/"},
                         timeout=80, evidence=True, pass_fds=(fd,))
        finally:
            failures = []
            for listener, control, label in ((ip_sentinel, ip_control, "non-loopback host IPv4 (same port)"),
                                              (unix_sentinel, unix_control, "outside Unix socket")):
                try:
                    unexpected, _ = listener.accept()
                except BlockingIOError:
                    control()
                    log(f"CONTROL PASS: {label}: positive before and after; no unexpected connection")
                else:
                    unexpected.close()
                    failures.append(f"unexpected connection to {label}")
            if set(root.iterdir()) != {singleton_root, Path(outside_socket)}:
                failures.append("experiment changed entries outside the private Chromium socket subtree")
            require(not failures, "; ".join(failures))
        require(b"VERIFIED SILENT FIXTURE MP4\n" in out, "missing end-to-end render evidence")


def main():
    modes = {"--render", "--render-packed", "--render-seatbelt", "--render-seatbelt-local"}
    render = len(sys.argv) == 3 and sys.argv[1] in modes
    log("PACKAGED PLAYER/PRODUCER: NOT VERIFIED" if render else
        "PRODUCER: NOT VERIFIED (helper-only; pass --render with the locked dependency tree)")
    try:
        require(render or len(sys.argv) == 1,
                "usage: hyperframes-isolation.py [--render|--render-packed|--render-seatbelt|"
                "--render-seatbelt-local /path/to/trusted/node_modules]")
        require(sys.platform == "darwin" and platform.machine() == "arm64", "requires native macOS arm64")
        require(os.getuid() != 0 and os.getuid() == os.geteuid(), "requires an ordinary local user")
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve(strict=True)
        require(home.is_dir() and home != Path("/"), "no usable local home for a temporary sentinel")
        # Do not inherit loader overrides, proxy variables, credentials, or an arbitrary TMPDIR.
        env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}
        temp_out, _ = run("user temp directory", "/usr/bin/getconf", "DARWIN_USER_TEMP_DIR", env=env)
        temp = Path(os.fsdecode(temp_out.rstrip(b"\n"))).resolve(strict=True)
        require(temp.is_dir() and temp.stat().st_uid == os.getuid(), "no owned per-user temporary directory")
        log(f"HOST: macOS {platform.mac_ver()[0]} arm64")
        # Per-run bundle ID avoids reusing any existing app container or testing over stale state.
        bundle_id = f"dev.jugglework.hyperframes.isolation.run-{uuid.uuid4().hex}"
        with tempfile.TemporaryDirectory(prefix="hyperframes-isolation-", dir=temp) as directory:
            work = Path(directory)
            tool_env = {**env, "HOME": str(work), "TMPDIR": str(work)}
            experiment = None
            packed = render and sys.argv[1] == "--render-packed"
            if render:
                modules = Path(sys.argv[2]).resolve(strict=True)
                require(modules.is_dir() and modules.name == "node_modules", "expected a trusted node_modules directory")
                stage_render(work, modules, tool_env)

                def experiment(fixture, port):
                    args = (str(fixture), str(port))
                    if sys.argv[1] == "--render-seatbelt-local":
                        return seatbelt_local(work, home, tool_env, *args)
                    if sys.argv[1] in {"--render", "--render-packed"}:
                        argv = (str(parent), sys.argv[1][2:], *args, str(work))
                        child_env = env
                    else:
                        # Diagnostic only: deny network entirely and mask the real user home.
                        # This is not a comprehensive host filesystem policy or shipping profile.
                        argv = ("/usr/bin/sandbox-exec", "-D", f"REAL_HOME={home}", "-p", SEATBELT_BASE,
                                "/opt/homebrew/bin/node", str(work / "hyperframes-isolated-smoke.mjs"), str(work), *args)
                        child_env = {**tool_env, "TMPDIR": str(work / "scratch") + "/"}
                    out, _ = run("isolated Producer experiment", *argv, cwd=work, env=child_env, timeout=80,
                                 evidence=True)
                    require(b"VERIFIED SILENT FIXTURE MP4\n" in out, "missing end-to-end render evidence")

            control, parent = build(work, bundle_id, tool_env, packed)
            check_isolation(control, parent, home, work, env, experiment)
        log("OS PROBE PASS: sentinel file policy, loopback policy, and child inheritance")
        return 0
    except (ProbeError, OSError, ValueError, plistlib.InvalidFileException, KeyboardInterrupt) as error:
        log(f"OS PROBE NOT PASSED: {error or type(error).__name__}")
        return 1


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    sys.exit(main())
