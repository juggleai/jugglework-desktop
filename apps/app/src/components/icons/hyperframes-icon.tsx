import React from "react";
const logo = new URL("./hyperframes.png", import.meta.url).href;

export function HyperFramesIcon({ className = "size-4" }: { className?: string }) {
  return <img src={logo} alt="" aria-hidden draggable={false} className={`shrink-0 object-contain ${className}`} />;
}
