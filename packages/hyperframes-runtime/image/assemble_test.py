"""Run python3 -B assemble_test.py after sh squashfs-build.sh."""
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
import assemble as a


class Assembly(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=a.WORK)
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.root, self.node, self.deps = base/'root', base/'node', base/'node_modules'
        self.guest = Path(__file__).resolve().parents[1]/'guest'
        for d in ('proc','sys','dev','run','tmp','var'):
            (self.root/d).mkdir(parents=True)
        # Synthetic program headers only; never run these files.
        header = struct.pack('<16sHHIQQQI6H', b'\x7fELF\2\1\1', 2,183,1,0,64,0,0,64,56,1,0,0,0)
        binary = header + struct.pack('<II6Q',1,5,0,0,0,120,120,4096)
        for n in (*a.PROGRAMS[1:-1], 'usr/lib/systemd/systemd', 'etc/passwd', 'etc/group',
                  *[a.SYSTEM+unit for unit in a.BOOT], a.LIB+'libseccomp.so.2', a.LIB+'libfontconfig.so.1',
                  'etc/debian_version','etc/fonts/fonts.conf','usr/share/fonts/test.ttf',
                  'usr/lib/chromium/resources.pak','usr/lib/chromium/locales/en-US.pak'):
            p = self.root/n
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(binary)
            p.chmod(0o755)
        (self.root/'sbin').mkdir()
        (self.root/'sbin/init').symlink_to('/usr/lib/systemd/systemd')
        self.node.write_bytes(binary)
        self.node.chmod(0o755)
        for n in ('@hyperframes/producer','linkedom','puppeteer-core'):
            d = self.deps/n
            d.mkdir(parents=True)
            (d/'package.json').write_text('{"version":"0.10.67"}')
            (d/'index.js').write_text('export {}')

    def stage(self):
        return a.stage(self.root,self.node,self.deps,self.guest)

    def test_roundtrip(self):
        t = self.stage()
        t.add('Case', b'A')
        t.add('case', b'B')
        out = a.WORK/(self.root.parent.name+'.img')
        self.addCleanup(out.unlink, missing_ok=True)
        a.pack(t, out)
        def read(n):
            return subprocess.check_output([a.WORK/'unsquashfs','-cat',out,n])
        self.assertEqual((read('Case'),read('case')), (b'A',b'B'))
        self.assertEqual(read(a.APP+'/service.mjs'), (self.guest/'service.mjs').read_bytes())
        self.assertIn(b'/tmp tmpfs rw,nosuid,nodev,mode=1777',read('etc/fstab'))
        self.assertFalse((self.root/'opt').exists())

    def test_transitive(self):
        (self.deps/'linkedom/package.json').write_text('{"dependencies":{"missing-lib":"*"}}')
        with self.assertRaisesRegex(ValueError,'missing-lib'):
            self.stage()

    def test_arch(self):
        with self.node.open('r+b') as f:
            f.seek(18)
            f.write(b'\x3e\0')
        with self.assertRaisesRegex(ValueError,'node'):
            self.stage()

    def test_mount(self):
        (self.root/'etc/fstab').write_text('/dev/vda / ext4 rw 0 0')
        with self.assertRaisesRegex(ValueError,'fstab'):
            self.stage()

    def test_link(self):
        (self.deps/'escape').symlink_to('../service.mjs')
        with self.assertRaisesRegex(ValueError,'escape'):
            self.stage()

    def test_library(self):
        (self.root/a.LIB/'libseccomp.so.2').unlink()
        with self.assertRaisesRegex(ValueError,'libseccomp'):
            self.stage()

    def test_coldplug(self):
        (self.root/a.SYSTEM/'sysinit.target.wants/systemd-udev-trigger.service').unlink()
        with self.assertRaisesRegex(ValueError,'udev-trigger'):
            self.stage()


if __name__ == '__main__':
    unittest.main()
