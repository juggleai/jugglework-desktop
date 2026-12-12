import { expect, test } from "bun:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { SessionQuickNavigation } from "../src/react-app/domains/session/surface/session-quick-navigation";

test("navigation advances once per cursor, stops at the mounted row and cancels on session change", async () => {
  class Row {
    dataset = { messageId: "first" };
    getBoundingClientRect() { return { top: 20 }; }
  }
  const frame = { addEventListener() {}, removeEventListener() {}, cancelAnimationFrame() {},
    requestAnimationFrame(fn: () => void) { queueMicrotask(fn); return 1; } };
  const original = { window: globalThis.window, HTMLElement: globalThis.HTMLElement };
  Object.assign(globalThis, { window: frame, HTMLElement: Row, IS_REACT_ACT_ENVIRONMENT: true });
  const rows: Row[] = [];
  const container = { ...frame, scrollHeight: 1000, clientHeight: 300, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 300 }), querySelectorAll: () => rows };
  const content = { getBoundingClientRect: () => ({ left: 120, bottom: 1000 }) };
  const calls: string[] = [];
  const render = (cursor: string, key = "session") => (
    <SessionQuickNavigation key={key} historyGeneration={key} historyCursor={cursor}
      messages={[]} indexedEntries={["first", "last"].map(messageId => ({ messageId, preview: messageId }))}
      containerRef={{ current: container as unknown as HTMLDivElement }}
      contentRef={{ current: content as unknown as HTMLDivElement }}
      loadOlder={async () => { calls.push(cursor); return cursor !== "failure"; }}
      onNavigate={(id) => calls.push("jump " + id)} />
  );
  let view!: TestRenderer.ReactTestRenderer;
  try {
    await act(async () => { view = TestRenderer.create(render("a")); });
    const click = () => act(async () => { view.root.findAllByType("button")[0]!.props.onClick(); });
    await click();
    await act(async () => view.update(render("a")));
    await act(async () => view.update(render("b")));
    rows.push(new Row());
    await act(async () => view.update(render("c")));
    expect(calls).toEqual(["a", "b", "jump first"]);
    rows.length = 0;
    await act(async () => view.update(render("failure")));
    await click();
    expect(view.root.findByType("nav").props["aria-busy"]).toBe(false);
    await act(async () => view.update(render("d")));
    await click();
    await act(async () => view.update(render("e", "other")));
    expect(calls).toEqual(["a", "b", "jump first", "failure", "d"]);
  } finally {
    await act(async () => view?.unmount());
    Object.assign(globalThis, original);
  }
});
