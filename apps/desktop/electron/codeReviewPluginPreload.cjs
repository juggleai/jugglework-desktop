const { contextBridge, ipcRenderer } = require("electron");

let latestLayout;
const layoutListeners = new Set();
ipcRenderer.on("jugglework:code-review-workbench-host:layout", (_event, layout) => {
  latestLayout = layout;
  for (const listener of layoutListeners) listener(layout);
});

// This preload is only for the isolated, verified full-workbench renderer.
contextBridge.exposeInMainWorld("juggleworkCodeReview", Object.freeze({
  version: 2,
  request: input => ipcRenderer.invoke("jugglework:code-review-workbench:v1", JSON.stringify(input)),
  onLayout: listener => {
    layoutListeners.add(listener);
    if (latestLayout) listener(latestLayout);
    return () => layoutListeners.delete(listener);
  },
}));

let railHint;
let label;
const hide = () => railHint?.remove();
window.addEventListener("pointermove", hide, { capture: true, passive: true });
ipcRenderer.on("jugglework:code-review-workbench-host:rail-hint", (_event, hint) => {
  if (!hint) { hide(); return; }
  if (!railHint) {
    railHint = document.createElement("div");
    railHint.setAttribute("aria-hidden", "true");
    Object.assign(railHint.style, {
      all: "initial", position: "fixed", left: "6px", top: "0", pointerEvents: "none", zIndex: "2147483647",
    });
    label = document.createElement("span");
    Object.assign(label.style, {
      display: "block", font: "400 12px/16px system-ui, sans-serif", padding: "6px 12px", borderRadius: "12px",
      maxWidth: "min(320px, calc(100vw - 36px))", overflowWrap: "anywhere", boxShadow: "0 4px 14px rgba(0, 0, 0, .22)",
    });
    railHint.attachShadow({ mode: "closed" }).append(label);
  }
  label.textContent = hint.label;
  label.style.backgroundColor = hint.dark ? "#edeef0" : "#1c2024";
  label.style.color = hint.dark ? "#111113" : "#ffffff";
  if (!railHint.isConnected) document.documentElement.append(railHint);
  const height = railHint.offsetHeight;
  railHint.style.top = `${Math.max(4, Math.min(innerHeight - height - 4, hint.centerY - height / 2))}px`;
});
