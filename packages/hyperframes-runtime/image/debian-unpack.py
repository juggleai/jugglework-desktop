"""Stage verified data archives only, using macOS bsdtar. No maintainer scripts."""
import hashlib
from pathlib import Path
import subprocess
import sys

cache = Path(sys.argv[1]).absolute()
root = cache / 'rootfs'
root.mkdir(mode=0o700)
lines = (cache / 'SHA256SUMS').read_text().splitlines()
for line in lines:
    digest, relative = line.split('  ', 1)
    path = cache / relative
    if path.parent != cache / 'debs' or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(relative)
    with subprocess.Popen(['tar', '-xOf', str(path), 'data.tar.*'], stdout=subprocess.PIPE) as src:
        subprocess.run(['tar', '--no-same-owner', '-xf', '-', '-C', str(root)],
                       stdin=src.stdout, check=True)
        if src.wait():
            raise ValueError(relative)
print('Extracted', len(lines), 'packages')
for name in ['usr/lib/chromium/chromium', 'usr/bin/ffmpeg', 'usr/sbin/ip',
             'usr/lib/systemd/systemd', 'usr/lib/systemd/systemd-udevd', 'boot/vmlinuz-*']:
    print(next(root.glob(name)))
mods = list((root / 'usr/lib/modules').rglob('*.ko*'))
print(len(mods), 'modules', [p.name for p in mods if p.name.split('.')[0] in
      ('virtio_blk', 'virtio_pci', 'virtio_net', 'virtiofs', 'ext4')])
