import React from "react";
import logo from "./hyperframes.png";

export function HyperFramesIcon({ className = "size-4" }: { className?: string }) {
  return <img src={logo} alt="" aria-hidden draggable={false} className={`shrink-0 object-contain ${className}`} />;
}
