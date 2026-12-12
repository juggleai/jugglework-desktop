/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatRailIcon, ContactsRailIcon, JuggleGameRailIcon } from "../src/react-app/design-system/navigation-rail-icons";

test("chat keeps three visible dots before and after selection", () => {
  for (const active of [false, true]) {
    const svg = renderToStaticMarkup(<ChatRailIcon active={active} />);
    expect(svg.match(/<circle /g)).toHaveLength(3);
    expect(svg).toContain(`<g fill="${active ? "var(--dls-active)" : "currentColor"}" stroke="none"`);
  }
});

test("selected contacts retain a contrasting head and unfilled shoulder line", () => {
  const svg = renderToStaticMarkup(<ContactsRailIcon active />);
  expect(svg).toMatch(/<rect[^>]+fill="currentColor"/);
  expect(svg).toMatch(/<circle[^>]+fill="var\(--dls-active\)"/);
  expect(svg).toMatch(/<path[^>]+fill="none" stroke="var\(--dls-active\)"/);
});

test("selected jugglegame gamepad keeps its dpad and buttons readable", () => {
  for (const active of [false, true]) {
    const svg = renderToStaticMarkup(<JuggleGameRailIcon active={active} />);
    const detail = active ? "var(--dls-active)" : "currentColor";
    // 根节点必须是 fill="none"，否则 Rail 的 fill-current 会把整块糊成黑色实心。
    expect(svg).toMatch(/^<svg[^>]+fill="none"/);
    expect(svg).toContain(`fill="${active ? "currentColor" : "none"}"`);
    expect(svg).toContain(`stroke="${active ? "none" : "currentColor"}"`);
    const dpad = svg.match(/<path d="M6\.2 11[^>]*>/)?.[0] ?? "";
    expect(dpad).toContain(`stroke="${detail}"`);
    // 两个按键圆点跟随反色，不随机身一起被填充吞掉。
    expect(svg.split(`fill="${detail}"`).length - 1).toBe(2);
  }
});

test("selected jugglegame gamepad is not a plain lucide stroke icon", () => {
  const svg = renderToStaticMarkup(<JuggleGameRailIcon active />);
  // 实心态下机身走填充、描边关闭，才与其它实心 Rail 图标一致。
  expect(svg).toContain('stroke="none"');
  expect(svg).toContain('data-jugglegame-rail-icon="filled"');
  expect(renderToStaticMarkup(<JuggleGameRailIcon active={false} />)).toContain('data-jugglegame-rail-icon="outline"');
});
