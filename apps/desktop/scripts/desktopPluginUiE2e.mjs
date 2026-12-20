// Node 22+. Run from the repo: node apps/desktop/scripts/desktopPluginUiE2e.mjs
// Sign in through the new test window when prompted. Never reuse a real profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const artifacts = await mkdtemp(path.join(tmpdir(), 'jugglework-plugin-ui-'));
const profile = path.join(artifacts, 'profile');
const registry = path.join(profile, 'desktop-plugins', 'downloaded-dev-v1');
const report = { platform: `${process.platform}-${process.arch}`, screenshots: [], plugins: {}, rendererErrors: [] };
const cases = [
  ['code-review', 'reviews', ['Code Review', '代码审查']],
  ['toon-factory', 'toon-factory', ['Toon Factory', '漫剧工厂']],
  ['jugglegame', 'jugglegame', ['Game Workshop', '游戏工坊']],
];
for (const [id] of cases) report.plugins[id] = [];
const openPort = () => new Promise((resolve, reject) => {
  const server = createServer().once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(error => error ? reject(error) : resolve(port));
  });
});
let port = await openPort();
const vite = await openPort();
if (port === vite) port = await openPort();
assert.notEqual(port, vite);
const cdp = `http://127.0.0.1:${port}`;
const log = createWriteStream(path.join(artifacts, 'launch.log'), { mode: 0o600 });
const child = spawn('pnpm', ['dev'], {
  cwd: desktop, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(vite), JUGGLEWORK_DEV_MODE: '1',
    JUGGLEWORK_ELECTRON_USERDATA: profile, JUGGLEWORK_DATA_DIR: path.join(profile, 'data'),
    XDG_CONFIG_HOME: path.join(profile, 'config'),
    JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT: String(port),
    JUGGLEWORK_ELECTRON_START_URL: `http://localhost:${vite}`, VITE_DEN_BASE_URL: 'https://work.jugglework.cn' },
});
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
let spawnError;
child.on('error', error => { spawnError = error; });
let socket;
function stop(signal = 'SIGTERM') {
  if (child.pid) try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { interrupted.abort(); stop(); });
console.log(`Evidence: ${artifacts}`);

async function wait(label, inspect, ms = 25_000) {
  const end = Date.now() + ms;
  do {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error(`pnpm dev exited (${child.exitCode})`);
    const value = await inspect();
    if (value) return value;
    await delay(250, undefined, { signal: interrupted.signal });
  } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}

const targets = async () => {
  try { return await (await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(1500) })).json(); }
  catch { return []; }
};
const testId = id => `[data-testid="${id}"]`;
const js = JSON.stringify;
// Helpers run solely inside the test-owned renderer. Clicks use CDP input, not IPC.
const dom = `(fn => {
  const visible = e => e && e.getBoundingClientRect().width && e.getBoundingClientRect().height && getComputedStyle(e).visibility !== 'hidden';
  const find = (selector, root = document) => [...root.querySelectorAll(selector)].find(visible);
  const text = (selector, labels, root = document) => [...root.querySelectorAll(selector)].find(e => visible(e) && labels.includes(e.textContent.trim()));
  const card = labels => text('h4', labels)?.closest('button')?.parentElement;
  return fn({ visible, find, text, card });
})`;
let call;
const evaluate = async expression => {
  const response = await call('Runtime.evaluate', { expression, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.result?.description ?? 'Renderer evaluation failed');
  return response.result.value;
};
const query = source => evaluate(`${dom}(${source})`);
const shown = selector => query(`({find}) => Boolean(find(${js(selector)}))`);
async function click(label, findExpression) {
  const { x, y } = await wait(label, () => query(`helpers => {
    const element = (${findExpression})(helpers);
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true') return null;
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = element.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  }`));
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
const clickId = id => click(id, `({find}) => find(${js(testId(id))})`);
const hasMenu = () => shown(testId('app-navigation-more-menu'));
async function more() { if (!await hasMenu()) await clickId('app-rail-more'); }
async function screenshot(name) {
  const { data } = await call('Page.captureScreenshot', { format: 'png' });
  const file = `${name}.png`;
  await writeFile(path.join(artifacts, file), Buffer.from(data, 'base64'));
  report.screenshots.push(file);
}
const registryEntries = () => readFile(path.join(registry, 'registry.json'), 'utf8')
  .then(data => JSON.parse(data).installations, error => { if (error.code === 'ENOENT') return []; throw error; });

try {
  // Select only the exact origin started by this test, never the user's running window.
  const target = await wait('test Electron renderer', async () => (await targets()).find(target =>
    target.type === 'page' && [`http://localhost:${vite}`, `http://127.0.0.1:${vite}`].includes(new URL(target.url).origin)
      && new URL(target.url).pathname === '/'), 90_000);
  const endpoint = new URL(target.webSocketDebuggerUrl);
  assert.equal(endpoint.host, `127.0.0.1:${port}`);
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP connection timeout')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')); }, { once: true });
  });
  let serial = 0;
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { socket.removeEventListener('message', handler); reject(new Error(`CDP timeout: ${method}`)); }, 8000);
    function handler(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer);
      socket.removeEventListener('message', handler);
      if (message.error) reject(new Error(`${method}: ${message.error.message}`));
      else resolve(message.result);
    }
    socket.addEventListener('message', handler);
    socket.send(JSON.stringify({ id, method, params }));
  });
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method !== 'Runtime.exceptionThrown' || report.rendererErrors.length >= 20) return;
    const { exception, stackTrace } = message.params.exceptionDetails;
    // Record code locations and error types, not exception payloads or user content.
    report.rendererErrors.push({ type: exception?.className ?? 'Error', frames: stackTrace?.callFrames.slice(0, 4).map(frame => ({
      file: frame.url.split(/[?#]/)[0].split('/').at(-1), line: frame.lineNumber + 1,
    })) ?? [] });
  });
  await call('Runtime.enable');
  assert.equal(await evaluate('window.__JUGGLEWORK_ELECTRON__?.desktopPluginDevelopment'), true);
  assert.deepEqual(await registryEntries(), []);
  const entry = await wait('desktop navigation or sign-in gate', async () => {
    if (await shown(testId('app-rail-plugins'))) return 'ready';
    if (await evaluate("location.hash.startsWith('#/signin')")) return 'signin';
  });
  if (entry === 'signin') {
    console.log('Sign in in the temporary desktop window, then open a local workspace. No credentials are read by the test.');
    const timeout = Number(process.env.JUGGLEWORK_E2E_SIGNIN_MS ?? 180_000);
    assert.ok(Number.isFinite(timeout) && timeout >= 0 && timeout <= 600_000);
    await wait('interactive sign-in and local workspace', () => shown(testId('app-rail-plugins')), timeout);
  }
  const openPlugins = () => clickId('app-rail-plugins');
  const computer = ['Computer Use', '电脑操作', '计算机使用'];
  await openPlugins();
  await wait('Computer Use plus three catalog cards', () => query(`({card}) => ${js([computer, ...cases.map(c => c[2])])}.every(labels => card(labels))`));
  await screenshot('01-plugin-grid');
  const styles = await query(`({card}) => ${js([computer, ...cases.map(c => c[2])])}.map(labels => {
    const e = card(labels).querySelector('button'); const s = getComputedStyle(e);
    return [e.parentElement.parentElement.className, s.borderRadius, s.padding, s.height, s.textAlign];
  })`);
  for (const style of styles.slice(1)) assert.deepEqual(style, styles[0]);
  report.gridStyle = 'All three catalog cards match Computer Use layout and computed card styles';
  const cardButton = labels => `({card}) => card(${js(labels)})?.querySelector('button')`;
  const detail = testId('catalog-detail-page');
  const back = () => click('return from plugin detail', `({find}) => find(${js(detail + ' button')})`);
  await click('Computer Use card', cardButton(computer));
  await wait('Computer Use detail', () => shown(detail));
  await screenshot('02-computer-use-detail');
  await back();

  for (const [id, route, labels] of cases) {
    const passed = report.plugins[id];
    try {
      const navId = `app-navigation-more-${route}`;
      const pinned = testId(`app-rail-pinned-${route}`);
      assert.equal(await shown(pinned), false);
      await more();
      await wait('More navigation', hasMenu);
      assert.equal(await shown(testId(navId)), false);
      await clickId('app-rail-more');
      await click(`${id} card`, cardButton(labels));
      await wait(`${id} detail`, () => shown(detail));
      await screenshot(`${id}-detail`);
      await back();
      passed.push('matching card style; detail and back; hidden before install');

      const quickAction = `({card,find}) => { const root = card(${js(labels)}); return root && find('button[aria-label]', root); }`;
      await click(`${id} install`, quickAction);
      const installed = await wait(`${id} installed registry`, async () => (await registryEntries()).find(entry => entry.id === id && entry.runtimeReady), 100_000);
      assert.equal(installed.publisher, 'jugglework');
      assert.equal(installed.target, report.platform);
      assert.match(installed.directory, /^[0-9a-f-]{36}$/);
      const installedPath = path.join(registry, 'packages', installed.directory);
      assert.ok((await lstat(path.join(installedPath, '.runtime-proof', 'release.sig'))).isFile());
      passed.push(`downloaded and installed ${installed.version}`);

      // Downloaded plugins are pinned by default; click the actual rail entry.
      await clickId(`app-rail-pinned-${route}`);
      const routeMatch = js(`^#/workspace/[^/]+/${route}(?:[/?]|$)`);
      const direct = await wait(`${id} navigation route`, () => evaluate(`new RegExp(${routeMatch}).test(location.hash) && location.href`));
      passed.push('navigation reached plugin route');
      if (id === 'code-review') {
        const surface = await wait('original Code Review connection or workbench', () => query(`({find,text}) => {
          const page = find('[data-testid="review-page"]');
          if (!page) return null;
          if (find('[data-testid="review-workbench"]', page)) return 'existing GitHub review workbench';
          const setup = find('[data-testid="review-connection-state"]', page);
          const open = setup && text('button', ['Open Connect settings', '打开连接设置'], setup);
          return open && !open.disabled ? 'existing GitHub connection setup' : null;
        }`));
        assert.ok(!(await targets()).some(t => new URL(t.url).hostname.endsWith('.desktop-plugin.invalid')));
        passed.push(surface);
      } else if (id === 'toon-factory') {
        await wait('embedded Toon Factory runtime', async () => await shown(testId('toon-factory-container')) &&
          (await targets()).some(t => new URL(t.url).searchParams.get('desktop') === '1' && new URL(t.url).searchParams.get('jugglework') === '1') &&
          !await shown(`${testId('toon-factory-container')} [role="status"], ${testId('toon-factory-container')} [role="alert"]`));
      } else {
        await wait('Game Workshop local service ready', () => query(`({find,text}) => {
          const root = find(${js(testId('jugglegame-surface'))});
          const button = root && text('button', ['New game', '新建游戏'], root);
          return !!button && !button.disabled && !find(${js(testId('jugglegame-blocked'))});
        }`));
      }
      passed.push('started from navigation');
      await screenshot(`${id}-launched`);

      await openPlugins();
      await click(`${id} installed actions`, quickAction);
      await click(`${id} uninstall`, `({text}) => text('[role="menuitem"]', ['Uninstall', '卸载'])`);
      await wait(`${id} registry removal`, async () => !(await registryEntries()).some(entry => entry.id === id));
      await wait(`${id} package files removed`, () => lstat(installedPath).then(() => false, error => { if (error.code === 'ENOENT') return true; throw error; }));
      await wait(`${id} install action restored`, () => query(`({card}) => ['Install plugin', '安装插件'].includes(card(${js(labels)})?.querySelector('button[aria-label]')?.getAttribute('aria-label'))`));
      assert.equal(await shown(pinned), false);
      await more();
      await wait('More navigation after uninstall', hasMenu);
      assert.equal(await shown(testId(navId)), false);
      passed.push('uninstalled; package and navigation entry removed');
      await evaluate(`location.hash = ${js(new URL(direct).hash)}`);
      await wait(`${id} direct route redirects to session`, () => evaluate(`location.hash.startsWith('#/workspace/') && location.hash.includes('/session') && location.href !== ${js(direct)}`));
      passed.push('direct route redirected after uninstall');
      await screenshot(`${id}-blocked`);
      await openPlugins();
    } catch (error) {
      passed.push(`FAILED: ${error.message}`);
      const actual = await evaluate('location.hash.split("?")[0]').catch(() => '');
      if (actual) passed.push(`Route at failure: ${actual.replace(/(\/workspace\/|\/session\/)[^/]+/g, '$1<id>')}`);
      await screenshot(`${id}-failure`).catch(() => {});
      // Do not let a failed case run later lifecycle steps against stale UI state.
      throw error;
    }
  }
  assert.deepEqual(await registryEntries(), []);
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  socket?.close();
  stop();
  if (child.pid) {
    await delay(1500);
    stop('SIGKILL');
  }
  log.end();
  // Keep evidence, not the profile (which may contain an interactive sign-in).
  await rm(profile, { recursive: true, force: true });
  await writeFile(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
