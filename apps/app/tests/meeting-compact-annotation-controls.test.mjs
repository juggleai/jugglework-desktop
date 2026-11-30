import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const room = await fs.readFile(new URL('../src/react-app/domains/meeting/meeting-room.tsx', import.meta.url), 'utf8');
const css = await fs.readFile(new URL('../src/react-app/domains/meeting/meeting.css', import.meta.url), 'utf8');
const compact = room.slice(room.indexOf('const compactContent = ('), room.indexOf('const content = ('));

// While sharing, the meeting collapses to the compact bar. The sharer must be able to let
// participants annotate from there, without expanding the meeting window.
test('the compact sharing bar offers the participant annotation switch', () => {
  assert.match(compact, /annotation\.participants \? <button/);
  assert.match(compact, /onClick=\{annotation\.participants\.toggle\}/);
  assert.match(compact, /aria-pressed=\{annotation\.participants\.allowed\}/);
  // The state must be readable without colour alone.
  assert.match(compact, /annotation\.participants\.allowed \? "禁止他人标注" : "允许他人标注"/);
  assert.match(compact, /aria-label=\{annotation\.participants\.allowed \? "禁止他人标注" : "允许他人标注"\}/);
});

test('the compact switch appears next to the annotation button and has an on-state style', () => {
  assert.ok(compact.indexOf('annotation.participants ? <button') > compact.indexOf('annotation.visible ? <button'));
  assert.ok(compact.indexOf('annotation.participants ? <button') < compact.indexOf('compact-hangup'));
  assert.match(css, /\.meeting-compact \.compact-controls \.participants-on\s*\{/);
});
