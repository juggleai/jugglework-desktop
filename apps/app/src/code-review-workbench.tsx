/** @jsxImportSource react */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import type { CodeReviewWorkbenchLayout } from "@/app/lib/desktop";
import { Toaster, toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReviewPageSurface } from "@/react-app/domains/reviews/review-page";
import { PlatformProvider } from "@/react-app/kernel/platform";
import { bootstrapTheme } from "@/app/theme";
import { initLocale } from "@/i18n";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import "@/app/index.css";

type Bridge = { version: number; request(input: object): Promise<unknown>; onLayout(listener: (layout: CodeReviewWorkbenchLayout) => void): () => void };
const bridge = (window as Window & { juggleworkCodeReview?: Bridge }).juggleworkCodeReview;
const root = document.getElementById("root")!;
const noop = () => {};
bootstrapTheme();
initLocale();

function mount(workspaceId: string, initialReviewId: string | null, initialLayout: CodeReviewWorkbenchLayout, bridge: Bridge) {
  const request = (input: object) => bridge.request(input);
  const send = (method: string, reviewId?: string, input?: unknown) => request({ method, reviewId, input });
  // The workspace parameter is never sent back to the host. All review calls
  // are scoped by the host, and only explicitly supported methods are exposed.
  const endpoint = {
    baseUrl: "code-review-workbench", workspaceId, isRemote: false,
    client: {
      getReviewConnection: () => send("connection"),
      listReviews: (_: string, input: unknown) => send("inbox", undefined, input),
      getReview: (_: string, id: string) => send("detail", id),
      getReviewChecks: (_: string, id: string) => send("checks", id),
      listReviewFiles: (_: string, id: string, input: unknown) => send("files", id, input),
      listReviewThreads: (_: string, id: string, input: unknown) => send("threads", id, input),
      getReviewRun: (_: string, id: string) => send("run", id),
      startReviewRun: (_: string, id: string, input: unknown) => send("startRun", id, input),
      cancelReviewRun: (_: string, id: string) => send("cancelRun", id),
      publishReview: (_: string, id: string, input: unknown) => send("publish", id, input),
      mutatePullRequest: (_: string, id: string, input: unknown) => send("pullRequestAction", id, input),
      createReviewFix: (_: string, id: string, input: unknown) => send("createFix", id, input),
      listAutomationDependencies: () => send("models"),
    },
  } as unknown as ResolvedWorkspaceEndpoint;
  const query = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  function Workbench() {
    const [reviewId, setReviewId] = useState(initialReviewId);
    const [layout, setLayout] = useState(initialLayout);
    useLayoutEffect(() => bridge.onLayout(setLayout), []);
    const showError = (error: unknown) => toast.error(error instanceof Error ? error.message : "Code Review request failed.");
    return <ReviewPageSurface workspaceId={workspaceId} reviewId={reviewId} active embeddedWorkbench hostLayout={layout}
      workspace={{ endpoint, error: null, loading: false }} onSelectReview={id => {
        void request({ method: "selectReview", reviewId: id }).then(() => setReviewId(id), showError);
      }}
      onOpenAccount={noop} onOpenHome={noop} onOpenApps={noop} onOpenChat={noop} onOpenSettings={noop}
      onOpenTaskSearch={noop} onOpenCreateWorkspace={noop} onOpenConnect={noop}
       hostConnection={({ refresh }) => { void request({ method: "openConnection" }).then(refresh).catch(showError); }}
      onOpenReviewSession={sessionId => { void request({ method: "openReviewSession", reviewId, input: { sessionId } }).catch(showError); }} />;
  }
  createRoot(root).render(<QueryClientProvider client={query}><TooltipProvider>
    <PlatformProvider value={{ platform: "desktop", openLink: noop, restart: async () => {}, notify: async () => {} }}>
      <Workbench />
      <Toaster />
    </PlatformProvider>
  </TooltipProvider></QueryClientProvider>);
}

void (async () => {
  if (!bridge || bridge.version !== 2) throw new Error("Unsupported Code Review bridge");
  const state = await bridge.request({ method: "bootstrap" }) as { workspaceId?: unknown; reviewId?: unknown; layout?: CodeReviewWorkbenchLayout };
  if (typeof state?.workspaceId !== "string" || !state.workspaceId || !state.layout) throw new Error("Code Review workspace unavailable");
  mount(state.workspaceId, typeof state.reviewId === "string" ? state.reviewId : null, state.layout, bridge);
})().catch(() => { root.textContent = "代码审查暂不可用 / Code Review unavailable"; });
