// Run after the server build. Enumerate plugins without sending prompts or rendering media.
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareRealEngine, childRun } from './real-engine-acceptance.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'hf-tools-')));
try {
  const { env, profile, bun, bunArgs } = await prepareRealEngine(root);
  const worker = fileURLToPath(new URL('./hyperframes-tool-worker.mjs', import.meta.url));
  await childRun('/usr/bin/sandbox-exec', ['-p', profile, bun, ...bunArgs, worker], root, env, 210000);
} finally { await rm(root, { recursive: true, force: true }); }
