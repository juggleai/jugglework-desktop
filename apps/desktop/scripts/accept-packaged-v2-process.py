"""Darwin evidence: inspect only the launched PID or its descendants, never argv."""
import ctypes
import hashlib
import json
import os
import subprocess
import sys


def image(pid):
    buf = ctypes.create_string_buffer(4096)
    n = lib.proc_pidpath(pid, buf, len(buf))
    return os.fsdecode(buf.value) if n > 0 else None


def descendants(root):
    rows = subprocess.check_output(['/bin/ps', '-axo', 'pid=,ppid='], text=True)
    pairs = [tuple(map(int, row.split())) for row in rows.splitlines()]
    seen = {root}
    while True:
        expanded = seen.union(pid for pid, parent in pairs if parent in seen)
        if expanded == seen:
            return seen - {root}
        seen = expanded


if __name__ == '__main__':
    mode, root, expected = sys.argv[1:]
    root = int(root)
    lib = ctypes.CDLL('/usr/lib/libproc.dylib')
    assert mode in ('self', 'descendant') and root > 1
    candidates = {root} if mode == 'self' else descendants(root)
    pid, = [p for p in candidates if image(p) == expected]
    with open(expected, 'rb') as f:
        stat = os.fstat(f.fileno())
        # The vnode backing a live text mapping must match the hashed FD.
        txt = subprocess.check_output(['/usr/sbin/lsof', '-nP', '-a', '-p', str(pid),
                                      '-d', 'txt', '-F', 'fDin'], text=True)
        entries = [dict((line[0], line[1:]) for line in record.splitlines() if line)
                   for record in txt.split('ftxt\n')[1:]]
        assert any(e.get('n') == expected and int(e['i']) == stat.st_ino and
                   int(e['D'], 16) == stat.st_dev for e in entries), 'text mapping mismatch'
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(block)
        assert image(pid) == expected and os.path.samestat(stat, os.stat(expected))
        if mode == 'descendant':
            assert pid in descendants(root)
    print(json.dumps(dict(pid=pid, path=expected, sha256=digest.hexdigest(), inode=str(stat.st_ino))))
