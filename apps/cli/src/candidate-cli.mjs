// Separate native entry: no dispatch to the stable embedded Server or Cloud.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { main } from './cli.ts';
import { startVerifiedOpencodeV2Candidate } from '../../server/src/opencode-v2-managed-candidate.ts';
import { verifyDistribution } from './distribution.ts';

async function candidateDispatch(options) {
  if (options.command.group !== 'runtime' || options.command.action !== 'status') throw new Error('Command unavailable in the isolated OpenCode v2 candidate.');
  if (options.serverUrl || options.opencodeBin || options.pluginDir) throw new Error('Runtime overrides are unavailable in the isolated candidate.');
  const root = dirname(dirname(await realpath(process.execPath)));
  const manifest = await verifyDistribution(root, 'bun-darwin-arm64');
  if (manifest.opencode.file.path !== 'sidecars/opencode' || manifest.cli.file.path !== 'bin/jugglework') throw new Error('Unexpected candidate layout');
  const hostStateDir = await mkdtemp(join(await realpath(tmpdir()), 'jw-status-'));
  // The adapter owns this slot. Only remove it after confirmed EOF shutdown;
  // leave interrupted/failed ownership quarantined rather than deleting live state.
  const engine = await startVerifiedOpencodeV2Candidate({ action: 'provision', hostStateDir, bin: join(root, 'sidecars/opencode') });
  try {
    await engine.verify();
    if (!engine.isAlive()) throw new Error('Candidate engine exited during readiness verification');
  } finally {
    await engine.close();
    await rm(hostStateDir, { recursive: true });
  }
  const message = 'Authenticated isolated OpenCode v2 engine readiness verified. Product status unavailable: workspace, session and active runs are not connected; legacy plugins were not loaded.';
  console.error(options.json ? JSON.stringify({ type: 'error', code: 'candidate_status_unavailable', engineReadiness: 'verified', message }) : message);
  return 1;
}

process.exitCode = await main(process.argv.slice(2), candidateDispatch);
