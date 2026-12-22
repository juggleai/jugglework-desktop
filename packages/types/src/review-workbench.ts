/** Display-only snapshot. Array positions are local UI selections, not review identifiers. */
export type ReviewWorkbenchSnapshot = {
  readonly version: 1;
  readonly items: readonly ReviewWorkbenchItem[];
};

export type ReviewWorkbenchItem = {
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly state: "open" | "closed" | "merged";
  readonly draft: boolean;
  readonly relationship: "requested" | "authored" | "team" | "reviewed" | "recently_merged";
  readonly updatedAge: string;
  readonly summary: { readonly description: string } | null;
};
