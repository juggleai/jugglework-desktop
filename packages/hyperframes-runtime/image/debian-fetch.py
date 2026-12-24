"""Fetch trixie arm64 into a private cache. Trust Debian HTTPS + Release SHA256."""
import concurrent.futures as futures
import hashlib
import lzma
from pathlib import Path
import re
import subprocess
import sys

base = 'https://deb.debian.org/debian/'
dest = Path(sys.argv[1]).absolute()
debs = dest / 'debs'
debs.mkdir(mode=0o700, parents=True, exist_ok=True)


def valid(path, digest, size):
    if not path.is_file() or path.stat().st_size != int(size):
        return False
    sha = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            sha.update(block)
    return sha.hexdigest() == digest


def get(remote, path, digest=None, size=None):
    if digest and valid(path, digest, size):
        return path
    tmp = path.with_suffix('.part')
    subprocess.run(['curl', '-q', '-fsS', '--proto', '=https', '--retry', '2',
                    '--connect-timeout', '10', '--max-time', '180', '-o', str(tmp),
                    base + remote], check=True)
    if digest and not valid(tmp, digest, size):
        raise ValueError('SHA256/size mismatch: ' + remote)
    tmp.replace(path)
    return path


def index():
    release = get('dists/trixie/Release', dest / 'Release').read_text()
    if '\nCodename: trixie\n' not in release:
        raise ValueError('Unexpected release')
    digest, size = re.search(r'^ ([0-9a-f]{64})\s+(\d+) main/binary-arm64/Packages\.xz$',
                             release, re.M).groups()
    path = get('dists/trixie/main/binary-arm64/Packages.xz', dest / 'Packages.xz', digest, size)
    with lzma.open(path, 'rt') as f:
        for para in f.read().split('\n\n'):
            fields = dict(line.split(': ', 1) for line in para.splitlines()
                          if not line.startswith(' ') and ': ' in line)
            if fields.get('Architecture') in ('all', 'arm64'):
                yield fields['Package'], fields


def names(expr):
    return [part.strip().split()[0].split(':')[0] for part in expr.split('|') if part.strip()]


def resolve(packages):
    selected = set('chromium chromium-sandbox ffmpeg iproute2 systemd systemd-sysv udev '
                   'linux-image-arm64 initramfs-tools kmod busybox e2fsprogs ca-certificates '
                   'fonts-liberation fonts-noto-cjk dbus apt base-files'.split())
    providers = {}
    for name, p in packages.items():
        if p.get('Essential') == 'yes' or p.get('Priority') == 'required':
            selected.add(name)
        for virtual in p.get('Provides', '').split(','):
            for v in names(virtual):
                providers.setdefault(v, []).append(name)
    queue = sorted(selected)
    for name in queue:
        for field in ['Pre-Depends', 'Depends']:
            for expr in packages[name].get(field, '').split(','):
                if not expr:
                    continue
                choices = names(expr)
                options = [v for v in choices if v in packages]
                for v in choices:
                    options.extend(providers.get(v, []))
                if not options:
                    raise ValueError((name, expr))
                if selected.isdisjoint(options):
                    selected.add(options[0])
                    queue.append(options[0])
    return sorted((packages[n] for n in selected), key=lambda p: -int(p['Size']))


def fetch(p):
    return get(p['Filename'], debs / Path(p['Filename']).name, p['SHA256'], p['Size'])


plan = resolve(dict(index()))
print(len(plan), 'packages, bytes:', sum(int(p['Size']) for p in plan), flush=True)
(dest / 'SHA256SUMS').write_text(''.join(f"{p['SHA256']}  debs/{Path(p['Filename']).name}\n" for p in plan))
with futures.ThreadPoolExecutor(12) as pool:
    jobs = [pool.submit(fetch, p) for p in plan]
    for job in futures.as_completed(jobs):
        if job.exception():
            print(job.exception(), flush=True)
verified = [j.result() for j in jobs if not j.exception()]
print('Verified:', len(verified), sum(p.stat().st_size for p in verified))
if len(verified) != len(plan):
    sys.exit(1)
