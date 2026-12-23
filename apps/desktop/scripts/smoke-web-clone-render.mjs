import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPublicSpa } from '../electron/web-clone-render.mjs';
import * as collector from '../electron/web-clone-collector.mjs';

const electron = createRequire(import.meta.url)('electron');
const profile = mkdtempSync(join(tmpdir(), 'jw-web-clone-smoke-'));
let phase = 'app ready';
electron.app.setPath('userData', profile);
electron.app.setPath('sessionData', profile);
electron.app.on('window-all-closed', () => {});
const watchdog = setTimeout(() => {
  console.error(`Electron fixture timed out: ${phase}`);
  electron.app.exit(1);
}, 18_000);
electron.app.once('quit', () => { clearTimeout(watchdog); rmSync(profile, { recursive: true, force: true }); });
void electron.app.whenReady().then(async () => {
try {
  const requested = [];
  const fixture = {
    ...collector,
    planPublicRequest: async url => ({ url }),
    downloadHtml: async () => '<title>Public exhibit</title><style>main{display:grid;grid-template-columns:1fr 1fr;gap:32px}@media(max-width:600px){main{grid-template-columns:1fr;gap:12px}}</style><body><div id="app"></div><script type="module" src="/assets/page.js"></script></body>',
    downloadPublicResource: async ({ url }) => {
      requested.push(url);
      assert.equal(url, 'https://www.example.com/assets/page.js');
      return 'document.querySelector("#app").innerHTML = "<main><h1>Rendered exhibit</h1></main>"; fetch("/api/settings").catch(() => {});';
    },
  };
  const run = (confirm, c = fixture) => renderPublicSpa({ raw: 'https://www.example.com/', collector: c, electron, confirm, signal: AbortSignal.timeout(15_000) });
  phase = 'confirmation';
  await assert.rejects(run(async () => false), /未确认/);
  assert.deepEqual(requested, []);
  await assert.rejects(run(async () => assert.fail('static page must not prompt'), { ...fixture, downloadHtml: async () => '<body><h1>Static</h1></body>' }), /只有明确/);
  phase = 'render';
  const evidence = await run(async url => url === 'https://www.example.com/');
  assert.equal(evidence.kind, 'public-rendered-layout');
  assert.equal(evidence.text, 'Rendered exhibit');
  assert.ok(evidence.blocks.some(block => block.tag === 'h1' && block.box[2] > 0));
  assert.deepEqual(evidence.samples.map(sample => sample.viewport), [[1440, 900], [390, 844]]);
  assert.deepEqual(evidence.samples.map(sample => sample.blocks.find(block => block.tag === 'main')?.gap), ['32px', '12px']);
  assert.deepEqual(requested, ['https://www.example.com/assets/page.js']);
  assert.equal(electron.BrowserWindow.getAllWindows().length, 0);
  console.log('Web clone Electron fixture passed');
  electron.app.exit(0);
} catch (error) {
  console.error(error);
  electron.app.exit(1);
}
});
