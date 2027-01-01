/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create } from "react-test-renderer";
import { t } from "../src/i18n";
import { parseToolUrl, ToolsLauncher } from "../src/react-app/domains/session/panel/tools-launcher";
import { SidePanel } from "../src/react-app/domains/session/panel/side-panel";
import { usePanelTabStore } from "../src/react-app/domains/session/panel/panel-tab-store";

describe("session tools launcher", () => {
  test("normalizes web URLs without turning plain input into a search", () => {
    expect(parseToolUrl(" example.com/docs ")).toBe("https://example.com/docs");
    expect(parseToolUrl("http://localhost:5173")).toBe("http://localhost:5173/");
    expect(parseToolUrl("localhost:5173/docs")).toBe("https://localhost:5173/docs");
    expect(parseToolUrl("file:///project/index.html")).toBeNull();
    expect(parseToolUrl(" file:///project/my page/index.html ", true)).toBe("file:///project/my%20page/index.html");
    expect(parseToolUrl("file://otherhost/project/index.html", true)).toBeNull();
    for (const input of ["", "search text", "javascript:alert(1)", "file:///tmp/file", "ftp://example.com", "https://user:pass@example.com", "/tmp/file", "http:example.com"]) {
      expect(parseToolUrl(input)).toBeNull();
    }
  });

  test("renders an address field and the three tool shortcuts without opening anything", () => {
    const unexpected = () => { throw new Error("Tool opened without a user action"); };
    const html = renderToStaticMarkup(<ToolsLauncher
      onOpenUrl={async () => unexpected()}
      onFiles={unexpected}
      onTerminal={unexpected}
      onExtensions={unexpected}
    />);
    expect(html).toContain(`aria-label="${t("session.tools_enter_url")}"`);
    for (const label of [t("session_files.entry"), t("terminal.title"), t("extensions.title")]) {
      expect(html).toContain(`>${label}</span>`);
    }
    expect(html.match(/ disabled=""/g)).toHaveLength(1); // Empty URL submit.
  });

  test("renders a selected New tab and its launcher on the first open of an empty panel", () => {
    const sessionId = "tools-panel-launcher-fallback";
    const html = renderToStaticMarkup(<SidePanel
      sessionId={sessionId}
      client={null}
      workspaceId={null}
      workspaceRoot=""
      onClose={() => {}}
      fullscreen={false}
      onToggleFullscreen={() => {}}
      onNewTab={() => {}}
      renderLauncher={(id) => <div data-test-launcher={id}><ToolsLauncher /></div>}
      renderTool={() => null}
    />);
    expect(html).toMatch(/data-test-launcher="launcher:[0-9a-f-]{36}"/);
    expect(html).toContain("data-session-tools-launcher");
    const tabButton = html.match(/<button\b[^>]*aria-label="Select tab: [^"]+"[^>]*>/)?.[0];
    expect(tabButton).toContain(`aria-label="Select tab: ${t("session.tools_new_tab")}"`);
    expect(tabButton).toContain('aria-pressed="true"');
    expect(usePanelTabStore.getState().sessions[sessionId]).toBeUndefined();
  });

  test("leaves extensions available when desktop tools are unavailable", () => {
    const html = renderToStaticMarkup(<ToolsLauncher onExtensions={() => {}} />);
    expect(html).not.toContain("<form");
    expect(html.match(/ disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain(`>${t("jugglemotion.editor")}</span>`);
    expect(html).not.toContain(`>${t("jugglegame.try_template")}</span>`);
    expect(html).not.toContain(`>${t("navigation.juggle3d")}</span>`);
  });

  test("submits only a valid URL and routes each shortcut to its own handler", async () => {
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    const opens: string[] = [];
    let view: ReturnType<typeof create> | undefined;
    try {
      await act(async () => {
        view = create(<ToolsLauncher
          allowLocalHtml
          onOpenUrl={async (url) => { opens.push(url); }}
          onFiles={() => opens.push("files")}
          onTerminal={() => opens.push("terminal")}
          onExtensions={() => opens.push("extensions")}
          onMotion={() => opens.push("motion")}
          onGame={() => opens.push("game")}
          workshops={[{ id: "juggle3d", label: t("navigation.juggle3d"), open: () => opens.push("three-d") }]}
        />);
      });
      const root = view!.root;
      const change = async (value: string) => act(async () => root.findByType("input").props.onChange({ target: { value }, currentTarget: { value } }));
      const submit = async () => act(async () => root.findByType("form").props.onSubmit({ preventDefault() {} }));
      expect(opens).toEqual([]);
      await change("file:///tmp/note");
      await submit();
      expect(root.findByProps({ role: "alert" })).toBeTruthy();
      expect(opens).toEqual([]);
      await change("example.com/docs");
      await submit();
      expect(root.findAllByProps({ role: "alert" })).toHaveLength(0);
      await change("file:///project/index.html");
      await submit();
      for (const button of root.findAllByType("button").filter(item => item.props.type === "button")) {
        await act(async () => button.props.onClick({ defaultPrevented: false }));
      }
      expect(opens).toEqual(["https://example.com/docs", "file:///project/index.html", "files", "terminal", "extensions", "motion", "game", "three-d"]);
    } finally {
      await act(async () => view?.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  });
});
