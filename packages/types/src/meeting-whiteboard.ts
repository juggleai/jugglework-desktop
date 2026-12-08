// Collaborative whiteboard wire contract, schema version 1.
// Authority: docs/meeting/12-collaborative-whiteboard-contract.md.
// Element bodies are opaque Excalidraw JSON; only the merge fields are parsed.
import { z } from "zod"

export const WHITEBOARD_SCHEMA_VERSION = 1 as const

export const WHITEBOARD_LIMITS = {
  /** One board per meeting in phase one; the server returns the existing board. */
  boardsPerMeeting: 1,
  elementsPerBoard: 5000,
  elementsPerWrite: 200,
  elementBytes: 256 * 1024,
  boardBytes: 32 * 1024 * 1024,
  writesPerSecond: 10,
  elementsPerPage: 500,
  pageBytes: 2 * 1024 * 1024,
  idMax: 128,
  elementIdMax: 64,
} as const

const L = WHITEBOARD_LIMITS
const id = z.string().min(1).max(L.idMax)
// Excalidraw nanoids and board/file ids are URL-safe tokens.
const pathId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const revisionOrZero = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positiveRevision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

export const whiteboardStatusSchema = z.enum(["active", "locked", "closed"])
export type WhiteboardStatus = z.infer<typeof whiteboardStatusSchema>

export const whiteboardViewSchema = z.object({
  id,
  schemaVersion: z.literal(WHITEBOARD_SCHEMA_VERSION),
  meetingId: id,
  status: whiteboardStatusSchema,
  revision: revisionOrZero,
  createdByUserId: id,
  presentation: z.discriminatedUnion("state", [
    z.object({ state: z.literal("idle"), epoch: revisionOrZero, startedByUserId: z.null() }),
    z.object({ state: z.literal("presenting"), epoch: positiveRevision, startedByUserId: id }),
  ]).optional(),
}).strict()

export const whiteboardCapabilitiesSchema = z.object({
  enabled: z.boolean(),
  schemaVersions: z.array(z.number().int()),
  pollIntervalMs: z.number().int().positive().optional(),
  /** Phase one never accepts uploads. */
  files: z.boolean().optional(),
  presentation: z.boolean().optional(),
  limits: z.record(z.string(), z.number()).optional(),
})

export const whiteboardElementsPageSchema = z.object({
  elements: z.array(z.unknown()).max(L.elementsPerPage),
  revision: revisionOrZero,
  throughRevision: revisionOrZero,
  status: whiteboardStatusSchema,
  hasMore: z.boolean(),
  nextCursor: z.string().min(1).max(512).nullable(),
}).strict()
  .refine(page => !page.hasMore || page.nextCursor !== null, { message: "hasMore requires nextCursor", path: ["nextCursor"] })

export const whiteboardRejectedSchema = z.object({
  id: pathId,
  version: positiveRevision,
  versionNonce: z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
}).strict()

export const whiteboardWriteResultSchema = z.object({
  revision: revisionOrZero,
  accepted: z.array(pathId).max(L.elementsPerWrite),
  rejected: z.array(whiteboardRejectedSchema).max(L.elementsPerWrite),
}).strict()

export const whiteboardControlActionSchema = z.enum(["lock", "unlock", "close"])

export const whiteboardCreateRequestSchema = z.object({
  sessionId: id,
  requestId: id,
}).strict()

export const whiteboardWriteRequestSchema = z.object({
  sessionId: id,
  requestId: id,
  baseRevision: revisionOrZero,
  elements: z.array(z.unknown()).min(1).max(L.elementsPerWrite),
}).strict()

export type WhiteboardView = z.infer<typeof whiteboardViewSchema>
export type WhiteboardCapabilities = z.infer<typeof whiteboardCapabilitiesSchema>
export type WhiteboardElementsPage = z.infer<typeof whiteboardElementsPageSchema>
export type WhiteboardWriteResult = z.infer<typeof whiteboardWriteResultSchema>
export type WhiteboardRejected = z.infer<typeof whiteboardRejectedSchema>
export type WhiteboardControlAction = z.infer<typeof whiteboardControlActionSchema>
export type WhiteboardCreateRequest = z.infer<typeof whiteboardCreateRequestSchema>
export type WhiteboardWriteRequest = z.infer<typeof whiteboardWriteRequestSchema>

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string }

// The reason names only where and how validation failed, never the offending value.
function run<T>(schema: z.ZodType<T>, value: unknown): ParseResult<T> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, value: result.data }
  const issue = result.error.issues[0]
  const path = issue?.path.map(String).join(".") || "(root)"
  return { ok: false, reason: `${path}: ${issue?.code ?? "invalid"}` }
}

export function parseWhiteboardView(value: unknown): ParseResult<WhiteboardView> {
  return run(whiteboardViewSchema, value)
}

export function parseWhiteboardCapabilities(value: unknown): ParseResult<WhiteboardCapabilities> {
  return run(whiteboardCapabilitiesSchema, value)
}

export function parseWhiteboardElementsPage(value: unknown): ParseResult<WhiteboardElementsPage> {
  return run(whiteboardElementsPageSchema, value)
}

export function parseWhiteboardWriteResult(value: unknown): ParseResult<WhiteboardWriteResult> {
  return run(whiteboardWriteResultSchema, value)
}

export function parseWhiteboardCreateRequest(value: unknown): ParseResult<WhiteboardCreateRequest> {
  return run(whiteboardCreateRequestSchema, value)
}

export function parseWhiteboardWriteRequest(value: unknown): ParseResult<WhiteboardWriteRequest> {
  return run(whiteboardWriteRequestSchema, value)
}

/**
 * `enabled` is true only when the server explicitly opts in for schema version 1.
 * Phase one always reports files:false; an older server omits the field.
 */
export function readWhiteboardCapabilities(value: unknown): { enabled: boolean; files: boolean; presentation?: true } {
  const parsed = parseWhiteboardCapabilities(value)
  if (!parsed.ok) return { enabled: false, files: false }
  const enabled = parsed.value.enabled === true && parsed.value.schemaVersions.includes(WHITEBOARD_SCHEMA_VERSION)
  return { enabled, files: enabled && parsed.value.files === true,
    ...(enabled && parsed.value.presentation === true ? { presentation: true as const } : {}) }
}
