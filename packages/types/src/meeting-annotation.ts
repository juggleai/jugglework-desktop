// Meeting multi-user annotation wire contract, schema version 1.
// Authority: jugglework-server openspec/changes/add-meeting-collaboration/design.md;
// Desktop copy: docs/superpowers/specs/2026-11-26-meeting-annotation-server-contract.md.
// Every object is strict: unknown fields are rejected so a client cannot smuggle
// authorship or other server-owned fields into a request.
import { z } from "zod"

export const MEETING_ANNOTATION_SCHEMA_VERSION = 1 as const
export const MEETING_COLLAB_NOTICE_NAME = "jw:meeting-collab" as const

// Drawing limits are the strictest shared-side presenter's (Windows native
// semantic overlay: one 64 KiB message per scene). Anything the server accepts
// must be drawable by every presenter, or one participant could stop
// annotation for everyone with a stroke the sharer cannot render.
export const MEETING_ANNOTATION_LIMITS = {
  requestBytes: 64 * 1024,
  pointsPerStroke: 256,
  /** Across all retained elements of one source; a shape counts as 2 points. */
  scenePoints: 2048,
  elementsPerSource: 128,
  idsPerDelete: 128,
  undoPerActor: 80,
  eventsPageMax: 256,
  idMax: 128,
  elementIdMax: 64,
  sizeMax: 32,
} as const

/** The palette every presenter supports. */
export const MEETING_ANNOTATION_COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#a855f7"] as const

const L = MEETING_ANNOTATION_LIMITS

const id = z.string().min(1).max(L.idMax)
// sourceId, whiteboard ids and element ids are URL-safe tokens.
const pathId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const elementId = pathId
const ratio = z.number().finite().min(0).max(1)
const positiveRevision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const revisionOrZero = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const color = z.enum(MEETING_ANNOTATION_COLORS)
const size = z.number().int().positive().max(L.sizeMax)
const dimension = z.number().int().min(1).max(16384)

const sourceKeyShape = {
  schemaVersion: z.literal(MEETING_ANNOTATION_SCHEMA_VERSION),
  meetingId: id,
  sourceId: pathId,
  sourceEpoch: id,
}
export const annotationSourceKeySchema = z.object(sourceKeyShape).strict()

const strokeShape = {
  id: elementId,
  type: z.literal("stroke"),
  color,
  size,
  highlight: z.boolean(),
  points: z.array(ratio).min(4).max(L.pointsPerStroke * 2).refine(points => points.length % 2 === 0, "odd point count"),
}
const shapeShape = {
  id: elementId,
  type: z.literal("shape"),
  kind: z.enum(["arrow", "rectangle", "ellipse"]),
  color,
  size,
  x1: ratio, y1: ratio, x2: ratio, y2: ratio,
}
const authorShape = {
  authorUserId: id,
  authorSessionId: id,
  createdRevision: positiveRevision,
}

/** Element as submitted by a client: no author or revision. */
export const annotationElementDraftSchema = z.discriminatedUnion("type", [
  z.object(strokeShape).strict(),
  z.object(shapeShape).strict(),
])
/** Element as stored by the server. */
export const annotationElementSchema = z.discriminatedUnion("type", [
  z.object({ ...strokeShape, ...authorShape }).strict(),
  z.object({ ...shapeShape, ...authorShape }).strict(),
])

const elementIds = z.array(elementId).min(1).max(L.idsPerDelete)

export const annotationOperationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add"), element: annotationElementDraftSchema }).strict(),
  z.object({ type: z.literal("delete"), elementIds }).strict(),
  z.object({ type: z.literal("undo"), targetOpId: id }).strict(),
  z.object({ type: z.literal("clear") }).strict(),
])

export const annotationSubmitRequestSchema = z.object({
  sessionId: id,
  opId: id,
  actorSeq: positiveRevision,
  permissionVersion: positiveRevision,
  operation: annotationOperationSchema,
}).strict()

const pauseReason = z.enum(["minimized", "unavailable", "presentation-failed"])
const clientCloseReason = z.enum(["owner", "host", "resized", "share-stopped"])
const eventCloseReason = z.enum(["owner", "host", "resized", "share-stopped", "owner-left", "lease-expired", "meeting-ended"])
const controlBase = { sessionId: id, requestId: id }

export const annotationControlRequestSchema = z.discriminatedUnion("action", [
  z.object({ ...controlBase, action: z.literal("permissions"), participantsAllowed: z.boolean() }).strict(),
  z.object({ ...controlBase, action: z.literal("pause"), reason: pauseReason }).strict(),
  z.object({ ...controlBase, action: z.literal("resume") }).strict(),
  z.object({ ...controlBase, action: z.literal("close"), reason: clientCloseReason }).strict(),
  z.object({ ...controlBase, action: z.literal("presented"), revision: revisionOrZero }).strict(),
])

export const annotationCreateSourceRequestSchema = z.object({
  sessionId: id,
  sourceId: pathId,
  requestId: id,
  kind: z.enum(["screen", "window"]),
  width: dimension,
  height: dimension,
}).strict()

export const annotationPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add"), element: annotationElementSchema }).strict(),
  z.object({ type: z.literal("delete"), elementIds, deletedElements: z.array(annotationElementSchema).max(L.idsPerDelete) }).strict(),
  z.object({
    type: z.literal("undo"),
    targetOpId: id,
    removeIds: z.array(elementId).max(L.elementsPerSource),
    restoreElements: z.array(annotationElementSchema).max(L.elementsPerSource),
  }).strict(),
  z.object({ type: z.literal("clear") }).strict(),
  z.object({ type: z.literal("permissions"), permissionVersion: positiveRevision, participantsAllowed: z.boolean() }).strict(),
  z.object({ type: z.literal("pause"), reason: pauseReason }).strict(),
  z.object({ type: z.literal("resume") }).strict(),
  z.object({ type: z.literal("close"), reason: eventCloseReason }).strict(),
])

export const annotationEventSchema = z.object({
  ...sourceKeyShape,
  revision: positiveRevision,
  actorUserId: id,
  actorSessionId: id,
  opId: id,
  payload: annotationPayloadSchema,
}).strict()

export const annotationUndoEntrySchema = z.object({
  opId: id,
  revision: positiveRevision,
  addedIds: z.array(elementId).max(L.elementsPerSource),
  deletedElements: z.array(annotationElementSchema).max(L.elementsPerSource),
}).strict()

export const annotationSnapshotSchema = z.object({
  ...sourceKeyShape,
  revision: revisionOrZero,
  permissionVersion: positiveRevision,
  participantsAllowed: z.boolean(),
  status: z.enum(["active", "paused", "closed"]),
  clearRevision: revisionOrZero,
  presentedRevision: revisionOrZero,
  ownerUserId: id,
  ownerSessionId: id,
  kind: z.enum(["screen", "window"]),
  width: dimension,
  height: dimension,
  elements: z.array(annotationElementSchema).max(L.elementsPerSource),
  myUndo: z.array(annotationUndoEntrySchema).max(L.undoPerActor),
  /** Highest actorSeq the server has accepted from the caller's session in this epoch; 0 if none. */
  myActorSeq: revisionOrZero,
}).strict()

/** One entry of `GET /:meetingId/annotation-sources`: the source part of a snapshot. */
export const annotationSourceSummarySchema = z.object({
  ...sourceKeyShape,
  revision: revisionOrZero,
  permissionVersion: positiveRevision,
  participantsAllowed: z.boolean(),
  status: z.enum(["active", "paused", "closed"]),
  ownerUserId: id,
  ownerSessionId: id,
  kind: z.enum(["screen", "window"]),
  width: dimension,
  height: dimension,
}).strict()

export const annotationEventsPageSchema = z.object({
  events: z.array(annotationEventSchema).max(L.eventsPageMax),
  throughRevision: revisionOrZero,
  hasMore: z.boolean(),
}).strict()

export const meetingCollabNoticeSchema = z.object({
  schemaVersion: z.literal(MEETING_ANNOTATION_SCHEMA_VERSION),
  kind: z.enum(["annotation", "whiteboard"]),
  meetingId: id,
  resourceId: pathId,
  epoch: id.optional(),
  revision: revisionOrZero,
}).strict()

export type AnnotationSourceKey = z.infer<typeof annotationSourceKeySchema>
export type AnnotationElementDraft = z.infer<typeof annotationElementDraftSchema>
export type AnnotationElement = z.infer<typeof annotationElementSchema>
export type AnnotationOperation = z.infer<typeof annotationOperationSchema>
export type AnnotationSubmitRequest = z.infer<typeof annotationSubmitRequestSchema>
export type AnnotationControlRequest = z.infer<typeof annotationControlRequestSchema>
export type AnnotationCreateSourceRequest = z.infer<typeof annotationCreateSourceRequestSchema>
export type AnnotationPayload = z.infer<typeof annotationPayloadSchema>
export type AnnotationEvent = z.infer<typeof annotationEventSchema>
export type AnnotationUndoEntry = z.infer<typeof annotationUndoEntrySchema>
export type AnnotationSnapshot = z.infer<typeof annotationSnapshotSchema>
export type AnnotationEventsPage = z.infer<typeof annotationEventsPageSchema>
export type AnnotationSourceSummary = z.infer<typeof annotationSourceSummarySchema>
export type MeetingCollabNotice = z.infer<typeof meetingCollabNoticeSchema>

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string }

// The reason names only where and how validation failed, never the offending value.
function run<T>(schema: z.ZodType<T>, value: unknown): ParseResult<T> {
  const result = schema.safeParse(value)
  if (result.success) return { ok: true, value: result.data }
  const issue = result.error.issues[0]
  const path = issue?.path.map(String).join(".") || "(root)"
  return { ok: false, reason: `${path}: ${issue?.code ?? "invalid"}` }
}

function utf8Bytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

export function parseAnnotationSubmitRequest(value: unknown): ParseResult<AnnotationSubmitRequest> {
  const parsed = run(annotationSubmitRequestSchema, value)
  if (parsed.ok && utf8Bytes(parsed.value) > L.requestBytes) return { ok: false, reason: "(root): too_large" }
  return parsed
}

export function parseAnnotationCreateSourceRequest(value: unknown): ParseResult<AnnotationCreateSourceRequest> {
  return run(annotationCreateSourceRequestSchema, value)
}

export function parseAnnotationControlRequest(value: unknown): ParseResult<AnnotationControlRequest> {
  return run(annotationControlRequestSchema, value)
}

export function parseAnnotationEvent(value: unknown): ParseResult<AnnotationEvent> {
  return run(annotationEventSchema, value)
}

export function parseAnnotationEventsPage(value: unknown): ParseResult<AnnotationEventsPage> {
  const parsed = run(annotationEventsPageSchema, value)
  if (!parsed.ok) return parsed
  const { events, throughRevision } = parsed.value
  for (let i = 1; i < events.length; i++) {
    if (events[i].revision !== events[i - 1].revision + 1) return { ok: false, reason: `events.${i}.revision: not_contiguous` }
  }
  if (events.length > 0 && events[events.length - 1].revision !== throughRevision) return { ok: false, reason: "throughRevision: mismatch" }
  return parsed
}

/** Scene budget measure shared with the server: stroke points, 2 per shape. */
export function annotationScenePoints(elements: readonly (AnnotationElement | AnnotationElementDraft)[]) {
  let total = 0
  for (const element of elements) total += element.type === "stroke" ? element.points.length / 2 : 2
  return total
}

export function parseAnnotationSnapshot(value: unknown): ParseResult<AnnotationSnapshot> {
  const parsed = run(annotationSnapshotSchema, value)
  if (!parsed.ok) return parsed
  const seen = new Set<string>()
  for (const [index, element] of parsed.value.elements.entries()) {
    if (seen.has(element.id)) return { ok: false, reason: `elements.${index}.id: duplicate` }
    seen.add(element.id)
  }
  if (annotationScenePoints(parsed.value.elements) > L.scenePoints) return { ok: false, reason: "elements: scene_points" }
  return parsed
}

export function parseAnnotationSourceSummary(value: unknown): ParseResult<AnnotationSourceSummary> {
  return run(annotationSourceSummarySchema, value)
}

export function parseMeetingCollabNotice(value: unknown): ParseResult<MeetingCollabNotice> {
  return run(meetingCollabNoticeSchema, value)
}
