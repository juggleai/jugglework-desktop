/** @jsxImportSource react */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { Toaster, toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReviewPageSurface } from "@/react-app/domains/reviews/review-page";
import { PlatformProvider } from "@/react-app/kernel/platform";
import { bootstrapTheme } from "@/app/theme";
import { initLocale } from "@/i18n";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import "@/app/index.css";

type Bridge = { version: number; request(input: object): Promise<unknown> };
const bridge = (window as Window & { juggleworkCodeReview?: Bridge }).juggleworkCodeReview;
const root = document.getElementById("root")!;
const noop = () => {};
bootstrapTheme();
initLocale();

function mount(workspaceId: string, initialReviewId: string | null, request: Bridge["request"]) {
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
    const showError = (error: unknown) => toast.error(error instanceof Error ? error.message : "Code Review request failed.");
    return <ReviewPageSurface workspaceId={workspaceId} reviewId={reviewId} active embeddedWorkbench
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
  if (!bridge || bridge.version !== 1) throw new Error("Unsupported Code Review bridge");
  const state = await bridge.request({ method: "bootstrap" }) as { workspaceId?: unknown; reviewId?: unknown };
  if (typeof state?.workspaceId !== "string" || !state.workspaceId) throw new Error("Code Review workspace unavailable");
  mount(state.workspaceId, typeof state.reviewId === "string" ? state.reviewId : null, input => bridge.request(input));
})().catch(() => { root.textContent = "代码审查暂不可用 / Code Review unavailable"; });
