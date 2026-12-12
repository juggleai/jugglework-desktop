import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import { setLocale, t } from "../src/i18n";

const locales = ["ca", "es", "fr", "ja", "pt-BR", "ru", "th", "vi", "zh"] as const;

/** Reads the workshop's keys out of a locale file without evaluating it. */
const keysOf = (locale: string) => {
  const source = readFileSync(new URL(`../src/i18n/locales/${locale}.ts`, import.meta.url), "utf8");
  return new Map(
    [...source.matchAll(/^ {2}"(jugglegame\.[^"]+)": ((?:"(?:[^"\\]|\\.)*")|\{)/gm)]
      .map(match => [match[1], match[2]] as const),
  );
};

const english = keysOf("en");

describe("the workshop speaks every shipped language", () => {
  test("English is the reference and covers the whole surface", () => {
    expect(english.size).toBeGreaterThanOrEqual(85);
    for (const key of ["jugglegame.new", "jugglegame.panel", "jugglegame.check_cover", "jugglegame.choose_hint"]) {
      expect(english.has(key)).toBe(true);
    }
  });

  test.each(locales)("%s translates every workshop key", locale => {
    const table = keysOf(locale);
    const missing = [...english.keys()].filter(key => !table.has(key));
    expect({ locale, missing }).toEqual({ locale, missing: [] });
  });

  test.each(locales)("%s keeps the same placeholders as English", locale => {
    const table = keysOf(locale);
    const drift: string[] = [];
    for (const [key, value] of english) {
      const translated = table.get(key);
      if (!translated) continue;
      const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort().join(",");
      if (placeholders(value) !== placeholders(translated)) drift.push(key);
    }
    expect({ locale, drift }).toEqual({ locale, drift: [] });
  });
});

describe("placeholders survive the lookup", () => {
  test("double braces are filled in, not left on screen", () => {
    setLocale("en");
    expect(t("jugglegame.check_validate_ok", { warnings: 3 })).toBe("No errors, 3 warnings");
    expect(t("jugglegame.export_summary", { files: 4, size: "2.0 KB", revision: "abcdef1", path: "/x.zip" }))
      .toBe("Exported 4 files (2.0 KB) at revision abcdef1: /x.zip");
  });

  test("single braces keep working for the older keys", () => {
    setLocale("en");
    expect(t("tasks.move_task_to_group", { title: "Ship it" })).toBe("Move Ship it to another group");
  });

  test("a translated string fills its own placeholders", () => {
    setLocale("zh");
    expect(t("jugglegame.check_simulate_ok", { tick: 42, winners: "蓝队" })).toBe("第 42 帧结束，胜者：蓝队");
    setLocale("en");
  });

  test("an unknown key falls back to itself instead of throwing", () => {
    expect(t("jugglegame.nothing_here")).toBe("jugglegame.nothing_here");
  });
});
