import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const query = async (file, args) => (await exec(file, args, {
  windowsHide: true, timeout: 1000, maxBuffer: 1024, encoding: 'utf8',
})).stdout;

/**
 * The caller supplies a window identifier from the confirmed system picker, never an IPC argument.
 * @param {{platform: string, helperPath?: string, screen: {
 *   getAllDisplays: () => Pick<import('electron').Display, 'id' | 'bounds'>[],
 *   screenToDipPoint?: (point: import('electron').Point) => import('electron').Point,
 * }, run?: (file: string, args: string[]) => Promise<string | null>}} options
 */
export function createWindowDisplayLocator({ platform, helperPath, screen, run = query }) {
  /** @param {{windowId: string}} source @returns {Promise<number | null>} */
  return async ({ windowId }) => {
    if (!helperPath || (platform !== 'darwin' && platform !== 'win32')) return null;
    try {
      const output = JSON.parse(await run(helperPath, platform === 'darwin' ? ['display', windowId] : [windowId]) ?? 'null');
      if (platform === 'darwin') {
        return screen.getAllDisplays().find(display => display.id === output?.displayId)?.id ?? null;
      }
      if (!Number.isSafeInteger(output?.x) || !Number.isSafeInteger(output?.y)) return null;
      const point = screen.screenToDipPoint?.({ x: output.x, y: output.y });
      if (!point) return null;
      const matches = screen.getAllDisplays().filter(({ bounds }) => point.x >= bounds.x && point.x < bounds.x + bounds.width &&
        point.y >= bounds.y && point.y < bounds.y + bounds.height);
      return matches.length === 1 ? matches[0].id : null;
    } catch { return null; }
  };
}
