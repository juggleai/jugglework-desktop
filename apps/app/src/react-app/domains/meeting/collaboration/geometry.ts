// Maps pointer positions on a remote share tile to source-relative 0..1
// coordinates. Video tiles use object-fit: contain, so the picture is
// letterboxed; points on the black bars belong to no source pixel.
export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };

const positive = (value: number) => Number.isFinite(value) && value > 0;

/** The rectangle the video picture actually occupies inside `container`. */
export function videoContentRect(container: Rect, video: Size): Rect | null {
  if (!positive(container.width) || !positive(container.height) || !positive(video.width) || !positive(video.height)) return null;
  const scale = Math.min(container.width / video.width, container.height / video.height);
  const width = video.width * scale, height = video.height * scale;
  return { x: container.x + (container.width - width) / 2, y: container.y + (container.height - height) / 2, width, height };
}

/** Source-relative point, or null outside the picture. */
export function normalizeVideoPoint(point: { x: number; y: number }, rect: Rect): { x: number; y: number } | null {
  const x = (point.x - rect.x) / rect.width, y = (point.y - rect.y) / rect.height;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return { x, y };
}
