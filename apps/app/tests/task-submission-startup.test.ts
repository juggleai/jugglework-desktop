import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { needsCloudPreflight } from "../src/react-app/domains/session/surface/composer/capability-tags";

const sessionSurface = readFileSync(
  new URL("../src/react-app/domains/session/surface/session-surface.tsx", import.meta.url),
  "utf8",
);
const composer = readFileSync(
  new URL("../src/react-app/domains/session/surface/composer/composer.tsx", import.meta.url),
  "utf8",
);
const sessionRoute = readFileSync(
  new URL("../src/react-app/shell/session-route.tsx", import.meta.url),
  "utf8",
);

describe("task submission startup feedback", () => {
  test("enters preparation before awaiting send and clears only the matching session", () => {
    const prepareIndex = sessionSurface.indexOf("setSubmissionPendingIdentity(surfaceIdentity)");
    const sendIndex = sessionSurface.indexOf("const pendingSend = sendDraft(nextDraft, submission)", prepareIndex);
    const awaitIndex = sessionSurface.indexOf("const result = await pendingSend", sendIndex);

    expect(prepareIndex).toBeGreaterThan(-1);
    expect(sendIndex).toBeGreaterThan(prepareIndex);
    expect(awaitIndex).toBeGreaterThan(sendIndex);
    expect(sessionSurface).toContain(
      "setSubmissionPendingIdentity((current) => current === surfaceIdentity ? null : current)",
    );
  });

  test("shows an explicit live preparation phase and disables duplicate submit", () => {
    expect(sessionSurface).toContain('data-testid="task-submission-preparing"');
    expect(sessionSurface).toContain("const submissionPreparationLabel = !localSubmissionPreparing");
    expect(sessionSurface).toContain('t("composer.preparing_task")');
    expect(sessionSurface).toContain('t("composer.checking_connections")');
    expect(sessionSurface).toContain('t("composer.restoring_connections")');
    expect(sessionSurface).toContain('t("composer.submitting_task")');
    expect(composer).toContain("props.submissionPreparingLabel ?? t(\"composer.run_task\")");
    expect(composer).toContain("props.submissionPreparing");
  });

  test("keeps ordinary tasks on the fast path and gates explicit Cloud capabilities", () => {
    const sender = readFileSync(new URL("../src/react-app/domains/session/sync/draft-submission.ts", import.meta.url), "utf8");
    expect(sessionRoute).toContain("onSendDraft: createSessionDraftSender({");
    expect(sender).toContain('skipGate: !draft.parts.some');
    expect(sender).toContain('needsCloudPreflight(part.kind, part.name)');
  });

  test("local project plugins do not trigger Cloud checks or suppress other capabilities", () => {
    expect(needsCloudPreflight("extension", "HyperFrames")).toBe(false);
    expect(needsCloudPreflight("extension", "HyperFrames Plus")).toBe(true);
    expect(needsCloudPreflight("cloud-mcp", "HyperFrames")).toBe(true);
    expect(needsCloudPreflight("extension", "JuggleGame")).toBe(false);
    expect(needsCloudPreflight("extension", "JuggleGame Plus")).toBe(true);
    expect(needsCloudPreflight("mcp", "local")).toBe(false);
    for (const kind of ["cloud-mcp", "cloud-skill"] as const) {
      expect(["extension", kind].some(k => needsCloudPreflight(k as typeof kind | "extension", "JuggleGame"))).toBe(true);
    }
  });

  test("does not make the composer unavailable during background workspace activation", () => {
    const readinessStart = sessionRoute.indexOf("const canAcceptTask = Boolean(");
    const readinessEnd = sessionRoute.indexOf("const showPreparingStatus", readinessStart);
    const preparingEnd = sessionRoute.indexOf("useEffect(() =>", readinessEnd);
    const readinessBlock = sessionRoute.slice(readinessStart, readinessEnd);
    const preparingBlock = sessionRoute.slice(readinessEnd, preparingEnd);

    expect(readinessBlock).not.toContain("!activatingWorkspaceId");
    expect(preparingBlock).not.toContain("Boolean(activatingWorkspaceId)");
    expect(readinessBlock).toContain("workspaceActivationErrorId !== selectedWorkspaceId");
  });
});
