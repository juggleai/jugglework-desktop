import assert from "node:assert/strict";
import { test } from "node:test";
import { isViteClient } from "./vite-client-probe.mjs";

test("accepts the current Vite client without the legacy inline markers", () => {
  assert.equal(isViteClient("text/javascript", "export function createHotContext() {}\nclient.notify('vite:beforeUpdate')"), true);
  assert.equal(isViteClient("application/javascript; charset=utf-8", "import.meta.hot.accept()"), true);
});

test("rejects HTML fallbacks and unrelated JavaScript", () => {
  assert.equal(isViteClient("text/html", '<script src="/@vite/client"></script>'), false);
  assert.equal(isViteClient("text/javascript", "export function createHotContext() {}"), false);
  assert.equal(isViteClient(null, "import.meta.hot.accept()"), false);
});
