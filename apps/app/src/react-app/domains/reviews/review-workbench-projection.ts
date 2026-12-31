import type { ReviewDetail, ReviewListItem, ReviewWorkbenchSnapshot } from "@jugglework/types/reviews";

import { reviewViewModel } from "./review-view-model";

/** Project already-authorized review data; this adapter does not authorize or fetch it. */
export function projectReviewWorkbench(
  items: readonly ReviewListItem[],
  details?: ReadonlyMap<string, ReviewDetail>,
): ReviewWorkbenchSnapshot {
  return {
    version: 1,
    items: items.map((item) => {
      const candidate = details?.get(item.id);
      const detail = candidate?.item.id === item.id ? candidate : undefined;
      const review = reviewViewModel({ item, detail });
      // Review IDs encode connection metadata. Only display fields cross this boundary.
      return {
        repository: `${review.owner}/${review.repository}`,
        number: review.number,
        title: review.title,
        author: review.author,
        state: review.state,
        draft: review.draft === true,
        relationship: review.relationship,
        updatedAge: review.updatedAt,
        summary: detail ? { description: review.body } : null,
      };
    }),
  };
}
