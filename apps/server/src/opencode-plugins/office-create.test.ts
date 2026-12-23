import { expect, test } from "bun:test";
import { officeCreateTurnPolicy } from "./office-create.js";

test("Office selection blocks script fallbacks and does not change other sessions or native editing", () => {
  const policy = officeCreateTurnPolicy();
  const tool = "jugglework_office_create_spreadsheet";
  const marker = { type: "text", synthetic: true, text: "[jugglework:office-plugin:xlsx]\nCreate a workbook" };
  const user = { type: "text", text: "Create a budget" };
  policy.observe("a", [marker]);
  expect(() => policy.check("a", tool)).toThrow();
  policy.observe("a", [user, { ...marker, synthetic: false }]);
  expect(() => policy.check("a", tool)).toThrow();
  policy.observe("a", [user, marker]);
  expect(() => policy.check("a", tool)).not.toThrow();
  expect(() => policy.check("a", "jugglework_office_create_presentation")).toThrow();
  expect(() => policy.check("a", "jugglework_artifact_generate")).toThrow();
  expect(() => policy.check("a", "bash")).toThrow();
  expect(() => policy.check("a", "jugglework_execute")).not.toThrow();
  expect(() => policy.check("b", "bash")).not.toThrow();
  policy.clear("a");
  expect(() => policy.check("a", "bash")).not.toThrow();
  expect(() => policy.check("a", tool)).toThrow();
});
