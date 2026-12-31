import test from 'node:test';
import assert from 'node:assert/strict';
import { hyperFramesDevEnv } from './hyperframes-dev-env.mjs';

test('local Vite defaults to generation, not a reference clip', () => {
  const settings = hyperFramesDevEnv({}, true);
  assert.equal(settings.JUGGLEWORK_HYPERFRAMES_DEV_GENERATION, '1');
  assert.equal(settings.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT, '0');
  assert.equal(settings.JUGGLEWORK_HYPERFRAMES_DEV_REFERENCE, undefined);
  assert.equal(Object.keys(settings).some(key => key.includes('DOCKER')), false);
});

test('opt-out, production, explicit canary and untrusted launches do not enable generation', () => {
  for (const env of [{ JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '0' }, { NODE_ENV: 'production' },
    { JUGGLEWORK_DEV_MODE: '0' }, { JUGGLEWORK_HYPERFRAMES_DEV_CANARY: '1' }]) {
    assert.equal(hyperFramesDevEnv(env, true).JUGGLEWORK_HYPERFRAMES_DEV_GENERATION, '0');
  }
  assert.equal(hyperFramesDevEnv({ JUGGLEWORK_HYPERFRAMES_DEV_GENERATION: '1' }, false).JUGGLEWORK_HYPERFRAMES_DEV_GENERATION, '0');
});
