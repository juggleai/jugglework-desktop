import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

export function checkStatus(status, renderer = false) {
  for (const key of ['Uid', 'Gid']) {
    const ids = status.match(new RegExp(`^${key}:[ \\t]+(.+)$`, 'm'))[1].trim().split(/\s+/);
    assert.deepEqual(ids, Array(4).fill('65534'));
  }
  // A new user namespace can reset the bounding set, but not grant usable caps here.
  for (const cap of renderer ? ['Eff', 'Prm', 'Inh', 'Amb'] : ['Eff', 'Prm', 'Inh', 'Amb', 'Bnd']) {
    assert.match(status, new RegExp(`^Cap${cap}:\\s+0+$`, 'm'));
  }
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^Seccomp:\s+2$/m);
  const filters = Number(status.match(/^Seccomp_filters:\s+([1-9]\d*)$/m)[1]);
  assert(Number.isSafeInteger(filters));
  return filters;
}

export function checkMounts(info) {
  const rows = info.trim().split('\n').map(line => line.split(' '));
  for (const path of ['/', '/tmp']) {
    const matches = rows.filter(row => row[4] === path);
    assert.equal(matches.length, 1);
    const row = matches[0];
    assert(row[5].split(',').includes(path === '/' ? 'ro' : 'rw'));
    if (path === '/tmp') assert.equal(row[row.indexOf('-') + 1], 'tmpfs');
  }
}

export function checkNetwork(devices, links, ipv4, ipv6) {
  assert.deepEqual(devices, ['lo']); // includes down and unnumbered devices
  assert(Array.isArray(links) && links.length === 1 && links[0].ifname === 'lo');
  const lo = links[0];
  assert(lo.link_type === 'loopback' && lo.flags.includes('UP'));
  assert(lo.addr_info.some(a => a.local === '127.0.0.1'));
  for (const a of lo.addr_info) assert(['127.0.0.1', '::1'].includes(a.local));
  const local4 = new Set(['127.0.0.0/8','127.0.0.1','127.255.255.255']);
  for (const routes of [ipv4, ipv6]) {
    assert(Array.isArray(routes));
    for (const r of routes) {
      assert(r.dev === 'lo' && r.table === 'local' && ['local','broadcast'].includes(r.type));
      assert(!r.gateway && !r.via && !r.multipath && !r.nhid);
      assert(routes === ipv4 ? local4.has(r.dst) : r.dst === '::1');
    }
  }
  assert(ipv4.some(r => r.type === 'local' && r.dst === '127.0.0.1'));
}

function ip(...args) {
  const { stdout, stderr, status, error } = spawnSync('/usr/sbin/ip', ['-j', ...args],
    { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  assert(!error && status === 0 && !stderr.length);
  return JSON.parse(stdout);
}

export function boundary() {
  assert(process.platform === 'linux' && process.arch === 'arm64');
  const filters = checkStatus(readFileSync('/proc/self/status', 'utf8'));
  checkMounts(readFileSync('/proc/self/mountinfo', 'utf8'));
  checkNetwork(readdirSync('/sys/class/net'), ip('address','show'),
    ip('-4','route','show','table','all'), ip('-6','route','show','table','all'));
  return filters;
}
