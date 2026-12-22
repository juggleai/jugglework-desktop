import type { ReviewDetail, ReviewListItem } from "../../../packages/types/src/reviews";

export const description = "Preserve whitespace\n<img src=/not-an-image>";
export const item: ReviewListItem = {
  id: "opaque-provider-id-containing-connection-metadata",
  provider: "github",
  hostname: "provider.example.invalid",
  repository: { id: "repo-id", fullName: "demo/app", owner: "demo", name: "app" },
  number: 17,
  title: "Rename inbox heading",
  url: "https://provider.example.invalid/demo/app/pull/17",
  author: { login: "example-author", displayName: "Example Author", avatarUrl: "https://cdn.example.invalid/avatar" },
  state: "open",
  draft: true,
  relationships: ["review_requested", "team_review_requested"],
  reviewDecision: "review_required",
  headRevision: "a".repeat(40),
  updatedAt: new Date(Date.now() - 2 * 60_000 - 15_000).toISOString(),
  labels: [{ name: "internal-label" }],
};

export const detail: ReviewDetail = {
  schemaVersion: 1,
  item: {
    ...item,
    body: description,
    baseBranch: "main",
    headBranch: "example-branch",
    mergeable: "mergeable",
    viewerPermission: "admin",
    reviewers: [{ login: "example-reviewer" }],
  },
  cache: { source: "memory", fetchedAt: new Date().toISOString(), stale: false },
};

export const otherItem: ReviewListItem = { ...item, id: "other-review-id", number: 18, title: "Update toolbar" };
