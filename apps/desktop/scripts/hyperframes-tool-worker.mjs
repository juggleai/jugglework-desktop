import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildJuggleWorkRuntimeConfigObjectFromSnapshot } from '../../server/dist/jugglework-runtime-config.js';
import { createManagedOpencodeServer } from '../../server/dist/managed-opencode.js';

const plugin = buildJuggleWorkRuntimeConfigObjectFromSnapshot({}).plugin.find(p => p.includes('jugglework-extensions-preview'));
assert.ok(plugin);
await writeFile(process.env.OPENCODE_CONFIG, JSON.stringify({ plugin: [plugin], mcp: {}, enabled_providers: [] }));
for (const flag of ['0', '1']) {
  const engine = await createManagedOpencodeServer({ bin: process.env.REAL_ENGINE_BIN, cwd: join(process.env.REAL_ENGINE_ACCEPTANCE_ROOT,'workspace'),
    env: { JUGGLEWORK_HYPERFRAMES_CHAT: flag, JUGGLEWORK_DEV_MODE: '1', NODE_ENV: 'development' } });
  try {
    const response = await fetch(engine.url + '/experimental/tool/ids', { signal: AbortSignal.timeout(95000),
      headers: { 'x-opencode-directory': join(process.env.REAL_ENGINE_ACCEPTANCE_ROOT,'workspace'), Authorization: 'Basic ' + Buffer.from(engine.username + ':' + engine.password).toString('base64') } });
    assert.equal(response.status, 200);
    const ids = await response.json();
    assert.ok(ids.includes('jugglework_motion_chat_plan'));
    const count = ids.filter(id => id === 'jugglework_hyperframes_render').length;
    assert.equal(count, Number(flag));
    console.log(`OpenCode /experimental/tool/ids: chat=${flag}, jugglework_hyperframes_render=${count}`);
  } finally { await engine.close(); }
}
