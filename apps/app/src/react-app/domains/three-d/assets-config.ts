import type { Edits } from "./edits";

type StudioPatch = Pick<Edits, "background" | "start" | "end" | "shadow" | "intensity" | "azimuth" | "elevation" | "ambient">;

export const studioPresets = [
  { id: "product", patch: {
    background: "solid", start: "#f8fafc", end: "#e2e8f0", shadow: true,
    intensity: 2, azimuth: 35, elevation: 55, ambient: 1.2,
  } },
  { id: "game", patch: {
    background: "transparent", start: "#334155", end: "#0f172a", shadow: false,
    intensity: 2.6, azimuth: -45, elevation: 40, ambient: 0.85,
  } },
  { id: "cartoon", patch: {
    background: "gradient", start: "#bae6fd", end: "#fef3c7", shadow: false,
    intensity: 1.4, azimuth: 25, elevation: 65, ambient: 1.55,
  } },
  { id: "metal", patch: {
    background: "gradient", start: "#475569", end: "#090d16", shadow: true,
    intensity: 3.2, azimuth: -65, elevation: 30, ambient: 1.3,
  } },
] as const satisfies readonly { id: string; patch: StudioPatch }[];

export type SpriteSize = 128 | 256 | 512;

// Match the orthographic camera orbit and canvas draw order in sheet.ts.
export function spriteMetadata(image: string, size: SpriteSize) {
  const columns = 4, rows = 2;
  return {
    image, transparent: true, columns, rows, width: columns * size, height: rows * size,
    frameWidth: size, frameHeight: size, origin: "top-left",
    camera: { projection: "orthographic", azimuthZero: "+Z", azimuthPositiveToward: "+X", elevationDegrees: 15 },
    frames: Array.from({ length: columns * rows }, (_, index) => ({
      index, x: (index % columns) * size, y: Math.floor(index / columns) * size,
      width: size, height: size, azimuthDegrees: index * 45,
    })),
  };
}

export type GameAssetMode = "both" | "model" | "sprites";
type AssetFile = { name: string; format: "glb" | "png"; bytes: Uint8Array }
  | { name: string; format: "json"; text: string };
type AssetExport = { name: string; type: "bytes" | "url" | "json"; from: string | null };

// The plugin owns the output combinations and public module API. References
// are logical names, with the target format determined by the export type.
export function gameAssetPlan(mode: GameAssetMode, size: SpriteSize, data: { glb?: Uint8Array; png?: Uint8Array }) {
  const files: AssetFile[] = [];
  const model = mode !== "sprites", sprites = mode !== "model";
  if (model) {
    if (!data.glb) throw new Error("Missing model");
    files.push({ name: "model", format: "glb", bytes: data.glb });
  }
  if (sprites) {
    if (!data.png) throw new Error("Missing sprite sheet");
    files.push({ name: "sprites", format: "png", bytes: data.png },
      { name: "sprites", format: "json", text: JSON.stringify(spriteMetadata("sprites.png", size)) });
  }
  const exports: AssetExport[] = [
    { name: "sprites", type: "json", from: sprites ? "sprites" : null },
    { name: "modelBytes", type: "bytes", from: model ? "model" : null },
    { name: "spriteUrl", type: "url", from: sprites ? "sprites" : null },
  ];
  return { files, module: { name: "asset", exports } };
}
