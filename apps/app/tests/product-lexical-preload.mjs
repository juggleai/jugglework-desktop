// Load Lexical's ESM packages in dependency order before Bun evaluates the
// session surface and the editor together. Otherwise Bun hits a cyclic TDZ.
await import("lexical");
await import("@lexical/rich-text");
await import("@lexical/markdown");
await import("@lexical/react/LexicalComposer");
