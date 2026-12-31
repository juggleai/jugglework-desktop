import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Keep the real transpiled source, but use short file URLs: Bun's isolated
// runner can treat long data URLs as filesystem paths (ENAMETOOLONG).
export function meetingModuleFixture(test) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'jw-meeting-test-'));
  test.after(() => rmSync(root, { recursive: true, force: true }));
  const url = source => {
    const file = join(root, `${createHash('sha256').update(source).digest('hex')}.mjs`);
    writeFileSync(file, source);
    return pathToFileURL(file).href;
  };
  return { url, load: source => import(fileURLToPath(url(source))) };
}
