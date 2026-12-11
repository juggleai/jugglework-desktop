import { expect, test } from "bun:test";
import plugin from "./jugglework-capabilities-knowledge.js";

test("the context hook preserves existing instructions and request state, with one copy per request", async () => {
  let hook;
  await plugin.setup({ session: { async hook(name, handler) {
    expect(name).toBe("context");
    expect(hook).toBeUndefined();
    hook = handler;
  } } });

  const base = { type: "text", text: "Existing system instructions", metadata: { owner: "host" } };
  const tools = Object.freeze({}), options = Object.freeze({ temperature: 0 });
  const first = Object.freeze({ system: [base], tools, options });
  const second = { system: [{ type: "text", text: "Different session" }] };
  hook(first);
  hook(first);
  hook(second);
  expect(first.system).toHaveLength(2);
  expect(first.system[0]).toBe(base);
  expect(first.system[1]).toMatchObject({ type: "text", text: expect.stringContaining("JuggleWork product guidance") });
  expect(second.system).toEqual([{ type: "text", text: "Different session" }, first.system[1]]);
  expect(first.tools).toBe(tools);
  expect(first.options).toBe(options);
});

test("a rejected native hook registration fails setup", async () => {
  const failure = new Error("context hook unavailable");
  await expect(plugin.setup({ session: { async hook() { throw failure; } } })).rejects.toBe(failure);
});
