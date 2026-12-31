import { createContext, useContext } from "react";

export type MotionHandoff = { text: string } | { jobId: string; name: string; bytes: number };
export type MotionSource = { workspaceId: string; sessionId: string };
export const MotionHandoffContext = createContext<(MotionSource & {
  open: (input: MotionHandoff) => void;
}) | null>(null);

export function useMotionHandoff(workspaceId: string, sessionId: string) {
  const source = useContext(MotionHandoffContext);
  return source && source.workspaceId === workspaceId && source.sessionId === sessionId ? source.open : null;
}
