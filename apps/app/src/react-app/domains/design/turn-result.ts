import type {UIMessage} from 'ai'

export function designResult(messages: UIMessage[], turnId: string | undefined) {
  if (!turnId) return
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.parts) {
      if (part.type !== 'dynamic-tool' || part.toolName !== 'jugglework_design_apply' || part.state !== 'output-available') continue
      try {
        const result = typeof part.output === 'string' ? JSON.parse(part.output) : part.output
        const id = result?.summary?.id
        if (result?.turnId === turnId && typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
          && Number.isInteger(result.index) && result.index >= 0 && result.index < 100) {
          return {id, index:result.index as number, session:result.sessionId as string}
        }
      } catch { /* Incomplete tool output is not a delivery. */ }
    }
  }
}
