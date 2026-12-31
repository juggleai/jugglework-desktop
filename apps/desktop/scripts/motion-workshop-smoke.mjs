// Run with node apps/desktop/scripts/motion-workshop-smoke.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

async function launch() {
  const { build } = await import('esbuild');
  const { default: binary } = await import('electron');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'motion-smoke-'));
  const profile = join(root, 'profile');
  try {
    mkdirSync(profile);
    await build({
      absWorkingDir: resolve(import.meta.dirname, '../../app'),
      stdin: { loader: 'tsx', resolveDir: resolve(import.meta.dirname, '../../app/src'), contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { MotionWorkshopPage } from './react-app/shell/motion-workshop-page';
        import { setLocale } from './i18n';
        setLocale('zh');
        import { WorkspaceMotionPanel } from './react-app/domains/session/chat/session-motion-panel';
        import { releaseTemplate } from './react-app/domains/session/chat/motion-project';
        const root = createRoot(document.querySelector('main'));
        const video = { title: '隔离工程', projectId: 'demo', path: ${JSON.stringify(root)} };
        window.seed = releaseTemplate(video.projectId);
        const client = {
          motionProject: (id, command) => window.fixture.read(id, command),
          motionAssets: async () => ({paths: []}), motionExport: async () => ({job: null}),
        };
        const unexpected = () => { throw Error('Unexpected navigation'); };
        function Editor({item}) {
          const [expanded, setExpanded] = useState(false);
          return <div data-smoke-host style={{width: 900, height: 750}}>
            <WorkspaceMotionPanel client={client} workspaceId={item.path} projectId={item.projectId}
              expanded={expanded} onToggleExpanded={() => setExpanded(current => !current)} />
          </div>;
        }
        root.render(<MotionWorkshopPage videos={[video]} busy={false} error={null} onCreate={unexpected}
          onOpen={item => root.render(<Editor item={item} />)} />);
      ` },
      jsx: 'automatic', bundle: true, outfile: join(root, 'renderer.js'),
    });
    writeFileSync(join(root, 'index.html'), `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'">
      <main></main><script src="renderer.js"></script>`);
    writeFileSync(join(root, 'preload.cjs'), `
      const {contextBridge, ipcRenderer} = require('electron');
      contextBridge.exposeInMainWorld('fixture', {read: (id, cmd) => ipcRenderer.invoke('read', id, cmd)});`);
    const result = spawnSync(binary, [`--user-data-dir=${profile}`, '--disable-background-networking',
      '--use-mock-keychain', fileURLToPath(import.meta.url)], {
      cwd: root, stdio: 'inherit', timeout: 35000,
      env: { HOME: root, CFFIXED_USER_HOME: root, TMPDIR: root, MOTION_SMOKE_DIR: root },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `Electron exited ${result.status ?? result.signal}`);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Runs inside the sandboxed renderer. Do not trigger focus, reload or manually refresh.
async function inspect(title, frame, message, action) {
  const $ = selector => document.querySelector(selector);
  const seek = 'input[aria-label="播放位置"]';
  const field = 'input[name="title"]';
  const panel = 'section[aria-label="分镜编辑器"]';
  const start = performance.now();
  async function until(condition) {
    while (!condition()) {
      if (performance.now() - start > 7500) throw Error(`${title}: ${document.body.innerText.slice(0, 400)}`);
      await new Promise(requestAnimationFrame);
    }
  }
  function input(selector, value) {
    const el = $(selector);
    if (el.disabled) throw Error(`Disabled: ${selector}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (action === 'open') {
    await until(() => $('h1')?.innerText === '视频动效工坊' && $('li [title="隔离工程"]'));
    $('li [title="隔离工程"]').closest('button').click();
    await until(() => $(seek));
    window.originalPanel = $(panel);
    input(seek, String(frame));
  }
  if (action === 'edit') input(field, title);
  if (action === 'toggle') {
    const host = $('[data-smoke-host]');
    const button = $(`${panel} header button[aria-expanded]`);
    const preview = $(`${panel} .motion-preview`);
    const inspector = $(`${panel} aside`);
    const sideBySide = () => inspector.getBoundingClientRect().left >= preview.getBoundingClientRect().right;
    const originalField = $(field);
    if (sideBySide()) throw Error('Collapsed layout is not stacked');
    button.click();
    await until(() => button.getAttribute('aria-expanded') === 'true' && sideBySide());
    if (document.querySelector('dialog') || $(panel).getBoundingClientRect().width !== host.clientWidth ||
        $(field) !== originalField || $(field).value !== title || Number($(seek).value) !== frame) {
      throw Error('Expansion did not preserve the editor inside its host');
    }
    host.style.width = '650px';
    await until(() => !sideBySide());
    host.style.width = '900px';
    button.click();
    await until(() => button.getAttribute('aria-expanded') === 'false' && !sideBySide());
  }
  if (action === 'format') {
    for (const [label,value,expected] of [['画幅','9:16','720 × 1280'],['导出分辨率','1080','1080 × 1920'],['画幅','1:1','1080 × 1080'],['画幅','16:9','1920 × 1080']]) {
      const select = $(`select[aria-label="${label}"]`);
      select.value = value;
      select.dispatchEvent(new Event('change', {bubbles:true}));
      await until(()=>document.body.innerText.includes(expected) && !select.matches(':disabled'));
      console.log(expected);
    }
  }
  if (action === 'discard') $('button[type="reset"]').click();
  await until(() => $(field)?.value === title && Number($(seek).value) === frame &&
    [...document.querySelectorAll(`${panel} [role="group"]`)].some(el => el.innerText === title && el.getClientRects().length) &&
    document.body.innerText.includes(message));
  if (!window.originalPanel || window.originalPanel !== $(panel) || document.hidden) throw Error('Panel replaced or hidden');
  if (action === 'discard' && $('button[type="reset"]')) throw Error('Draft still active');
  return { stageAndInput: title, frame, message, samePanel: true, elapsedMs: Math.round(performance.now() - start) };
}

async function run(app, BrowserWindow, ipcMain) {
  const root = process.env.MOTION_SMOKE_DIR;
  assert.equal(app.getPath('userData'), join(root, 'profile'));
  app.setPath('sessionData', app.getPath('userData'));
  await app.whenReady();
  console.log('Electron', process.versions.electron, 'Chrome', process.versions.chrome, 'Node', process.versions.node, process.arch);
  const win = new BrowserWindow({ show: false, width: 1024, height: 900,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, preload: join(root, 'preload.cjs') } });
  const web = win.webContents;
  web.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith('file:') }));
  const file = join(root, 'motion.json');
  let reads = 0, invalid = 0;
  ipcMain.handle('read', (_, id, command) => {
    if (id !== root) { invalid++; throw Error('Unexpected workspace'); }
    if (command !== undefined) {
      const key = 'aspectRatio' in command ? 'aspectRatio' : 'resolution';
      if (command.revision !== project.revision || command.projectId !== project.id || command.sceneId !== project.scenes[1].id ||
          !(key === 'aspectRatio' ? ['9:16','1:1','16:9'] : [1080]).includes(command[key])) {
        invalid++; throw Error('Unexpected format command');
      }
      project[key] = command[key];
      project.revision++;
      publish();
    }
    reads++;
    return JSON.parse(readFileSync(file, 'utf8'));
  });
  await win.loadFile(join(root, 'index.html'));
  const project = await web.executeJavaScript('window.seed');
  const publish = () => writeFileSync(file, JSON.stringify(project));
  async function check(...args) {
    const result = await web.executeJavaScript(`(${inspect})(...${JSON.stringify(args)})`);
    console.log({ ...result, reads, revision: project.revision });
    assert.equal(invalid, 0);
  }
  publish();
  await check(project.scenes[1].title, 100, '', 'open');
  project.scenes[0].frames = 60;
  project.scenes[1].title = 'Agent A';
  publish(); // Same revision, different content; retain second shot + 10 frames.
  await check('Agent A', 70, '已同步工程修改');
  await check('本地草稿', 70, '保存后可继续操作时间轴', 'edit');
  await check('本地草稿', 70, '保存后可继续操作时间轴', 'toggle');
  project.revision++;
  project.scenes[1].title = 'Agent B';
  publish();
  await check('本地草稿', 70, '已保留草稿');
  await check('Agent B', 70, '已同步工程修改', 'discard');
  await check('Agent B', 70, '已保存', 'format');
  assert.equal(project.resolution,1080);
  assert.equal(project.aspectRatio,'16:9');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), project);
  console.log('PASS motion-workshop');
}

if (process.versions.electron) {
  const { app, BrowserWindow, ipcMain } = await import('electron');
  run(app, BrowserWindow, ipcMain).then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
} else {
  await launch();
}
