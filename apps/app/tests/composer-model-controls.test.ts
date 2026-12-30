import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const composerPath = fileURLToPath(
  new URL("../src/react-app/domains/session/surface/composer/composer.tsx", import.meta.url),
);
const sessionSurfacePath = fileURLToPath(
  new URL("../src/react-app/domains/session/surface/session-surface.tsx", import.meta.url),
);

describe("composer model controls", () => {
  test("stay enabled during ordinary generation and disable during steering", () => {
    const composerSource = readFileSync(composerPath, "utf8");
    const modelSelectStart = composerSource.indexOf("<ModelSelect");
    const modelControls = composerSource.slice(modelSelectStart, composerSource.indexOf("/>", modelSelectStart));
    expect(modelControls).toContain("disabled={props.steering}");
    expect(modelControls).toContain("if (!props.steering) props.onModelVariantChange(value)");
    expect(modelControls).toContain("options: props.modelBehaviorOptions");
    expect(composerSource).not.toContain("<ModelBehaviorSelect");
    expect(modelControls).not.toContain("disabled={props.busy}");
  });

  test("tracks steering until the active run stops streaming", () => {
    const sessionSurfaceSource = readFileSync(sessionSurfacePath, "utf8");

    expect(sessionSurfaceSource).toContain(
      "setSteering(true);\n    await submitComposerDraft({ delivery: \"steer\", admissionId:",
    );
    expect(sessionSurfaceSource).toContain("if (!chatStreaming) setSteering(false);");
    expect(sessionSurfaceSource).toContain("steering={steering}");
  });
});
