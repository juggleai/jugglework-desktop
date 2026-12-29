import type { MotionComposition, MotionFont, MotionLayer, MotionImageLayer } from '../../../../app/lib/jugglework-server';
export type Scene = { composition?: MotionComposition; id: string; title: string; frames: number; titleX?: number; titleY?: number; media?:string; animation?:'none'|'fade'|'rise'; transition?:'cut'|'fade';
  titleFont?:MotionFont; titleSize?:number; titleColor?:string; layers?:MotionLayer[]; images?:MotionImageLayer[]; mediaOffsetFrames?:number };
export type MotionProject = { id: string; revision: number; fps: number; scenes: Scene[]; audio?:string; volume?:number;
  aspectRatio?: '16:9' | '9:16' | '1:1'; resolution?: 720 | 1080 };

export function parseMotionProject(content: string, expectedId: string): MotionProject {
  if (new TextEncoder().encode(content).length > 1024 * 1024) throw Error('MOTION_TOO_LARGE');
  const data = JSON.parse(content.replace(/^\uFEFF/, ''));
  if (!data || data.id !== expectedId || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
      !Number.isInteger(data.fps) || data.fps < 1 || data.fps > 120 || !Array.isArray(data.scenes) ||
      !data.scenes.length || data.scenes.length > 1000) throw Error('MOTION_INVALID_PROJECT');
  const ids = new Set<string>();
  const scenes = data.scenes.map((scene: Scene) => {
    if (typeof scene?.id !== 'string' || !scene.id.trim() || ids.has(scene.id) ||
        typeof scene.title !== 'string' || !scene.title.trim() || !Number.isInteger(scene.frames) ||
        scene.frames < 1 || scene.frames > data.fps * 3600) throw Error('MOTION_INVALID_SCENE');
    ids.add(scene.id);
    return { id: scene.id, title: scene.title, frames: scene.frames, titleX:scene.titleX, titleY:scene.titleY,
      titleFont:scene.titleFont,titleSize:scene.titleSize,titleColor:scene.titleColor,layers:scene.layers,images:scene.images,mediaOffsetFrames:scene.mediaOffsetFrames,
      composition:scene.composition, media:scene.media, animation:scene.animation, transition:scene.transition };
  });
  if ((data.aspectRatio !== undefined && !['16:9','9:16','1:1'].includes(data.aspectRatio)) ||
      (data.resolution !== undefined && ![720,1080].includes(data.resolution))) throw Error('MOTION_INVALID_FORMAT');
  return { id: expectedId, fps: data.fps, revision: data.revision, scenes, audio:data.audio, volume:data.volume,
    aspectRatio:data.aspectRatio, resolution:data.resolution };
}

export function releaseTemplate(id: string): MotionProject {
  return { id, revision: 1, fps: 30, scenes: [
    { id: 'intro', title: 'JuggleWork 新版发布', frames: 90 },
    { id: 'search', title: '快速找到工作资料', frames: 180 },
    { id: 'team', title: '与团队一起创作', frames: 210 },
    { id: 'outro', title: '立即体验', frames: 120 },
  ] };
}

export function timeline(project: MotionProject) {
  let end = 0;
  return project.scenes.map(scene => {
    const start = end;
    end += scene.frames;
    return { ...scene, start, end };
  });
}

export function editScene(project: MotionProject, command: {
  projectId: string; revision: number; sceneId: string; title?: string; frames?: number;
}): MotionProject {
  if (command.projectId !== project.id || command.revision !== project.revision) throw Error('MOTION_CONFLICT');
  const target = project.scenes.find(s => s.id === command.sceneId);
  if (!target) throw Error('MOTION_UNKNOWN_SCENE');
  const frames = command.frames ?? target.frames;
  const title = command.title ?? target.title;
  if (!Number.isSafeInteger(frames) || frames < 1 || frames > project.fps * 3600 || !title.trim()) throw Error('MOTION_INVALID_EDIT');
  return { ...project, revision: project.revision + 1,
    scenes: project.scenes.map(s => s === target ? { ...s, frames, title } : s) };
}
