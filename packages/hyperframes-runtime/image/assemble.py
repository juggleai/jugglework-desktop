"""python3 -B assemble.py ROOTFS NODE NODE_MODULES [GUEST]

Use immutable, audited, clean inputs (extract Debian on case-sensitive storage;
already overwritten names cannot be recovered). No guest code is executed.
Boot with rootfstype=squashfs ro; systemd supplies devtmpfs, proc and sysfs.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import stat
import struct
import subprocess
import tarfile
import tempfile

WORK = Path(subprocess.check_output(['/usr/bin/getconf', 'DARWIN_USER_TEMP_DIR'],
                                    text=True).strip()) / 'opencode/hf-squash'
APP = 'opt/hyperframes'
MOD = APP + '/node_modules'
UNIT = 'etc/systemd/system/hyperframes.service'
RULE = 'etc/udev/rules.d/99-hyperframes.rules'
LIB = 'usr/lib/aarch64-linux-gnu/'
PROGRAMS = ('sbin/init', 'usr/lib/systemd/systemd-udevd', 'usr/bin/env',
            'usr/bin/mount', 'usr/lib/systemd/system-generators/systemd-fstab-generator',
            'usr/lib/systemd/systemd-journald', 'usr/bin/udevadm', 'usr/bin/systemd-tmpfiles',
            'usr/lib/systemd/systemd-executor', 'usr/lib/systemd/systemd-remount-fs',
            'bin/bash', 'usr/sbin/ip', 'usr/bin/ffmpeg', 'usr/bin/ffprobe',
            'usr/lib/chromium/chromium', 'usr/bin/node')
FSTAB = b'''tmpfs /tmp tmpfs rw,nosuid,nodev,mode=1777,size=1G 0 0
tmpfs /run tmpfs rw,nosuid,nodev,mode=0755,size=128M 0 0
tmpfs /dev/shm tmpfs rw,nosuid,nodev,mode=1777,size=512M 0 0
tmpfs /var tmpfs rw,nosuid,nodev,mode=0755,size=256M 0 0
'''


def require(ok, name):
    if not ok:
        raise ValueError('missing, conflicting or invalid: ' + str(name))


class Tree:
    # Linux namespace only. Never follow guest links on the Mac.
    def __init__(self):
        self.entries = {}

    def add(self, name, data=None, mode=0o755):
        parent = name.rpartition('/')[0]
        if parent:
            if parent not in self.entries:
                self.add(parent)
            require(self.entries[parent][0] is None, parent)
        require(name not in self.entries, name)
        self.entries[name] = data, mode

    def scan(self, directory, prefix=''):
        require(stat.S_ISDIR(directory.lstat().st_mode), directory)
        for p in sorted(directory.iterdir()):
            name = prefix + p.name
            mode = p.lstat().st_mode
            if stat.S_ISLNK(mode):
                self.add(name, os.readlink(p), 0o777)
            elif stat.S_ISDIR(mode):
                self.add(name, None, mode & 0o1755)
                self.scan(p, name + '/')
            else:
                require(stat.S_ISREG(mode), name)
                self.add(name, p, mode & 0o755)

    def resolve(self, name, confined=False):
        parts, todo, hops = [], name.split('/'), 0
        while todo:
            token = todo.pop(0)
            if token in ('', '.'):
                continue
            if token == '..':
                require(len(parts) > (3 if confined else 0), name)
                parts.pop()
                continue
            key = '/'.join(parts + [token])
            if key not in self.entries:
                return None
            data, _ = self.entries[key]
            if isinstance(data, str):
                hops += 1
                require(hops <= 40, name)
                if data.startswith('/'):
                    require(not confined, name)
                    parts.clear()
                todo = data.split('/') + todo
            else:
                require(not todo or data is None, name)
                parts.append(token)
        return '/'.join(parts)

    def file(self, name, executable=False):
        key = self.resolve(name)
        require(key, name)
        p, mode = self.entries[key]
        require(isinstance(p, Path) and p.stat().st_size and mode & 4 and
                (not executable or mode & 1), name)
        return p

    def stream(self, out):
        with tarfile.open(fileobj=out, mode='w|', format=tarfile.GNU_FORMAT) as tar:
            for name, (data, mode) in sorted(self.entries.items()):
                item = tarfile.TarInfo(name)
                item.mode = mode
                if data is None:
                    item.type = tarfile.DIRTYPE
                elif isinstance(data, str):
                    item.type, item.linkname = tarfile.SYMTYPE, data
                else:
                    with (io.BytesIO(data) if isinstance(data, bytes) else data.open('rb')) as f:
                        item.size = f.seek(0, 2)
                        f.seek(0)
                        tar.addfile(item, f)
                    continue
                tar.addfile(item)


def elf(path):
    # ELF64 little-endian AArch64; use program headers even on stripped files.
    with path.open('rb') as f:
        def read(offset, size):
            f.seek(offset)
            buf = f.read(size)
            require(len(buf) == size, path)
            return buf

        hdr = struct.unpack('<16sHHIQQQI6H', read(0, 64))
        require(hdr[0][:7] == b'\x7fELF\x02\x01\x01' and hdr[0][7] in (0, 3)
                and hdr[1] in (2, 3) and hdr[2] == 183 and hdr[9] == 56, path)
        loads, tags, deps = [], [], []
        for i in range(hdr[10]):
            kind, _, off, va, _, size, _, _ = struct.unpack('<II6Q', read(hdr[5]+56*i, 56))
            require(off + size <= path.stat().st_size, path)
            if kind == 1:
                loads.append((off, va, size))
            if kind == 3:
                require(read(off, size) == b'/lib/ld-linux-aarch64.so.1\0', path)
                deps.append('/lib/ld-linux-aarch64.so.1')
            if kind == 2:
                tags = list(struct.iter_unpack('<QQ', read(off, size)))
        require(loads, path)
        paths = {}
        for tag, value in tags:
            if tag in (1, 15, 29):  # DT_NEEDED, DT_RPATH, DT_RUNPATH
                addr = dict(tags)[5] + value
                off = next(o + addr-v for o, v, s in loads if v <= addr < v+s)
                f.seek(off)
                lib, sep, _ = f.read(4096).partition(b'\0')
                if tag != 1:
                    require(sep, path)
                    paths[tag] = lib.decode().split(':')
                    continue
                require(lib and sep and b'/' not in lib, path)
                deps.append(lib.decode())
        return deps, paths.get(29, paths.get(15, []))


def binaries(tree):
    pending = list(PROGRAMS) + [LIB + n for n in ('libseccomp.so.2', 'libfontconfig.so.1')]
    pending += [n for n in tree.entries if n.startswith(MOD+'/') and n.endswith('.node')]
    cache = {}
    # The loader maps all direct dependencies before resolving their children.
    for entry in pending:
        check_binary(tree, entry, cache)
    return len(cache)


def check_binary(tree, entry, cache):
    loaded = set()
    queue = [entry]
    for name in queue:
        p = tree.file(name, name in PROGRAMS)
        if p not in cache:
            cache[p] = elf(p)
        deps, paths = cache[p]
        origin = '/' + tree.resolve(name).rpartition('/')[0]
        dirs = []
        for path in paths:
            path = path.replace('${ORIGIN}', origin).replace('$ORIGIN', origin)
            if path.startswith('/'):
                dirs.append(path.rstrip('/')+'/')
        dirs.extend([LIB, 'lib/aarch64-linux-gnu/', 'usr/lib/', 'lib/'])
        for lib in deps:
            if lib in loaded:
                continue
            loaded.add(lib)
            if lib.startswith('/'):
                queue.append(lib)
                continue
            match = next((d+lib for d in dirs if tree.resolve(d+lib)), None)
            require(match, f'{p.name}: {lib}')
            queue.append(match)


def modules(tree):
    for name, (data, _) in tree.entries.items():
        if name.startswith(MOD+'/') and isinstance(data, str):
            require(tree.resolve(name, True), name)
    queue = [(MOD, n) for n in ('@hyperframes/producer', 'puppeteer-core', 'linkedom')]
    seen = set()
    while queue:
        base, name = queue.pop()
        require(all(x not in ('', '.', '..') for x in name.split('/')), name)
        candidates = [str(d / 'node_modules' / name) for d in
                      [PurePosixPath(base), *PurePosixPath(base).parents]
                      if str(d).startswith(MOD) and d.name != 'node_modules']
        candidates.append(MOD+'/'+name)
        pkg = next((n for n in candidates if tree.resolve(n+'/package.json')), None)
        require(pkg, f'{base}: {name}')
        if pkg in seen:
            continue
        seen.add(pkg)
        meta = json.loads(tree.file(pkg+'/package.json').read_bytes())
        if pkg == MOD+'/@hyperframes/producer':
            require(meta.get('version') == '0.10.67', pkg)
        if base == MOD:
            entry = meta.get('exports', meta.get('main', 'index.js'))
            if isinstance(entry, dict):
                entry = entry.get('.', entry)
            while isinstance(entry, dict):
                entry = next((entry[k] for k in ('node', 'import', 'default') if k in entry), None)
            require(isinstance(entry, str) and tree.resolve(pkg+'/'+entry, True), pkg)
            tree.file(pkg+'/'+entry)
        deps = set(meta.get('dependencies', {})) - set(meta.get('optionalDependencies', {}))
        deps.update(k for k in meta.get('peerDependencies', {})
                    if not meta.get('peerDependenciesMeta', {}).get(k, {}).get('optional'))
        queue.extend((pkg, dep) for dep in deps)


SYSTEM = 'usr/lib/systemd/system/'
BOOT = ('basic.target', 'sysinit.target', 'local-fs.target', 'sockets.target',
        'sysinit.target.wants/systemd-udevd.service',
        'sysinit.target.wants/systemd-udev-trigger.service',
        'sockets.target.wants/systemd-udevd-control.socket',
        'sockets.target.wants/systemd-udevd-kernel.socket')


def boot(t):
    require(t.resolve('sbin/init') == 'usr/lib/systemd/systemd', 'systemd init')
    for unit in BOOT:
        t.file(SYSTEM + unit)
    # Device activation only: no graphical login or multi-user network services.
    t.add('etc/systemd/system/default.target', '/'+SYSTEM+'basic.target', 0o777)
    # PID 1 bind-mounts a transient machine ID over this placeholder on ro root.
    if 'etc/machine-id' in t.entries:
        src = t.entries.pop('etc/machine-id')[0]
        require(isinstance(src, Path) and src.stat().st_size == 0, 'machine-id')
    t.add('etc/machine-id', b'', 0o444)
    if 'etc/mtab' not in t.entries:
        t.add('etc/mtab', '/proc/self/mounts', 0o777)
    for name in ('passwd', 'group'):
        if 'etc/'+name not in t.entries:
            t.add('etc/'+name, t.file('usr/share/base-passwd/'+name+'.master'), 0o644)
    # Extracted debs have not run update-alternatives.
    for provider in ('blas', 'lapack'):
        soname = 'lib'+provider+'.so.3'
        target = provider+'/'+soname
        if LIB+soname not in t.entries and LIB+target in t.entries:
            t.file(LIB+target)
            t.add(LIB+soname, target, 0o777)


def stage(root, node, deps, guest):
    t = Tree()
    t.scan(root)
    require(APP not in t.entries, APP)
    for d in ('proc', 'sys', 'dev', 'run', 'tmp', 'var'):
        require(d in t.entries and t.entries[d][0] is None, d)
    if 'etc/fstab' in t.entries:
        old = t.entries.pop('etc/fstab')[0]
        require(isinstance(old, Path) and not any(line.split(b'#')[0].strip()
                for line in old.read_bytes().splitlines()), 'existing fstab')
    t.add('etc/fstab', FSTAB, 0o644)
    boot(t)
    t.add(UNIT+'.d/mounts.conf', b'[Unit]\nRequiresMountsFor=/tmp /run /dev/shm /var\n', 0o644)
    require(stat.S_ISREG(node.lstat().st_mode) and node.stat().st_mode & 0o111, node)
    t.add('usr/bin/node', node)
    for dest in [UNIT, RULE] + [APP+'/'+s for s in ('service.mjs','checks.mjs','protocol.mjs','chrome-guard')]:
        src = guest / Path(dest).name
        require(stat.S_ISREG(src.lstat().st_mode) and src.stat().st_size, src)
        t.add(dest, src, 0o755 if dest.endswith('chrome-guard') else 0o644)
    t.add(MOD)
    t.scan(deps, MOD+'/')
    modules(t)
    for n in ('etc/debian_version', 'etc/fonts/fonts.conf', 'usr/lib/chromium/resources.pak',
              'usr/lib/chromium/locales/en-US.pak'):
        t.file(n)
    require(any(n.startswith('usr/share/fonts/') and n.endswith(('.ttf','.otf','.ttc'))
                and t.file(n) for n in t.entries), 'fonts')
    t.elf_count = binaries(t)
    return t


def pack(tree, output):
    require(not WORK.is_symlink() and output.parent.resolve() == WORK.resolve(), output)
    with tempfile.TemporaryDirectory(dir=WORK) as tmp:
        img = Path(tmp)/'rootfs.img'
        with subprocess.Popen([WORK/'mksquashfs', '-', img, '-tar', '-noappend', '-all-root',
                               '-no-xattrs', '-comp', 'gzip', '-exit-on-error', '-quiet',
                               '-root-mode', '0755', '-no-progress'], stdin=subprocess.PIPE) as proc:
            with proc.stdin:
                tree.stream(proc.stdin)
        require(proc.returncode == 0, 'mksquashfs')
        for name in ['etc/fstab', UNIT, RULE, UNIT+'.d/mounts.conf', 'sbin/init',
                     'usr/lib/systemd/systemd-udevd', APP+'/service.mjs',
                     *[SYSTEM+n for n in BOOT]]:
            key = tree.resolve(name)
            source = tree.entries[key][0]
            expected = source.read_bytes() if isinstance(source, Path) else source
            require(subprocess.check_output([WORK/'unsquashfs', '-cat', img, key]) == expected,
                    'readback '+key)
        img.chmod(0o444)
        img.replace(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('rootfs', 'node', 'node_modules'):
        parser.add_argument(arg, type=Path)
    parser.add_argument('guest', nargs='?', type=Path, default=Path(__file__).resolve().parents[1]/'guest')
    args = parser.parse_args()
    os.umask(0o077)
    tree = stage(args.rootfs, args.node, args.node_modules, args.guest)
    output = WORK/'rootfs.img'
    pack(tree, output)
    digest = hashlib.sha256()
    with output.open('rb') as f:
        for block in iter(lambda: f.read(1024*1024), b''):
            digest.update(block)
    print(output, 'entries:', len(tree.entries), 'ELFs:', tree.elf_count,
          'bytes:', output.stat().st_size, 'SHA256:', digest.hexdigest())
