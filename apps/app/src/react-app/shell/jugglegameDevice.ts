/**
 * The stage a game is drawn on. The sandbox is a native view: it must be given a real rectangle,
 * so a device frame cannot be a CSS transform around it — the rectangle itself has to become the
 * device's pixels, scaled to fit. Kept pure so the fit is testable without a window.
 */

/** Breathing room between the device and the edge of the stage, in CSS pixels. */
export const JUGGLEGAME_STAGE_INSET = 24;

export type JuggleGameDeviceId = "portrait" | "landscape";

export type JuggleGameDevice = {
  id: JuggleGameDeviceId;
  /** The device's own pixel size, which is what the game believes its viewport is. */
  width: number;
  height: number;
};

export const JUGGLEGAME_DEVICES: readonly JuggleGameDevice[] = [
  { id: "portrait", width: 390, height: 844 },
  { id: "landscape", width: 844, height: 390 },
];

/**
 * The size picker, in order. Labels are literal translation keys rather than built from the id so
 * an added device cannot ship an untranslated chip.
 */
export const JUGGLEGAME_DEVICE_CHIPS: readonly { id: "fit" | JuggleGameDeviceId; label: string }[] = [
  { id: "fit", label: "jugglegame.device_fit" },
  { id: "portrait", label: "jugglegame.device_portrait" },
  { id: "landscape", label: "jugglegame.device_landscape" },
];

export type JuggleGameStage = {
  width: number;
  height: number;
  /** 1 means the device is shown at its own pixels; never above 1, so nothing is invented. */
  scale: number;
};

const none: JuggleGameStage = { width: 0, height: 0, scale: 0 };

/** `null` is "fit the area": no device frame, and the whole window is the game's viewport. */
export function juggleGameStageRect(
  area: { width: number; height: number },
  device: { width: number; height: number } | null,
): JuggleGameStage {
  const available = { width: Math.floor(area?.width ?? 0), height: Math.floor(area?.height ?? 0) };
  if (available.width <= 0 || available.height <= 0) return none;
  const preset = device && device.width > 0 && device.height > 0 ? device : null;
  if (!preset) return { width: available.width, height: available.height, scale: 1 };

  const room = {
    width: Math.max(1, available.width - JUGGLEGAME_STAGE_INSET * 2),
    height: Math.max(1, available.height - JUGGLEGAME_STAGE_INSET * 2),
  };
  const scale = Math.min(1, room.width / preset.width, room.height / preset.height);
  return {
    width: Math.max(1, Math.floor(preset.width * scale)),
    height: Math.max(1, Math.floor(preset.height * scale)),
    scale,
  };
}

export function juggleGameDeviceById(id: string | null | undefined): JuggleGameDevice | null {
  return JUGGLEGAME_DEVICES.find(device => device.id === id) ?? null;
}
