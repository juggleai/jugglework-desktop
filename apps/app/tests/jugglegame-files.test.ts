import { describe, expect, test } from "bun:test";

import { juggleGameDefaultFile, juggleGameFileLanguage, juggleGameFileTree } from "../src/react-app/shell/jugglegameFiles";

const at = (path: string, bytes = 1) => ({ name: path, bytes });

/** Turns the tree back into dotted paths so an assertion reads like the project. */
const paths = (nodes: ReturnType<typeof juggleGameFileTree>): string[] =>
  nodes.flatMap(node => (node.kind === "dir" ? paths(node.children) : [node.path]));

describe("the file tree", () => {
  test("flat names stay flat and nested names become folders", () => {
    const tree = juggleGameFileTree([at("index.html"), at("logic.js"), at("assets/logo.png"), at("assets/sfx/step.mp3")]);
    expect(tree.map(node => `${node.kind}:${node.name}`)).toEqual(["dir:assets", "file:index.html", "file:logic.js"]);
    const assets = tree.find(node => node.kind === "dir")!;
    expect(assets.kind === "dir" && assets.children.map(node => `${node.kind}:${node.name}`)).toEqual(["dir:sfx", "file:logo.png"]);
    expect(paths(tree).sort()).toEqual(["assets/logo.png", "assets/sfx/step.mp3", "index.html", "logic.js"]);
  });

  test("folders come before files and both read in human order", () => {
    const tree = juggleGameFileTree([at("b.js"), at("a.js"), at("z/two.js"), at("10.js"), at("2.js")]);
    expect(tree.map(node => node.name)).toEqual(["z", "2.js", "10.js", "a.js", "b.js"]);
  });

  test("a path that could escape the project is not drawn", () => {
    const tree = juggleGameFileTree([at("../secret.js"), at("/etc/passwd"), at("ok/../../out.js"), at(""), at("index.html")]);
    expect(paths(tree)).toEqual(["index.html"]);
  });

  test("the same name twice is one row and keeps the larger size", () => {
    const tree = juggleGameFileTree([at("logic.js", 10), at("logic.js", 40)]);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ kind: "file", name: "logic.js", bytes: 40 });
  });

  test("no files is an empty tree, not a crash", () => {
    expect(juggleGameFileTree([])).toEqual([]);
  });

  test("a folder with nothing under it is not invented", () => {
    expect(juggleGameFileTree([at("index.html")])).toHaveLength(1);
  });
});

describe("how a file is shown", () => {
  test("the language follows the file name, and an unknown name is still readable", () => {
    expect(juggleGameFileLanguage("index.html")).toBe("html");
    expect(juggleGameFileLanguage("style.css")).toBe("css");
    expect(juggleGameFileLanguage("logic.js")).toBe("javascript");
    expect(juggleGameFileLanguage("game.json")).toBe("json");
    expect(juggleGameFileLanguage("NOTES.md")).toBe("markdown");
    expect(juggleGameFileLanguage("assets/atlas.webp")).toBe("text");
    expect(juggleGameFileLanguage("Makefile")).toBe("text");
  });

  test("the first file someone wants to see is the entry page", () => {
    expect(juggleGameDefaultFile([at("logic.js"), at("index.html"), at("style.css")])).toBe("index.html");
    expect(juggleGameDefaultFile([at("z.js"), at("a.js")])).toBe("a.js");
    expect(juggleGameDefaultFile([])).toBe("");
  });
});
