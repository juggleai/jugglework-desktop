import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import {
  JUGGLEGAME_DEVICES,
  JUGGLEGAME_STAGE_INSET,
  juggleGameStageRect,
  juggleGameDeviceById,
} from "../src/react-app/shell/jugglegameDevice";

const page = () => readFileSync(new URL("../src/react-app/shell/juggleGamePage.tsx", import.meta.url), "utf8");

const area = (width: number, height: number) => ({ width, height });
const phone = { width: 390, height: 844 };
const wide = { width: 844, height: 390 };

describe("the stage a game is drawn on", () => {
  test("an unmeasured stage asks for nothing, so no view is put at zero size", () => {
    expect(juggleGameStageRect(area(0, 0), null)).toEqual({ width: 0, height: 0, scale: 0 });
    expect(juggleGameStageRect(area(800, 0), phone)).toEqual({ width: 0, height: 0, scale: 0 });
  });

  test("no device means the whole area, at its own scale", () => {
    expect(juggleGameStageRect(area(900, 600), null)).toEqual({ width: 900, height: 600, scale: 1 });
  });

  test("a tall device fits the height when the area is wide and short", () => {
    // 600 - inset*2 is the height it may use.
    const rect = juggleGameStageRect(area(900, 600), phone);
    expect(rect.height).toBe(600 - JUGGLEGAME_STAGE_INSET * 2);
    expect(rect.width).toBe(Math.floor(390 * rect.scale));
    expect(rect.scale).toBeLessThan(1);
  });

  test("a tall device fits the width when the area is narrow", () => {
    const rect = juggleGameStageRect(area(420, 2000), phone);
    expect(rect.width).toBe(420 - JUGGLEGAME_STAGE_INSET * 2);
    expect(rect.height).toBe(Math.floor(844 * rect.scale));
  });

  test("a small area never grows the device past its own pixels", () => {
    const rect = juggleGameStageRect(area(2000, 2000), wide);
    expect(rect.scale).toBe(1);
    expect(rect).toMatchObject({ width: wide.width, height: wide.height });
  });

  test("the device always stays inside the area it was given", () => {
    for (const preset of JUGGLEGAME_DEVICES) {
      for (const available of [area(300, 900), area(1400, 500), area(1024, 768)]) {
        const rect = juggleGameStageRect(available, preset);
        expect({ id: preset.id, fits: rect.width <= available.width && rect.height <= available.height })
          .toEqual({ id: preset.id, fits: true });
      }
    }
  });

  test("a device with no pixels is treated as no device", () => {
    expect(juggleGameStageRect(area(900, 600), { width: 0, height: 0 })).toEqual({ width: 900, height: 600, scale: 1 });
  });

  test("every shipped device is addressable by the id the bar shows", () => {
    for (const preset of JUGGLEGAME_DEVICES) expect(juggleGameDeviceById(preset.id)).toEqual(preset);
    expect(juggleGameDeviceById("fit")).toBeNull();
    expect(juggleGameDeviceById("nothing-like-this")).toBeNull();
  });

  test("the presets keep a portrait and a landscape choice, both real phone sizes", () => {
    expect(JUGGLEGAME_DEVICES.map(preset => preset.id)).toEqual(["portrait", "landscape"]);
    expect(JUGGLEGAME_DEVICES[0]).toMatchObject({ width: 390, height: 844 });
    expect(JUGGLEGAME_DEVICES[1]).toMatchObject({ width: 844, height: 390 });
  });
});

describe("the page wires the stage without touching the reported contract", () => {
  test("the reported rectangle is still the measured viewport element", () => {
    const source = page();
    // The layout report reads this element and nothing else.
    expect(source).toContain("const rect = frame.getBoundingClientRect();");
    expect(source).toContain("void juggleGameLayout(id, covered ? null : rect.toJSON()).catch(() => {});");
    expect(source).toContain("data-testid=\"jugglegame-viewport\"");
  });

  test("the device bar sits outside the reported rectangle", () => {
    const source = page();
    expect(source).toContain('data-testid="jugglegame-device"');
    expect(source).toContain("JUGGLEGAME_DEVICE_CHIPS");
    // Every chip is a translated key, so no language is left with a raw identifier.
    const devices = readFileSync(new URL("../src/react-app/shell/jugglegameDevice.ts", import.meta.url), "utf8");
    for (const key of ["jugglegame.device_fit", "jugglegame.device_portrait", "jugglegame.device_landscape"]) {
      expect(devices).toContain(key);
    }
    // Chips and the label live above the stage; only the stage holds the `<div ref={viewport}`.
    const bar = source.indexOf('data-testid="jugglegame-device"');
    const viewport = source.indexOf("ref={viewport}");
    expect(bar).toBeGreaterThan(-1);
    expect(viewport).toBeGreaterThan(bar);
  });

  test("switching the size re-reports the new rectangle", () => {
    expect(page()).toContain("device");
    expect(page()).toContain("}, [selected, creating, compact, panelOpen, device, filesOpen, trialReady, viewerOnly, previewOpen]);");
  });
});
