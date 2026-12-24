import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { targetPackages } from './prepare-deps.mjs';

const lock = () => JSON.parse(readFileSync(new URL('./package-lock.json', import.meta.url)));

test('guest pins and Linux ARM64 glibc native dependencies', () => {
  const tree = new Map(targetPackages(lock()));
  for (const [name, version] of Object.entries({ '@hyperframes/producer': '0.10.67',
    'puppeteer-core': '25.13.0', linkedom: '0.18.12' })) {
    assert.equal(tree.get(`node_modules/${name}`), version);
  }
  for (const name of ['@esbuild/linux-arm64', '@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64']) {
    assert.ok(tree.has(`node_modules/${name}`), name);
  }
  for (const path of tree.keys()) assert.doesNotMatch(path, /darwin|linuxmusl|linux-x64|wasm32|@emnapi\/runtime/);
});

test('reject non-registry sources and missing integrity before installation', () => {
  const data = lock();
  const pkg = data.packages['node_modules/linkedom'];
  const url = pkg.resolved;
  pkg.resolved = 'https://registry.npmjs.org.invalid/linkedom.tgz';
  assert.throws(() => targetPackages(data), /Unexpected source/);
  pkg.resolved = url;
  delete pkg.integrity;
  assert.throws(() => targetPackages(data), assert.AssertionError);
});
