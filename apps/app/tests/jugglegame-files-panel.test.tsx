/**
 * The file panel renders what the service listed, opens exactly the file someone picked, and never
 * pretends a working copy is a saved one. The editor itself is stubbed: this page's job is the
 * wiring, not CodeMirror.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const originals = {
  window: (globalThis as any).window,
  document: (globalThis as any).document,
  ResizeObserver: (globalThis as any).ResizeObserver,
};
const hostWindow = new EventTarget() as any;
Object.assign(hostWindow, { innerWidth: 1440, innerHeight: 900 });
const hostDocument = new EventTarget() as any;
Object.assign(hostDocument, {
  body: { querySelectorAll: () => [] },
  documentElement: { lang: "en", style: {}, setAttribute() {} },
  hidden: false,
  querySelectorAll: () => [],
});
(globalThis as any).window = hostWindow;
(globalThis as any).document = hostDocument;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

afterAll(() => {
  for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) Reflect.deleteProperty(globalThis as any, key);
    else (globalThis as any)[key] = value;
  }
});

mock.module("../src/react-app/shell/jugglegameCodeView", () => ({
  JuggleGameCodeView: (props: { filename: string; value: string; binary: boolean }) => (
    <div data-testid="stub-code" data-filename={props.filename} data-binary={String(props.binary)}>{props.value}</div>
  ),
}));

const { JuggleGameFilePanel } = await import("../src/react-app/shell/jugglegameFilesPanel");

const listing = [
  { name: "index.html", bytes: 120 },
  { name: "logic.js", bytes: 40 },
  { name: "assets/logo.svg", bytes: 300 },
];

const text: Record<string, { text?: string; base64?: string; binary?: boolean }> = {
  "index.html": { text: "<!doctype html>\n" },
  "logic.js": { text: "export const speed = 3;\n" },
  "assets/logo.svg": { base64: "PHN2Zy8+", binary: false },
};

const calls: string[] = [];
let readFile = async (name: string) => ({ name, bytes: 1, ...text[name] });
let listFiles = async () => ({ listing });

const render = async (): Promise<ReactTestRenderer> => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <JuggleGameFilePanel projectId="departure" revision="abcdef1234567890" listFiles={listFiles} readFile={readFile} />,
    );
    await Promise.resolve();
  });
  return renderer;
};

const byTestId = (renderer: ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props["data-testid"] === id);
const row = (renderer: ReactTestRenderer, name: string) => byTestId(renderer, `jugglegame-file-${name}`)[0]!;

beforeEach(() => {
  calls.length = 0;
  readFile = async (name: string) => {
    calls.push(name);
    return { name, bytes: 1, ...text[name] };
  };
  listFiles = async () => ({ listing });
});

test("the panel lists the project as a tree and opens the entry page by itself", async () => {
  const renderer = await render();
  expect(byTestId(renderer, "jugglegame-files").length).toBe(1);
  for (const name of ["index.html", "logic.js", "assets/logo.svg"]) {
    expect(byTestId(renderer, `jugglegame-file-${name}`).length).toBe(1);
  }
  // Opening the panel is one read, and it is the page the game starts on.
  expect(calls).toEqual(["index.html"]);
  expect(byTestId(renderer, "stub-code")[0]!.props["data-filename"]).toBe("index.html");
});

test("picking another file reads exactly that file", async () => {
  const renderer = await render();
  await act(async () => { row(renderer, "logic.js").props.onClick(); await Promise.resolve(); });
  expect(calls).toEqual(["index.html", "logic.js"]);
  expect(byTestId(renderer, "stub-code")[0]!.props["data-filename"]).toBe("logic.js");
  expect(byTestId(renderer, "stub-code")[0]!.props.children).toBe("export const speed = 3;\n");
  expect(row(renderer, "logic.js").props["aria-current"]).toBe("true");
  expect(row(renderer, "index.html").props["aria-current"]).toBeUndefined();
});

test("a file that fails to read says so and keeps the previous one", async () => {
  readFile = async (name: string) => {
    calls.push(name);
    if (name === "logic.js") throw new Error("GAME_FILE_MISSING");
    return { name, bytes: 1, ...text[name] };
  };
  const renderer = await render();
  await act(async () => { row(renderer, "logic.js").props.onClick(); await Promise.resolve(); });
  expect(byTestId(renderer, "jugglegame-files-error").length).toBe(1);
  // The editor still shows what was open: a failed read is not an empty file.
  expect(byTestId(renderer, "stub-code")[0]!.props["data-filename"]).toBe("index.html");
});

test("a binary file is named as such instead of being decoded as text", async () => {
  const renderer = await render();
  await act(async () => { row(renderer, "assets/logo.svg").props.onClick(); await Promise.resolve(); });
  expect(byTestId(renderer, "stub-code")[0]!.props["data-binary"]).toBe("true");
});

test("a project without files says so instead of showing an empty tree", async () => {
  listFiles = async () => ({ listing: [] });
  const renderer = await render();
  expect(byTestId(renderer, "jugglegame-files-empty").length).toBe(1);
  expect(calls).toEqual([]);
  expect(byTestId(renderer, "stub-code").length).toBe(0);
});

test("a listing that fails is reported, not swallowed", async () => {
  listFiles = async () => { throw new Error("GAME_NOT_FOUND"); };
  const renderer = await render();
  expect(byTestId(renderer, "jugglegame-files-error").length).toBe(1);
});

test("reopening the panel follows the revision it was given", async () => {
  const renderer = await render();
  expect(calls).toEqual(["index.html"]);
  await act(async () => {
    renderer.update(<JuggleGameFilePanel projectId="departure" revision="1234567890abcdef" listFiles={listFiles} readFile={readFile} />);
    await Promise.resolve();
  });
  // A new revision is a new project content: re-list and re-read rather than showing stale bytes.
  expect(calls).toEqual(["index.html", "index.html"]);
});
