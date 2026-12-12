import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

const page = () => read("react-app/shell/juggleGamePage.tsx");
const sidebar = () => read("react-app/shell/jugglegameSidebar.tsx");
const panel = () => read("react-app/shell/jugglegamePanel.tsx");

describe("workshop shell", () => {
  test("stands on the shared rail and inset surface instead of its own frame", () => {
    const source = page();
    expect(source).toContain("bg-dls-sidebar mac:titlebar-drag");
    expect(source).toContain("<AppNavigationRail {...props} />");
    expect(source).toContain('<AppInsetSurface className="flex-col" testId="jugglegame-inset">');
  });

  test("keeps the three zones the spec names: library, canvas, panel", () => {
    const source = page();
    expect(source).toContain("<JuggleGameSidebar");
    expect(source).toContain('data-testid="jugglegame-main"');
    expect(source).toContain('data-testid="jugglegame-chat"');
    expect(source).toContain('data-testid="jugglegame-statusbar"');
    expect(sidebar()).toContain('data-testid="jugglegame-library"');
    // The library lists both a person's games and the templates they can copy.
    expect(sidebar()).toContain("jugglegame-project-");
    expect(sidebar()).toContain("jugglegame-template-");
  });

  test("shares the workspace sidebar width and its interactions with the other surfaces", () => {
    const source = page();
    expect(source).toContain("useWorkspaceShellLayout({ expandedRightWidth: 520 })");
    expect(source).toContain('"--jugglework-left-sidebar-width": appInsetSidebarCssWidth(leftSidebarWidth)');
    expect(source).toContain("<AppSecondarySidebarTopControls sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} />");
    expect(source).toContain("<AppSecondarySidebarResizeHandle");
    expect(source).toContain("startLeftSidebarResize");
    expect(source).toContain("transition-[width] duration-200 ease-linear");
    expect(source).toContain("data-app-secondary-sidebar-frame");
  });

  test("stacks below the width where three columns stop fitting and returns focus on close", () => {
    const source = page();
    expect(source).toContain("juggleGameIsCompact(frame.clientWidth)");
    expect(source).toContain("new ResizeObserver(measure)");
    // The two panels become drawers, and each trigger says whether its drawer is open.
    expect(source).toContain("aria-expanded={libraryOpen}");
    expect(source).toContain("aria-pressed={panelVisible}");
    expect(source).toContain('"absolute inset-y-0 left-0 z-20');
    expect(source).toContain('"absolute inset-y-0 right-0 z-20');
    // Escape closes whichever drawer is open, and focus goes back to the button that opened it.
    expect(source).toContain('event.key !== "Escape"');
    expect(source).toContain("libraryTrigger.current?.focus()");
    expect(source).toContain("panelTrigger.current?.focus()");
  });
});

describe("workshop colours", () => {
  test("uses design tokens only, with no private palette and no literal colours", () => {
    for (const [name, source] of [["page", page()], ["sidebar", sidebar()], ["panel", panel()]] as const) {
      expect({ name, hex: source.match(/#[0-9a-fA-F]{3,8}\b/g) }).toEqual({ name, hex: null });
      expect(source).not.toContain("bg-black");
      expect(source).not.toContain("bg-white");
      expect(source).not.toContain("text-red-");
      // New colours would have to arrive as a token, not as a Tailwind palette class.
      expect(source).toContain("dls-");
    }
    expect(sidebar()).toContain("bg-[var(--app-secondary-sidebar-bg)]");
  });
});

describe("workshop wording", () => {
  test("takes every label from the locale bundle rather than from the source", () => {
    for (const [name, source] of [["page", page()], ["sidebar", sidebar()], ["panel", panel()]] as const) {
      expect({ name, cjk: source.match(/[\u4e00-\u9fff]/g) }).toEqual({ name, cjk: null });
    }
    expect(page()).toContain('t("jugglegame.library")');
    expect(page()).toContain('t("jugglegame.panel")');
    expect(sidebar()).toContain('t("jugglegame.my_games")');
    expect(sidebar()).toContain('t("jugglegame.templates")');
  });
});

describe("empty state and starting a game", () => {
  test("offers the shelf as cards and keeps the brief in the panel", () => {
    expect(page()).toContain('data-testid="jugglegame-template-cards"');
    expect(page()).toContain("jugglegame-card-");
    expect(page()).toContain("<JuggleGameCreatePanel");
    expect(panel()).toContain('data-testid="jugglegame-create"');
    // Copying a template as it is must stay reachable without writing a sentence.
    expect(panel()).toContain('t("jugglegame.remix")');
  });

  test("cancel returns to the shelf and leaves no draft behind", () => {
    expect(page()).toContain("cancelDraft()");
    expect(page()).toContain("onCancel={cancelCreate}");
    expect(panel()).toContain('t("jugglegame.create_cancel")');
    // Escape cancels the draft rather than merely hiding the panel.
    expect(page()).toContain("if (creating && panelOpen) cancelCreate();");
  });

  test("the draft decides both actions, so the buttons and the code agree", () => {
    expect(page()).toContain("const action = draftAction(");
    expect(panel()).toContain("canStartDraft(draft)");
    expect(panel()).toContain("canRemixDraft(draft)");
  });
});

describe("the create and check panel", () => {
  test("shows the binding, the way back and the progress", () => {
    expect(page()).toContain('data-testid="jugglegame-session-state"');
    expect(page()).toContain('t("jugglegame.session_bound")');
    expect(page()).toContain('data-testid="jugglegame-panel-open-session"');
    expect(page()).toContain("busy ? ` · ${t(\"jugglegame.working\")}` : \"\"");
  });

  test("separates the four kinds of evidence and folds them away", () => {
    for (const label of ["check_validate", "check_playtest", "check_simulate", "check_cover"]) {
      expect(panel()).toContain(`t("jugglegame.${label}")`);
    }
    expect(panel()).toContain("<details");
    expect(panel()).toContain("<summary");
    expect(panel()).toContain('data-testid="jugglegame-cover-preview"');
  });
});
