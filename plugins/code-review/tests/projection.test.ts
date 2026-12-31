import { expect, test } from "bun:test";

import { projectReviewWorkbench } from "../../../apps/app/src/react-app/domains/reviews/review-workbench-projection";
import { description, detail, item, otherItem } from "./fixture";

test("projects only display fields, using existing relationship, author and age mapping", () => {
  expect(projectReviewWorkbench([item], new Map([[item.id, detail]]))).toEqual({
    version: 1,
    items: [{
      repository: "demo/app",
      number: 17,
      title: "Rename inbox heading",
      author: "Example Author",
      state: "open",
      draft: true,
      relationship: "team",
      updatedAge: "2m",
      summary: { description },
    }],
  });
});

test("omits missing and mismatched details and keeps the inbox order", () => {
  const { items } = projectReviewWorkbench([otherItem, item], new Map([[otherItem.id, detail]]));
  expect(items.map(({ number, summary }) => [number, summary])).toEqual([[18, null], [17, null]]);
  expect(projectReviewWorkbench([])).toEqual({ version: 1, items: [] });
});
