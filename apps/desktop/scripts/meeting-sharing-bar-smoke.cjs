// Run with Node: node apps/desktop/scripts/meeting-sharing-bar-smoke.cjs
// A hidden, synthetic Electron window; no app bootstrap, network, media or account state.
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

if (!process.versions.electron) {
  const electron = require('electron');
  const profile = mkdtempSync(join(tmpdir(), 'jw-sharing-bar-'));
  try {
    const result = spawnSync(electron, [__filename, `--user-data-dir=${profile}`], {
      stdio: 'inherit', timeout: 30_000, killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  if (!profile) throw new Error('Launch this smoke test with Node to create an isolated profile.');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.on('window-all-closed', () => {}); // Keep running between isolated fixtures.
  app.whenReady().then(() => runSmoke(BrowserWindow)).then(
    pass => app.exit(pass ? 0 : 1),
    error => { console.error(error); app.exit(1); },
  );
}

function loadFixtures() {
  const appRoot = resolve(__dirname, '../../app');
  const meeting = join(appRoot, 'src/react-app/domains/meeting');
  const requireApp = createRequire(join(appRoot, 'package.json'));
  const ts = requireApp('typescript');
  const React = requireApp('react');
  const { renderToStaticMarkup } = requireApp('react-dom/server');

  const parse = name => {
    const file = join(meeting, name);
    return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  };
  function locate(node, predicate) {
    return predicate(node) ? node : ts.forEachChild(node, child => locate(child, predicate));
  }
  function compile(source, scope) {
    const { outputText } = ts.transpileModule(source, {
      fileName: 'fixture.tsx', compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
    });
    return new Function('React', ...Object.keys(scope), outputText)(React, ...Object.values(scope));
  }

  // Use the actual JSX and permission notice without importing the live meeting/store modules.
  const room = parse('meeting-room.tsx');
  const variable = name => locate(room, node => ts.isVariableDeclaration(node) && node.name.getText() === name);
  const compact = variable('compactContent').initializer;
  const fullNotice = locate(variable('content'), node => {
    if (!ts.isConditionalExpression(node)) return false;
    const notice = ts.skipParentheses(node.whenTrue);
    return ts.isJsxSelfClosingElement(notice) && notice.tagName.getText() === 'MeetingPermissionNotice';
  });
  const notice = locate(parse('permission-notice.tsx'), node =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'MeetingPermissionNotice');
  const Icon = () => React.createElement('svg', { viewBox: '0 0 20 20', 'aria-hidden': true },
    React.createElement('circle', { cx: 10, cy: 10, r: 8, fill: 'currentColor' }));
  const MeetingPermissionNotice = compile(`${notice.getText().replace(/^export /, '')}\nreturn MeetingPermissionNotice;`, {
    useState: React.useState, MeetingIcon: Icon, window: { __JUGGLEWORK_ELECTRON__: { meta: { platform: 'darwin' } } },
  });
  const render = (jsx, { sharing, all, control, message = '', error = null }) => {
    const noop = () => {};
    return renderToStaticMarkup(compile(`return (${jsx.getText()});`, {
      sharing, busy: false, deviceBusy: false, message,
      s: { mic: true, camera: true, phase: 'joined', error },
      annotation: { control, active: !!control && !control.disabled, toggle: noop,
        participants: all ? { allowed: true, toggle: noop } : null },
      Icon, MeetingPermissionNotice, focusWindow: noop,
    }));
  };
  return { render, compact, fullNotice, css: readFileSync(join(meeting, 'meeting.css'), 'utf8') };
}

async function runSmoke(BrowserWindow) {
  const { render, compact, fullNotice, css } = loadFixtures();
  const detail = '屏幕共享权限错误：' + '合成夹具长错误详情 '.repeat(80) + '完整详情结尾';
  const cases = [
    { name: 'standard/base controls', width: 620, height: 56, sharing: true, all: false },
    { name: 'standard/all controls', width: 620, height: 56, sharing: true, all: true },
    { name: 'narrow/all controls', width: 360, height: 56, sharing: true, all: true },
    { name: 'narrow/all controls/local error', width: 360, height: 56, sharing: true, all: true, message: detail },
    { name: 'narrow/all controls/store error', width: 360, height: 56, sharing: true, all: true, error: detail },
    { name: 'narrow/disabled annotation with all controls', width: 360, height: 56, sharing: true, all: true,
      control: { label: '标注不可用', title: '准备标注超时。请恢复共享窗口后重新共享。', disabled: true } },
    { name: 'non-sharing mini', width: 260, height: 82, sharing: false, all: false },
    { name: 'non-sharing mini/error', width: 260, height: 82, sharing: false, all: false, error: detail },
    { name: 'full meeting/error details and recovery', width: 620, height: 240, full: true, sharing: true, message: detail },
  ];
  let pass = true;
  for (const testCase of cases) {
    const fixture = {
      control: testCase.all ? { label: '退出标注', title: '退出标注', disabled: false } : null,
      ...testCase,
    };
    const { name, width, height, full } = fixture;
    const win = new BrowserWindow({
      width, height, useContentSize: true, show: false, frame: false, webPreferences: { sandbox: true },
    });
    try {
      const markup = render(full ? fullNotice : compact, fixture);
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <style>body{margin:0;height:100vh;overflow:hidden}</style></head>
        <body>${full ? `<div class="meeting-ui meeting-room-ui">${markup}</div>` : markup}</body></html>`;
      await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
      await win.webContents.insertCSS(css);
      const failures = await win.webContents.executeJavaScript(`(${checkLayout})(${JSON.stringify(fixture)})`);
      console.log(JSON.stringify({ name, pass: failures.length === 0, failures }));
      pass &&= failures.length === 0;
    } finally {
      win.destroy();
    }
  }
  return pass;
}

function checkLayout({ width, height, sharing, all, full, message, error, control }) {
  const failures = [];
  const check = (condition, reason) => { if (!condition) failures.push(reason); };
  const rect = element => element.getBoundingClientRect();
  const hit = (x, y) => document.elementFromPoint(x, y);
  const region = element => {
    for (; element; element = element.parentElement) {
      const value = getComputedStyle(element).getPropertyValue('-webkit-app-region');
      if (value === 'drag' || value === 'no-drag') return value;
    }
  };
  const detail = message || error;
  const alert = document.querySelector('[role="alert"]');
  check(innerWidth === width && innerHeight === height, `wrong viewport: ${innerWidth}×${innerHeight}`);
  if (detail && (full || !sharing)) {
    check(alert?.querySelector('span')?.textContent === detail, 'complete permission error is missing');
    check(alert?.querySelector('.permission-settings-link') && alert.querySelector('[aria-label="关闭权限提示"]'),
      'permission recovery controls are missing');
  }
  if (full) return failures;

  const bar = document.querySelector('.meeting-compact');
  const left = bar.firstElementChild;
  const controls = bar.querySelector('.compact-controls');
  const { top, right, bottom } = rect(bar);
  const drag = rect(left);
  const x = drag.left + drag.width / 2;
  if (!sharing) {
    check(getComputedStyle(bar).flexDirection === 'column' && drag.height === 30 && rect(controls).height === 52,
      'non-sharing mini no longer has its 30 + 52px layout');
    check(detail ? alert?.parentElement?.contains(hit(4, 4)) : region(hit(x, 4)) === 'drag',
      'non-sharing error overlay or drag strip changed');
    return failures;
  }

  check(getComputedStyle(bar).flexDirection === 'row', 'sharing controls no longer use a row');
  check(drag.width >= 40 && drag.top <= top + 1 && drag.bottom >= bottom - 1,
    `left drag area is only ${drag.width}×${drag.height}`);
  for (const [edge, y] of [['top', top + 2], ['middle', (top + bottom) / 2], ['bottom', bottom - 2]]) {
    const element = hit(x, y);
    check(left.contains(element) && region(element) === 'drag', `left ${edge} does not hit the native drag region`);
  }
  const grip = left.querySelector('.sharing-drag-grip');
  check(grip && rect(grip).width >= 6 && rect(grip).height >= 12 &&
    getComputedStyle(grip).backgroundImage !== 'none', 'left drag grip is not visible');
  check(bar.scrollWidth <= bar.clientWidth && bar.scrollHeight <= bar.clientHeight &&
    document.body.scrollHeight <= height, 'sharing bar overflows');

  const buttons = [...controls.querySelectorAll('button')];
  check(buttons.length === (all ? 7 : 5), 'missing sharing controls');
  const annotationButton = control && buttons.find(button => button.getAttribute('aria-label') === control.label);
  if (control) {
    check(annotationButton && annotationButton.title === control.title && annotationButton.disabled === control.disabled,
      'annotation button is missing or has the wrong title or disabled state');
  }
  for (const selector of ['.sharing-stop', 'button[aria-label="展开会议"]']) {
    const action = controls.querySelector(selector);
    check(action && !action.disabled, `${selector} is missing or disabled`);
  }
  buttons.forEach((button, i) => {
    const label = button.getAttribute('aria-label') || button.textContent;
    check(button === annotationButton || !button.disabled, `${label} is unexpectedly disabled`);
    const b = rect(button);
    check(b.left >= drag.right && b.right <= right && b.top >= top && b.bottom <= bottom && b.height >= 28 &&
      b.width >= (button.matches('.sharing-stop') ? 80 : 28), `${label} is clipped or too small`);
    const missed = [b.left + 4, (b.left + b.right) / 2, b.right - 4].some(x => {
      const element = hit(x, (b.top + b.bottom) / 2);
      return element?.closest('button') !== button || region(element) !== 'no-drag';
    });
    check(!missed, `${label} misses its button/no-drag hit`);
    const gapStart = i === 0 ? drag.right : rect(buttons[i - 1]).right;
    const gap = hit((gapStart + b.left) / 2, (b.top + b.bottom) / 2);
    check(b.left > gapStart && region(gap) === 'no-drag' && !gap?.closest('button') && !alert?.contains(gap),
      `gap before ${label} is not neutral no-drag space`);
  });

  if (detail) {
    check(alert && left.contains(alert) && rect(alert).width > 0 && rect(alert).right <= drag.right &&
      rect(alert).top >= drag.top && rect(alert).bottom <= drag.bottom && /错误/.test(alert.textContent) &&
      /展开/.test(alert.textContent) && !bar.textContent.includes(detail) && !alert.querySelector('button'),
      'sharing error is not a bounded, non-interactive summary pointing to the full meeting');
    check(alert && [alert, ...alert.children].every(line => line.scrollWidth <= line.clientWidth),
      'sharing error summary or expand hint is truncated');
  } else {
    check(!alert, 'unexpected sharing error');
  }
  return failures;
}
