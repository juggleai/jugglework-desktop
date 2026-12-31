// Owned here: reload vocabulary is part of the extension manifest contract.
// types.ts re-exports it for the rest of the app.
export type ReloadReason = "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";

export type JuggleWorkExtensionSourceFormat =
  | "jugglework-builtin"
  | "jugglework-extension-manifest"
  | "claude-plugin"
  | "opencode-plugin"
  | "mcp-directory"
  | "manual";

export type JuggleWorkExtensionSource = {
  format: JuggleWorkExtensionSourceFormat;
  trusted: boolean;
  origin?: "builtin" | "den" | "workspace" | "local";
  reference?: string;
};

export type JuggleWorkExtensionResourceType =
  | "skill"
  | "agent"
  | "command"
  | "tool"
  | "mcp"
  | "opencode-plugin"
  | "provider"
  | "hook"
  | "context"
  | "secret"
  | "file"
  | "local-service"
  | "native-binary";

export type JuggleWorkExtensionResource = {
  type: JuggleWorkExtensionResourceType;
  id: string;
  label?: string;
  description?: string;
  path?: string;
  command?: string[];
  envKey?: string;
  packageName?: string;
  providerId?: string;
  mcpServerName?: string;
  localCommandRef?: "jugglework.computerUseMcp" | "jugglework.uiMcp";
  required?: boolean;
};

export type JuggleWorkExtensionContributionType =
  | "settings-panel"
  | "setup-instructions"
  | "composer-prompt"
  | "session-side-panel"
  | "session-rail-item"
  | "control-actions"
  | "server-route"
  | "native-capability"
  | "test-action";

export type JuggleWorkExtensionContribution = {
  type: JuggleWorkExtensionContributionType;
  ref?: string;
  label?: string;
  description?: string;
  prompt?: string;
  location?: "settings-detail" | "composer" | "session-right-pane" | "session-rail" | "server" | "native";
};

export type JuggleWorkExtensionSetup = {
  instructions?: string;
  primaryCta?: string;
  secondaryCta?: string;
  requiredEnv?: string[];
  testActionRef?: string;
};

export type JuggleWorkExtensionLifecycle = {
  reload?: ReloadReason[];
  detection?: string[];
};

// ---------------------------------------------------------------------------
// Enablement — declarative conditions for extension "active" state
// ---------------------------------------------------------------------------

export type EnablementConditionType =
  | "mcp-connected"
  | "plugin-loaded"
  | "provider-connected"
  | "env-set"
  | "permission-granted"
  | "toggle-enabled";

export type EnablementCondition = {
  type: EnablementConditionType;
  /** What to check — MCP server name, plugin id, env key, etc. */
  ref: string;
  /** Human-readable label shown in the UI. */
  label: string;
};

/** Result of evaluating a single enablement condition at runtime. */
export type EnablementResult = {
  condition: EnablementCondition;
  met: boolean;
};

export type JuggleWorkExtensionManifest = {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  preview?: boolean;
  source: JuggleWorkExtensionSource;
  icon?: {
    src?: string;
    simpleIconSlug?: string;
  };
  composer?: {
    prompt: string;
  };
  setup?: JuggleWorkExtensionSetup;
  resources: JuggleWorkExtensionResource[];
  contributions?: JuggleWorkExtensionContribution[];
  lifecycle?: JuggleWorkExtensionLifecycle;
  /** Declarative conditions that must ALL be true for the extension to be "active". */
  enablement?: EnablementCondition[];
  defaultEnabled?: boolean;
  defaultHidden?: boolean;
  platform?: Array<"darwin" | "linux" | "windows" | "web">;
};

export function extensionContribution(
  manifest: JuggleWorkExtensionManifest | undefined,
  type: JuggleWorkExtensionContributionType,
): JuggleWorkExtensionContribution | undefined {
  return manifest?.contributions?.find((contribution) => contribution.type === type);
}

export function extensionResource(
  manifest: JuggleWorkExtensionManifest | undefined,
  type: JuggleWorkExtensionResourceType,
): JuggleWorkExtensionResource | undefined {
  return manifest?.resources.find((resource) => resource.type === type);
}

export function isTrustedBuiltInExtension(manifest: JuggleWorkExtensionManifest | undefined): boolean {
  return manifest?.source.origin === "builtin" && manifest.source.trusted;
}

function windowsComputerUse() {
  return typeof window !== 'undefined' && window.__JUGGLEWORK_ELECTRON__?.meta?.platform === 'windows';
}

export const BUILT_IN_JUGGLEWORK_EXTENSION_MANIFESTS: JuggleWorkExtensionManifest[] = [
  {
    schemaVersion: 1,
    id: "web-clone",
    name: "Website Clone",
    icon: { src: "/ext-web-clone.svg" },
    description: "Recreate a public website as a local, editable HTML preview from a URL or screenshot.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    resources: [{ type: "skill", id: "web-clone", label: "web-clone", required: true }],
    contributions: [{ type: "composer-prompt", ref: "jugglework.web-clone", location: "composer" }],
    defaultEnabled: false,
    platform: ["darwin", "linux", "windows"],
  },
  {
    schemaVersion: 1,
    id: "jugglegame",
    name: "JuggleGame",
    description: "Find templates by gameplay, build local HTML5 games from a template or from scratch, play and export them.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    resources: [{ type: "local-service", id: "jugglegame", label: "JuggleGame project service", required: true }],
    contributions: [{ type: "native-capability", ref: "jugglework.jugglegame", label: "Game Workshop", location: "native" }],
    enablement: [{ type: "toggle-enabled", ref: "jugglegame", label: "Enabled" }],
    defaultEnabled: true,
  },
  {
    schemaVersion: 1,
    id: "jugglework-browser",
    name: "JuggleWork Browser",
    description: "Automate the built-in browser panel that stays visible inside JuggleWork.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    icon: { src: "/jugglework-logo.png" },
    composer: { prompt: "Use the JuggleWork Browser extension to " },
    setup: {
      instructions: "JuggleWork Browser is ready by default in desktop workspaces.",
    },
    resources: [
      {
        type: "opencode-plugin",
        id: "opencode-chrome-devtools",
        packageName: "opencode-chrome-devtools",
        required: true,
      },
    ],
    contributions: [
      { type: "settings-panel", ref: "jugglework.browser.settings", location: "settings-detail" },
      { type: "session-side-panel", ref: "jugglework.browser.panel", location: "session-right-pane" },
      { type: "composer-prompt", prompt: "Use the JuggleWork Browser extension to ", location: "composer" },
    ],
    enablement: [
      { type: "toggle-enabled", ref: "jugglework-browser", label: "Enabled" },
    ],
    lifecycle: { reload: ["plugins", "agents"], detection: ["plugin:opencode-chrome-devtools"] },
    defaultEnabled: true,
  },
  {
    schemaVersion: 1,
    id: "computer-use",
    name: "Computer Use",
    get description() { return windowsComputerUse() ? "Windows · Read-only access to one selected window. Screenshots are optional." : "Mac only: control Mac apps through semantic accessibility refs, screenshots, background-safe clicks, keyboard input, and strict mode."; },
    preview: true,
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    icon: { src: "/jugglework-logo.png" },
    composer: { prompt: "Use Computer Use to " },
    setup: {
      get instructions() { return windowsComputerUse() ? "Windows: connect the local MCP, verify the cua_pair code and authorize one window read." : "Computer Use is Mac only. It runs as a local MCP server backed by the macOS accessibility runtime. Grant Accessibility and Screen Recording permissions when macOS asks, then connect the MCP server in this workspace."; },
      primaryCta: "Connect Computer Use MCP",
      get secondaryCta() { return windowsComputerUse() ? "Verify pairing code" : "Check macOS permissions"; },
      testActionRef: "jugglework.computerUse.healthCheck",
    },
    resources: [
      {
        type: "mcp",
        id: "computer-use-mcp",
        label: "Computer Use MCP",
        mcpServerName: "computer-use",
        get command() { return windowsComputerUse() ? undefined : ["npx", "-y", "@jugglework/handsfree", "mcp"]; },
        localCommandRef: "jugglework.computerUseMcp",
        required: true,
      },
      {
        type: "native-binary",
        id: "computer-use-native",
        get label() { return windowsComputerUse() ? "Windows read-only runtime" : "macOS accessibility runtime"; },
        packageName: "@jugglework/handsfree",
        required: true,
      },
    ],
    contributions: [
      { type: "setup-instructions", ref: "jugglework.computerUse.setup", location: "settings-detail" },
      { type: "native-capability", get ref() { return windowsComputerUse() ? "jugglework.computerUse.windowRead" : "jugglework.computerUse.axPermissions"; }, get label() { return windowsComputerUse() ? "One-time window read" : "Accessibility and Screen Recording"; } },
      { type: "test-action", ref: "jugglework.computerUse.healthCheck", label: "Verify Computer Use MCP" },
      { type: "composer-prompt", prompt: "Use Computer Use to ", location: "composer" },
    ],
    get enablement(): EnablementCondition[] {
      const conditions: EnablementCondition[] = [
        { type: "mcp-connected", ref: "computer-use", label: "MCP server connected" },
      ];
      if (!windowsComputerUse()) {
        conditions.push(
          { type: "permission-granted", ref: "accessibility", label: "Accessibility permission" },
          { type: "permission-granted", ref: "screenRecording", label: "Screen Recording permission" },
        );
      }
      return conditions;
    },
    lifecycle: { reload: ["mcp"], detection: ["mcp:computer-use"] },
    platform: ["darwin", "windows"],
  },
  {
    schemaVersion: 1,
    id: "jugglework-voice",
    name: "Voice Mode",
    description: "Talk to JuggleWork through a Realtime voice panel that drives the same semantic UI controls as JuggleWork UI MCP.",
    preview: true,
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    icon: { src: "/jugglework-logo.png" },
    composer: { prompt: "Use Voice Mode to " },
    setup: {
      instructions: "Voice Mode uses OpenAI Realtime. Save an OpenAI API key in JuggleWork env vars, then open the session rail panel and speak or send a typed voice command.",
      primaryCta: "Save OpenAI key",
      secondaryCta: "Test Realtime",
      requiredEnv: ["OPENAI_REALTIME_API_KEY", "OPENAI_API_KEY"],
      testActionRef: "jugglework.voice.testRealtime",
    },
    resources: [
      { type: "secret", id: "openai-realtime-api-key", envKey: "OPENAI_REALTIME_API_KEY", required: false },
      { type: "secret", id: "openai-api-key", envKey: "OPENAI_API_KEY", required: true },
      { type: "local-service", id: "jugglework-voice-realtime-session", label: "Realtime client-secret minting", required: true },
    ],
    contributions: [
      { type: "settings-panel", ref: "jugglework.voice.settings", location: "settings-detail" },
      { type: "session-side-panel", ref: "jugglework.voice.panel", location: "session-right-pane" },
      { type: "session-rail-item", ref: "jugglework.voice.rail", label: "Voice Mode", location: "session-rail" },
      { type: "server-route", ref: "POST /voice/realtime/session", location: "server" },
      { type: "control-actions", ref: "jugglework.voice.controlActions" },
      { type: "test-action", ref: "jugglework.voice.testRealtime", label: "Test Realtime" },
      { type: "composer-prompt", prompt: "Use Voice Mode to ", location: "composer" },
    ],
    enablement: [
      { type: "toggle-enabled", ref: "jugglework-voice", label: "Enabled" },
      { type: "env-set", ref: "OPENAI_API_KEY", label: "OpenAI API key" },
    ],
    lifecycle: { reload: ["config"], detection: ["env:OPENAI_REALTIME_API_KEY", "env:OPENAI_API_KEY"] },
  },
  {
    schemaVersion: 1,
    id: "google-workspace",
    name: "Google Workspace",
    description: "Let JuggleWork help with meetings, selected Drive files, and Gmail drafts.",
    preview: true,
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    icon: { simpleIconSlug: "google" },
    composer: { prompt: "Use Google Workspace to " },
    setup: {
      instructions: "Connect your Google account to use Calendar, Drive, and Gmail drafts in JuggleWork.",
      primaryCta: "Connect Google Workspace",
      secondaryCta: "Test connection",
      testActionRef: "jugglework.googleWorkspace.testConnection",
    },
    resources: [
      { type: "provider", id: "google-oauth", label: "Google account", providerId: "google-workspace", required: true },
      { type: "local-service", id: "google-workspace-connector", label: "Secure local connection", required: true },
      { type: "tool", id: "google-calendar-read", label: "Calendar", required: true },
      { type: "tool", id: "google-gmail-drafts", label: "Gmail drafts", required: true },
      { type: "tool", id: "google-drive-selected-files", label: "Selected Drive files", required: true },
      { type: "tool", id: "google-gmail-read", label: "Gmail read (opt-in)", required: false },
      { type: "tool", id: "google-drive-full", label: "Full Drive access (opt-in)", required: false },
      { type: "tool", id: "google-calendar-events", label: "Calendar events (opt-in)", required: false },
      { type: "tool", id: "google-chat", label: "Google Chat (opt-in)", required: false },
    ],
    contributions: [
      { type: "settings-panel", ref: "jugglework.googleWorkspace.settings", location: "settings-detail" },
      { type: "test-action", ref: "jugglework.googleWorkspace.testConnection", label: "Test Google Workspace" },
      { type: "composer-prompt", prompt: "Use Google Workspace to ", location: "composer" },
    ],
    lifecycle: { reload: ["config"], detection: ["provider:google-workspace"] },
  },
  {
    schemaVersion: 1,
    id: "ollama",
    name: "Ollama",
    description: "Local model provider at http://localhost:11434.",
    source: { format: "jugglework-builtin", origin: "builtin", trusted: true },
    icon: { src: "/ext-ollama.svg" },
    composer: { prompt: "Use the Ollama extension to " },
    setup: {
      instructions: "Run Ollama locally, choose or pull a model, then add it as an OpenCode provider.",
      primaryCta: "Add Ollama model",
      secondaryCta: "Pull model",
    },
    resources: [
      { type: "local-service", id: "ollama-api", label: "Ollama API", description: "http://localhost:11434", required: true },
      { type: "provider", id: "ollama", providerId: "ollama", packageName: "@ai-sdk/openai-compatible", required: true },
    ],
    contributions: [
      { type: "settings-panel", ref: "jugglework.ollama.settings", location: "settings-detail" },
      { type: "test-action", ref: "jugglework.ollama.listModels", label: "Check local models" },
      { type: "composer-prompt", prompt: "Use the Ollama extension to ", location: "composer" },
    ],
    enablement: [
      { type: "provider-connected", ref: "ollama", label: "Ollama provider" },
    ],
    lifecycle: { reload: ["config"], detection: ["provider:ollama"] },
  },
];
