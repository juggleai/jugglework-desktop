import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowDisplayLocator } from './meeting-window-display.mjs';

test('Windows converts the selected monitor point to DIP before selecting the Electron display', async () => {
  const screen = {
    screenToDipPoint(point) { assert.deepEqual(point, { x: -2100, y: 125 }); return { x: -1400, y: 83 }; },
    getAllDisplays: () => [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, bounds: { x: -1706, y: 0, width: 1706, height: 960 } },
    ],
  };
  const locate = createWindowDisplayLocator({ platform: 'win32', helperPath: 'helper.exe', screen,
    run: async (file, args) => { assert.equal(file, 'helper.exe'); assert.deepEqual(args, ['9007199254740993']); return '{"x":-2100,"y":125}\n'; },
  });
  assert.equal(await locate({ windowId: '9007199254740993' }), 2);
});

test('macOS only returns a native display ID that is still connected', async () => {
  let ids = [7];
  const locate = createWindowDisplayLocator({ platform: 'darwin', helperPath: 'tracker',
    screen: { getAllDisplays: () => ids.map(id => ({ id, bounds: { x: 0, y: 0, width: 800, height: 600 } })) },
    run: async (file, args) => { assert.equal(file, 'tracker'); assert.deepEqual(args, ['display', '123']); return '{"displayId":7}\n'; },
  });
  assert.equal(await locate({ windowId: '123' }), 7);
  ids = [];
  assert.equal(await locate({ windowId: '123' }), null);
});

test('no or malformed geometry and helper failure fall back without a nearest-display guess', async () => {
  const screen = { screenToDipPoint: point => point, getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }] };
  for (const result of [null, 'null', 'bad-json', '{"x":0.25,"y":-5}', '{"x":-100,"y":-5}', new Error('helper timed out')]) {
    const locate = createWindowDisplayLocator({ platform: 'win32', helperPath: 'helper.exe', screen,
      run: async () => { if (result instanceof Error) throw result; return result; },
    });
    assert.equal(await locate({ windowId: '123' }), null);
  }
});

test('an ambiguous converted DIP point never picks a display by enumeration order', async () => {
  const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 900, y: -540, width: 1280, height: 720 } }];
  const locate = createWindowDisplayLocator({ platform: 'win32', helperPath: 'helper.exe',
    screen: { getAllDisplays: () => displays, screenToDipPoint: () => ({ x: 1000, y: 80 }) },
    run: async () => '{"x":2000,"y":160}',
  });
  assert.equal(await locate({ windowId: '123' }), null);
  displays.reverse();
  assert.equal(await locate({ windowId: '123' }), null);
});
