import * as React from "react"
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon"
import type { DynamicToolUIPart } from "ai"
import type { JuggleWorkServerClient } from "@/app/lib/jugglework-server"

export type HyperFramesProject = {
  kind: "hyperframes-project"
  turnId: string
  projectId: string
  revision: number
}
export type HyperFramesResult = HyperFramesProject | (Omit<HyperFramesProject, "kind"> & {
  kind: "hyperframes-video"
  path: string
  sha256: string
})

export const HyperFramesResultContext = React.createContext<
  ((result: HyperFramesResult, auto: boolean) => void) | undefined
>(undefined)

function isArtifactVideo(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("artifacts/") || !/\.mp4$/i.test(path)) return false
  if (/[\\:%?#<>"|*\p{Cc}]/u.test(path)) return false
  return path.split("/").every(segment => segment && segment.trim() === segment && !segment.endsWith("."))
}

export function hyperFramesResultFromToolPart(part: DynamicToolUIPart, parentUserId?: string): HyperFramesResult | null {
  if (part.type !== "dynamic-tool" || part.toolName !== "jugglework_hyperframes_render" ||
    part.state !== "output-available" || part.preliminary) return null
  let output: unknown = part.output
  if (typeof output === "string") {
    try {
      output = JSON.parse(output)
    } catch {
      return null
    }
  }
  if (!output || typeof output !== "object" || Array.isArray(output)) return null
  const { kind, turnId, projectId, revision, path, sha256 } = output as Record<string, unknown>
  if (typeof turnId !== "string" || !turnId.trim() ||
    (parentUserId !== undefined && turnId !== parentUserId) ||
    typeof projectId !== "string" || !projectId.trim() ||
    typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return null
  if (kind === "hyperframes-project") return { kind, turnId, projectId, revision }
  if (kind !== "hyperframes-video" ||
    !isArtifactVideo(path) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)) return null
  return { kind, turnId, projectId, revision, path, sha256 }
}

type CardProps = { result: HyperFramesResult; zh: boolean }

// Normal UI messages currently omit parentID. Resolve it from the original session
// pages, including turns where the assistant and its user straddle a page boundary.
export function VerifyHyperFramesParent({ client, workspaceId, sessionId, assistantId, result, zh }: CardProps & {
  client: Pick<JuggleWorkServerClient, "getSessionMessages"> | null
  workspaceId: string
  sessionId: string
  assistantId: string
}) {
  const { turnId } = result
  const key = JSON.stringify([workspaceId, sessionId, assistantId, turnId])
  const [verified, setVerified] = React.useState<string>()
  React.useEffect(() => {
    if (!client) return
    const controller = new AbortController()
    const { signal } = controller
    const verify = async () => {
      let before: string | undefined
      let foundAssistant = false
      const seen = new Set<string>()
      while (!signal.aborted) {
        const { items, page } = await client.getSessionMessages(workspaceId, sessionId, { limit: 100, before, signal })
        if (signal.aborted) return
        const reply = items.find(m => m.info.id === assistantId)?.info
        if (reply) {
          if (reply.role !== "assistant" || reply.parentID !== turnId) return
          foundAssistant = true
        }
        const user = items.find(m => m.info.id === turnId)?.info
        if (user) {
          if (foundAssistant && user.role === "user") setVerified(key)
          return
        }
        if (!page?.hasOlder || !page.olderCursor || seen.has(page.olderCursor)) return
        before = page.olderCursor
        seen.add(before)
      }
    }
    void verify().catch(() => { /* No callback without verified ownership. */ })
    return () => controller.abort()
  }, [client, workspaceId, sessionId, assistantId, turnId, key])
  return client && verified === key ? <HyperFramesResultCard result={result} zh={zh} /> : null
}

export function HyperFramesResultCard({ result, zh }: CardProps) {
  const open = React.useContext(HyperFramesResultContext)
  const announced = React.useRef<string | undefined>(undefined)
  React.useEffect(() => {
    // Transcript updates can recreate both the parsed result and the provider callback.
    const key = JSON.stringify(result)
    if (!open || announced.current === key) return
    announced.current = key
    open(result, true)
  }, [open, result])

  const project = result.kind === "hyperframes-project"
  const detail = project ? `HyperFrames/${result.projectId}/index.html` : result.path
  return (
    <button type="button" disabled={!open} onClick={() => open?.(result, false)}
      className="flex w-full items-center gap-3 rounded-xl border p-3 text-left text-sm enabled:hover:bg-muted disabled:opacity-60">
      <HyperFramesIcon className="size-8" />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{project ? (zh ? "视频动效工坊 · 工程已更新" : "HyperFrames project ready") : (zh ? "视频动效工坊 · 视频已生成" : "HyperFrames video ready")}</span>
        <span className="block truncate text-xs text-muted-foreground" title={detail}>{detail}</span>
      </span>
      <span className="shrink-0">{project ? (zh ? "打开工程" : "Open project") : (zh ? "打开视频" : "Open video")}</span>
    </button>
  )
}
