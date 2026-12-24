import test from 'node:test';
import assert from 'node:assert/strict';
import { request, reply } from './protocol.mjs';
import { checkStatus, checkMounts, checkNetwork } from './checks.mjs';

function parse(text, chunk = Infinity) {
  const input = Buffer.from(text);
  let pos = 0;
  return request(buf => {
    const n = input.copy(buf, 0, pos, pos + Math.min(chunk, buf.length));
    pos += n;
    return n;
  });
}

test('LF terminates without EOF, including fragmented UTF-8', () => {
  for (const msg of [{ protocol: 1, preflight: true }, { protocol: 1, html: '字:"\n:' }]) {
    assert.deepEqual(parse(JSON.stringify(msg) + '\n', 1), msg);
  }
});

test('bad envelopes, duplicate keys, truncation, oversized and invalid UTF-8 fail', () => {
  const ok = '{"protocol":1,"preflight":true}';
  for (const bad of [ok, ok+'\n'+ok+'\n', ok+' '.repeat(65536)+'\n',
    '{"protocol":1,"html":""}\n', '{"protocol":1,"html":"a","html":"b"}\n',
    '{"protocol":1,"html":"a","preflight":true}\n', ok.replace('1','2')+'\n',
    ok.replace('true','false')+'\n', Buffer.from([255,10])]) assert.throws(() => parse(bad));
});

test('big-endian byte count and short writes', () => {
  const bytes = Buffer.alloc(258, 199), parts = [];
  reply(bytes, b => { parts.push(b.subarray(0, 3)); return Math.min(3, b.length); });
  assert.deepEqual(Buffer.concat(parts), Buffer.concat([Buffer.from([0,0,1,2]), bytes]));
  assert.throws(() => reply(bytes, () => 0));
});

test('all IDs, capabilities and active seccomp required', () => {
  const status = ['Uid','Gid'].map(k => `${k}: 65534 65534 65534 65534`).concat(
    ['Eff','Prm','Inh','Amb','Bnd'].map(k => `Cap${k}: 0000`),
    'NoNewPrivs: 1','Seccomp: 2','Seccomp_filters: 1').join('\n');
  assert.equal(checkStatus(status), 1);
  for (const field of ['65534','CapEff: 0000','NoNewPrivs: 1','Seccomp: 2','Seccomp_filters: 1']) {
    assert.throws(() => checkStatus(status.replace(field, '0')));
  }
});

test('read-only root and writable scratch required', () => {
  const mounts = '1 0 0:1 / / ro - squashfs root ro\n2 1 0:2 / /tmp rw - tmpfs tmpfs rw';
  checkMounts(mounts);
  for (const bad of [mounts.replace('ro','rw'), mounts.replace('tmpfs','ext4')]) assert.throws(() => checkMounts(bad));
});

test('down interfaces, nonlocal and default routes in either family fail', () => {
  const links = [{ ifname:'lo', link_type:'loopback', flags:['UP'], addr_info:[{local:'127.0.0.1'}] }];
  const local = { dev:'lo', table:'local', type:'local', dst:'127.0.0.1' };
  checkNetwork(['lo'], links, [local], [{...local,dst:'::1'}]);
  assert.throws(() => checkNetwork(['lo','eth0'], links, [local], []));
  for (const r of [{...local,dst:'default'}, {...local,table:42}, {...local,dst:'10.0.0.0/8'}]) {
    assert.throws(() => checkNetwork(['lo'], links, [local,r], []));
    assert.throws(() => checkNetwork(['lo'], links, [local], [r]));
  }
});
