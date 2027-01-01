import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "bun:test"

const messageListPath = fileURLToPath(
  new URL("../src/components/chat/message-list.tsx", import.meta.url),
)

describe("message list hover actions", () => {
  test("assistant action bar gates on the live group, not the list-wide streaming flag", () => {
    const source = readFileSync(messageListPath, "utf8")

    // Only the last rendered group is live, even with a hidden continuation at the tail.
    expect(source).toContain("isLastGroup={item === items.at(-1)}")
    expect(source).toContain("const isLiveGroup = isStreaming && isLastGroup")

    // History blocks must keep copy/fork/revert/timestamp while another run
    // streams; only the actively streaming block hides its action bar.
    expect(source).toContain("{lastTextMessage && !isLiveGroup && (")
    expect(source).not.toContain("{lastTextMessage && !isStreaming && (")
  })
})
