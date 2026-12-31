"""Run with python3 -B boot-build.py on macOS. No target executables are run."""
import gzip
import hashlib
import lzma
import os
from pathlib import Path
import re
import struct
import subprocess
import tarfile
import tempfile

base = Path(os.environ['TMPDIR']) / 'opencode'
cache = base / 'hf-debian'
out = base / 'hf-boot'
out.mkdir(mode=0o700, exist_ok=True)


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def busybox_package():
    index = (cache / 'Packages.xz').read_bytes()
    release = (cache / 'Release').read_text()
    check(re.search(r'^ ' + sha(index) + r'\s+' + str(len(index)) +
                    r' main/binary-arm64/Packages\.xz$', release, re.M), 'index digest')
    entry = lzma.decompress(index).split(b'\nPackage: busybox-static\n', 1)[1].split(b'\n\n', 1)[0]
    fields = dict(line.split(': ', 1) for line in entry.decode().splitlines()
                  if not line.startswith(' ') and ': ' in line)
    check(fields['Architecture'] == 'arm64', 'busybox architecture')
    path = out / Path(fields['Filename']).name
    if not path.exists() or sha(path.read_bytes()) != fields['SHA256']:
        with tempfile.NamedTemporaryFile(dir=out, delete=False) as f:
            subprocess.run(['curl', '-q', '-fsS', '--retry', '2', '--max-time', '60',
                            'https://deb.debian.org/debian/' + fields['Filename']], stdout=f, check=True)
        tmp = Path(f.name)
        check(sha(tmp.read_bytes()) == fields['SHA256'], 'busybox digest')
        tmp.replace(path)
    return path


def members(path):
    with subprocess.Popen(['tar', '-xOf', str(path), 'data.tar.*'], stdout=subprocess.PIPE) as p:
        with tarfile.open(fileobj=p.stdout, mode='r|*') as archive:
            for item in archive:
                if item.isfile():
                    yield item.name.removeprefix('./'), archive, item
        p.stdout.read()
        check(p.wait() == 0, path)


def kernel():
    line, = (s for s in (cache / 'SHA256SUMS').read_text().splitlines()
             if re.search(r' debs/linux-image-\d.*-arm64_', s))
    digest, relative = line.split('  ')
    path = cache / relative
    check(sha(path.read_bytes()) == digest, path)
    version = path.name.split('_')[0].removeprefix('linux-image-')
    files = {}
    for name, archive, item in members(path):
        if name.startswith(('boot/config-', 'boot/vmlinuz-')):
            files[name] = archive.extractfile(item).read()
    image = files['boot/vmlinuz-' + version]
    if image.startswith(b'\x1f\x8b'):
        image = gzip.decompress(image)
    elif image.startswith(b'\xfd7zXZ'):
        image = lzma.decompress(image)
    print(version, len(image), image[:64].hex())
    check(image[56:60] == b'ARM\x64' and b'Linux version ' + version.encode() in image,
          'not an uncompressed ARM64 Linux Image')
    config = files['boot/config-' + version].decode().splitlines()
    for flag in 'VIRTIO VIRTIO_PCI PCI_HOST_GENERIC VIRTIO_CONSOLE DEVTMPFS RD_GZIP BLK_DEV_INITRD'.split():
        check('CONFIG_' + flag + '=y' in config, flag)
    return image, version, path, config


def modules(version, package, config):
    needed = set()
    for flag, mod in [('VIRTIO_BLK', 'virtio_blk'), ('VIRTIO_MMIO', 'virtio_mmio'),
                      ('HW_RANDOM_VIRTIO', 'virtio_rng'), ('SQUASHFS', 'squashfs')]:
        if 'CONFIG_' + flag + '=m' in config:
            needed.add(mod)
        else:
            check('CONFIG_' + flag + '=y' in config, flag)
    found = {}
    while needed:
        before = len(found)
        for name, archive, item in members(package):
            key = Path(name).name.split('.')[0].replace('-', '_')
            if key not in needed or not name.endswith(('.ko.xz', '.ko')):
                continue
            raw = archive.extractfile(item).read()
            if name.endswith('.xz'):
                raw = lzma.decompress(raw)
            check(b'vermagic=' + version.encode() + b' ' in raw, name)
            deps = re.search(rb'\x00depends=([^\x00]*)', raw).group(1).decode()
            found[key] = (raw, deps.replace('-', '_').split(',') if deps else [])
            needed.remove(key)
            needed.update(set(found[key][1]) - found.keys())
        check(len(found) > before, needed)
    ordered = {}
    while len(ordered) < len(found):
        ready = sorted(k for k, (_, deps) in found.items() if k not in ordered and set(deps) <= ordered.keys())
        check(ready, 'module cycle')
        for key in ready:
            ordered[key] = found[key][0]
    return ordered


def ramdisk(mods):
    binary, = [archive.extractfile(item).read() for name, archive, item in members(busybox_package())
               if name in ('usr/bin/busybox', 'bin/busybox')]
    check(binary[:6] == b'\x7fELF\x02\x01' and binary[18:20] == b'\xb7\x00', 'ARM64 busybox')
    phoff, = struct.unpack_from('<Q', binary, 32)
    stride, count = struct.unpack_from('<HH', binary, 54)
    check(count and all(struct.unpack_from('<I', binary, phoff + i * stride)[0] != 3
                        for i in range(count)), 'busybox requires ELF interpreter')
    buf = bytearray()
    inode = 0

    def add(name, mode, data=b'', major=0, minor=0):
        nonlocal inode
        inode += 1
        fields = (inode, mode, 0, 0, 2 if mode == 0o40755 else 1, 0, len(data),
                  0, 0, major, minor, len(name)+1, 0)
        buf.extend(('070701' + ''.join('%08x' % f for f in fields) + name + '\0').encode())
        buf.extend(bytes(-len(buf) % 4))
        buf.extend(data)
        buf.extend(bytes(-len(buf) % 4))

    for d in 'bin dev sys proc root modules'.split():
        add(d, 0o40755)
    add('dev/console', 0o20600, major=5, minor=1)
    add('bin/busybox', 0o100755, binary)
    for cmd in 'sh mount insmod sleep switch_root'.split():
        check(cmd.encode() + b'\0' in binary, cmd)
        add('bin/' + cmd, 0o120777, b'busybox')
    init = Path(__file__).with_name('boot-init').read_bytes()
    subprocess.run(['/bin/sh', '-n'], input=init, check=True)
    add('init', 0o100755, init)
    for key, data in mods.items():
        add('modules/' + key + '.ko', 0o100644, data)
    add('modules.order', 0o100644, ''.join('/modules/' + k + '.ko\n' for k in mods).encode())
    add('TRAILER!!!', 0)
    buf.extend(bytes(-len(buf) % 512))
    result = gzip.compress(bytes(buf), mtime=0)
    subprocess.run(['tar', '-tvf', '-'], input=result, check=True)
    return result


if __name__ == '__main__':
    image, version, package, config = kernel()
    initrd = ramdisk(modules(version, package, config))
    for filename, data in [('vmlinuz', image), ('initramfs', initrd)]:
        with tempfile.NamedTemporaryFile(dir=out, delete=False) as f:
            f.write(data)
        Path(f.name).replace(out / filename)
        print(out / filename, len(data), sha(data))
