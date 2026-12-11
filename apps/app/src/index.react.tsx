/** @jsxImportSource react */
import * as React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getJuggleWorkDeployment } from "./app/lib/jugglework-deployment";
import { bootstrapTheme } from "./app/theme";
import { initLocale } from "./i18n";
import { getReactQueryClient } from "./react-app/infra/query-client";
import { selectOriginalWindowShell } from "./react-app/shell/original-window-shell";
import "./app/index.css";

const shell = await selectOriginalWindowShell({
  initialize: (product) => {
    bootstrapTheme({ syncNative: !product });
    initLocale();
  },
  loadLegacy: () => import("./react-app/shell/legacy-window-shell"),
  loadProduct: () => import("./react-app/shell/product-workspace-shell"),
});

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element not found");
}

root.dataset.juggleworkDeployment = getJuggleWorkDeployment();

const queryClient = getReactQueryClient();

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {shell}
      </TooltipProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
