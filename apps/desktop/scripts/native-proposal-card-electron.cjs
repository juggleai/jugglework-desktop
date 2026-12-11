// Launched only as a separate Electron application by the Bun harness.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.cwd();
const { url, config, expectedState, preview } = JSON.parse(readFileSync(join(dir, 'input.json')));
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.setAppLogsPath(join(dir, 'logs'));
app.setActivationPolicy?.('prohibited');
app.disableHardwareAcceleration();

async function until(fn, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: {
    partition: 'proposal-card', sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
  } });
  const wc = win.webContents;
  const proposals = `workspace/${encodeURIComponent(config.workspaceId)}/native-actions/proposals`;
  const endpoint = `${proposals}/${encodeURIComponent(config.proposalId)}`;
  const allowed = new Set([
    `GET ${url}`, `GET ${url}card.js`, `GET ${url}${proposals}?sessionId=${encodeURIComponent(config.sessionId)}`,
    `POST ${url}ready-to-click`, `POST ${url}${endpoint}/claim`, `POST ${url}${endpoint}/complete`,
  ]);
  wc.session.webRequest.onBeforeRequest((r, done) => done({ cancel: !allowed.has(`${r.method} ${r.url}`) }));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', e => e.preventDefault());
  await win.loadURL(url);
  const evaluate = js => wc.executeJavaScript(js);
  await evaluate(`window.mount(${JSON.stringify(config)})`);
  const selector = `[data-native-action=${JSON.stringify(config.proposalId)}]`;
  const card = `document.querySelector(${JSON.stringify(selector)})`;
  const button = `Array.from(${card}?.querySelectorAll('button') ?? []).find(b => !b.disabled && b.textContent === 'Send')`;
  await until(() => evaluate(`!!(${button})`), 'enabled Send button');
  const before = await evaluate(`${card}.innerText`);
  for (const value of ['Needs your confirmation', preview.to.name, preview.text]) assert.ok(before.includes(value), 'Pending preview mismatch');
  const beforeWrites = await evaluate('readSink()');
  assert.deepEqual(beforeWrites, []);
  await evaluate(`fetch('ready-to-click', {method:'POST'}).then(r => { if (!r.ok) throw Error('Premature proposal transition'); })`);
  // Activate the rendered button twice in the same task. DOM activation works in a
  // hidden window without waiting for OS focus/compositor input or invoking React directly.
  await evaluate(`(() => { const b = ${button}; if (!(b instanceof HTMLButtonElement) || !b.getClientRects().length) throw Error('Missing rendered Send button'); b.click(); b.click(); })()`);
  const receipt = await until(() => evaluate(`${card}?.querySelector('li')?.innerText`), 'card receipt').catch(async error => {
    console.error('Card after input:', await evaluate(`${card}?.innerText`)); throw error;
  });
  assert.ok(receipt.startsWith(expectedState === 'succeeded' ? 'Succeeded · Send message' : 'Failed · Send message'));
  assert.equal(await evaluate(`${card}.querySelectorAll('button').length`), 0);
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ electron: process.versions.electron, writesBeforeClick: beforeWrites.length, writes: await evaluate('readSink()'), receipt }));
  win.destroy(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
