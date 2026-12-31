import test from 'node:test';
import assert from 'node:assert/strict';
import { meetingCollabAnnotationDevEnabled } from './meeting-collab-dev.mjs';

test('packaged clients can check server support without a development flag', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.equal(meetingCollabAnnotationDevEnabled({ platform, isPackaged: true }), true, platform);
  }
});

test('unpackaged clients still require their explicit development flag', () => {
  for (const platform of ['darwin', 'win32', 'linux'])
    assert.equal(meetingCollabAnnotationDevEnabled({ platform, isPackaged: false, flag: '1' }), true, platform);
  for (const input of [
    { platform: 'darwin', isPackaged: false, flag: '0' },
    { platform: 'darwin', isPackaged: false, flag: 'true' },
    { platform: 'darwin', isPackaged: false, flag: undefined },
    { platform: 'darwin', isPackaged: undefined, flag: '1' },
  ]) assert.equal(meetingCollabAnnotationDevEnabled(input), false, JSON.stringify(input));
});
