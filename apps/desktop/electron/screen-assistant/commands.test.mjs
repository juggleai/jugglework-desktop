import test from "node:test";
import assert from "node:assert/strict";
import { commandFor } from "./commands.mjs";

test("exact Mandarin requests accept common transcription punctuation", () => {
  for (const [text, action] of [
    ["请往上翻一页。", "up"], ["向下滚动", "down"], ["往下滚一点！", "down"],
    ["导出按钮在哪？", "point"], [" 请问导出报表在哪里 ", "point"], ["停下", "stop"],
  ]) assert.equal(commandFor(text), action);
});
test("negation, correction, quotation and compound requests cannot run their first clause", () => {
  for (const text of ["往下翻，算了别动", "不向上滚动", "导出按钮在哪然后点一下", "“向下滚动”", "向上翻\n往下翻", "停止后下翻", "", "点一下", "滚动", "转发给客户"]) {
    assert.equal(commandFor(text), "ignore");
  }
});
