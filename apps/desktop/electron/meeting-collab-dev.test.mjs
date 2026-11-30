import test from 'node:test';
import assert from 'node:assert/strict';
import { meetingCollabAnnotationDevEnabled } from './meeting-collab-dev.mjs';

test('collaborative annotation is restricted to unpackaged builds with its explicit flag', () => {
  for (const platform of ['darwin', 'win32', 'linux'])
    assert.equal(meetingCollabAnnotationDevEnabled({ platform, isPackaged: false, flag: '1' }), true, platform);
  for (const input of [
    { platform: 'darwin', isPackaged: true, flag: '1' },
    { platform: 'win32', isPackaged: true, flag: '1' },
    { platform: 'darwin', isPackaged: false, flag: '0' },
    { platform: 'darwin', isPackaged: false, flag: 'true' },
    { platform: 'darwin', isPackaged: false, flag: undefined },
    { platform: 'darwin', isPackaged: undefined, flag: '1' },
  ]) assert.equal(meetingCollabAnnotationDevEnabled(input), false, JSON.stringify(input));
});
