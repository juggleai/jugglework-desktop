import { expect, test } from 'bun:test';
import { editScene, releaseTemplate, timeline } from '../src/react-app/domains/session/chat/motion-project';

test('release template uses contiguous half-open frame ranges', () => {
  expect(timeline(releaseTemplate('a')).map(s => [s.start, s.end])).toEqual([[0,90],[90,270],[270,480],[480,600]]);
});

test('edit targets a stable scene without mutating the snapshot', () => {
  const project = releaseTemplate('a');
  const edit = { projectId: 'a', revision: 1, sceneId: 'search', frames: 240, title: '新标题' };
  const next = editScene(project, edit);
  expect(next.scenes[1]?.title).toBe('新标题');
  expect(timeline(next)[2]?.start).toBe(330);
  expect(project.scenes[1]?.frames).toBe(180);
  for (const i of [0,2,3]) expect(next.scenes[i]).toBe(project.scenes[i]);
  expect(() => editScene(next, edit)).toThrow('MOTION_CONFLICT');
  expect(() => editScene(releaseTemplate('b'), edit)).toThrow('MOTION_CONFLICT');
  for (const frames of [0, -1, 1.5, Infinity]) expect(() => editScene(project, {...edit, frames})).toThrow('MOTION_INVALID_EDIT');
});
