import type { ReviewWorkbenchItem, ReviewWorkbenchSnapshot } from "../../../packages/types/src/review-workbench";

const relationships: Record<ReviewWorkbenchItem["relationship"], string> = {
  requested: "Review requested",
  authored: "Authored",
  team: "Team review requested",
  reviewed: "Reviewed",
  recently_merged: "Recently merged",
};

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function mountWorkbench(root: HTMLElement, snapshot: ReviewWorkbenchSnapshot) {
  const inbox = document.createElement("section");
  inbox.setAttribute("aria-label", "Pull request inbox");
  inbox.append(text("h2", "Pull request inbox"));
  const list = document.createElement("ul");
  const summary = document.createElement("section");
  summary.id = "summary";
  summary.setAttribute("aria-label", "Pull request summary");
  summary.setAttribute("aria-live", "polite");
  const buttons: HTMLButtonElement[] = [];

  function select(item: ReviewWorkbenchItem, selected: HTMLButtonElement) {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button === selected));
    const state = item.draft && item.state === "open" ? "draft" : item.state;
    const description = text("p", item.summary
      ? item.summary.description.trim() || "No pull request description was provided."
      : "Summary unavailable in this snapshot.");
    description.className = "description";
    summary.replaceChildren(
      text("h2", item.title),
      text("p", `${item.repository} #${item.number} · ${state}`),
      text("p", `${item.author} · ${relationships[item.relationship]} · Updated ${item.updatedAge} ago`),
      text("h3", "Description"),
      description,
    );
  }

  for (const item of snapshot.items) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-controls", summary.id);
    button.append(text("strong", item.title), text("small", `${item.repository} #${item.number}`));
    button.addEventListener("click", () => select(item, button));
    buttons.push(button);
    const row = document.createElement("li");
    row.append(button);
    list.append(row);
  }

  inbox.append(buttons.length ? list : text("p", "No pull requests in this snapshot."));
  root.replaceChildren(inbox, summary);
  if (buttons.length) select(snapshot.items[0], buttons[0]);
  else summary.append(text("h2", "Summary"), text("p", "No pull request selected."));
}

const root = document.querySelector<HTMLElement>("#workbench")!;
try {
  // The desktop host fills the inert block before loading the page. Standalone builds default to empty.
  const snapshot: ReviewWorkbenchSnapshot = JSON.parse(document.querySelector("#review-snapshot")!.textContent!);
  if (snapshot.version !== 1 || !Array.isArray(snapshot.items)) throw new Error("Unsupported snapshot");
  mountWorkbench(root, snapshot);
} catch {
  root.replaceChildren(text("p", "Unable to display this review snapshot."));
}
