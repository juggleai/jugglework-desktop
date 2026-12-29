import { z } from "zod"

import { SESSION_PERMISSION_PROFILE_VERSION } from "./session-permission-modes.js"
export { remoteDirectoryGrant } from "./session-permission-modes.js"

export { SESSION_PERMISSION_PROFILE_VERSION }

export const DESKTOP_REMOTE_SCHEMA_VERSION = 1 as const
export const DESKTOP_REMOTE_PROTOCOL_VERSION = 1 as const
export const DESKTOP_REMOTE_PAYLOAD_VERSION = 1 as const
export const DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION = 2 as const
export const DESKTOP_REMOTE_ATTACHMENT_MAX_FILES = 3
export const DESKTOP_REMOTE_ATTACHMENT_MAX_DECODED_BYTES = 10 * 1024 * 1024
export const DESKTOP_REMOTE_ATTACHMENTS_TOTAL_MAX_DECODED_BYTES = 20 * 1024 * 1024
// Three bounded attachments plus text and envelope metadata fit under 32 MiB.
export const DESKTOP_REMOTE_PROMPT_MAX_ENCODED_BYTES = 28 * 1024 * 1024
export const DESKTOP_REMOTE_ENCRYPTED_PAYLOAD_MAX_BYTES = 48 * 1024 * 1024

export const desktopRemoteAttachmentMimeValues = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "application/json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/markdown",
  "text/csv",
] as const

export const DESKTOP_REMOTE_SUPPORTED_PROTOCOL_VERSIONS = [
  DESKTOP_REMOTE_PROTOCOL_VERSION,
] as const
export const DESKTOP_REMOTE_SUPPORTED_PAYLOAD_VERSIONS = [
  DESKTOP_REMOTE_PAYLOAD_VERSION,
  DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION,
] as const

const desktopRemotePayloadVersionSchema = z.union([
  z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
  z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
])

const dateTimeSchema = z.iso.datetime({ offset: true })
const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "identifier cannot contain control characters")
const displayTextSchema = z.string().trim().min(1).max(500)
const desktopRemoteAttachmentMimeSchema = z.enum(desktopRemoteAttachmentMimeValues)
const attachmentFilenameSchema = z.string().trim().min(1).max(255)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/.test(value), "filename is invalid")

function decodedBase64ByteLength(value: string): number | null {
  if (value.length % 4 !== 0) return null
  let padding = 0
  if (value.endsWith("==")) padding = 2
  else if (value.endsWith("=")) padding = 1
  const contentEnd = value.length - padding
  for (let index = 0; index < contentEnd; index += 1) {
    const code = value.charCodeAt(index)
    const valid = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) || code === 43 || code === 47
    if (!valid) return null
  }
  for (let index = contentEnd; index < value.length; index += 1) {
    if (value.charCodeAt(index) !== 61) return null
  }
  if (padding > 0 && contentEnd === 0) return null
  return (value.length / 4) * 3 - padding
}

export function isSafeDesktopRemoteAttachmentDataUrl(url: unknown, mime: unknown): url is string {
  if (typeof url !== "string" || typeof mime !== "string" || !desktopRemoteAttachmentMimeSchema.safeParse(mime).success) return false
  const prefix = `data:${mime};base64,`
  if (!url.startsWith(prefix)) return false
  const decodedBytes = decodedBase64ByteLength(url.slice(prefix.length))
  return decodedBytes !== null && decodedBytes <= DESKTOP_REMOTE_ATTACHMENT_MAX_DECODED_BYTES
}

const desktopRemotePromptFileShape = {
  type: z.literal("file"),
  mime: desktopRemoteAttachmentMimeSchema,
  filename: attachmentFilenameSchema,
  url: z.string().max(14 * 1024 * 1024),
} as const

export const desktopRemotePromptPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().min(1).max(200_000) }).strict(),
  z.object(desktopRemotePromptFileShape).strict().superRefine((part, context) => {
    if (!isSafeDesktopRemoteAttachmentDataUrl(part.url, part.mime)) {
      context.addIssue({ code: "custom", message: "file must be a bounded matching data URL", path: ["url"] })
    }
  }),
])
export type DesktopRemotePromptPart = z.infer<typeof desktopRemotePromptPartSchema>

const desktopRemotePromptPartsSchema = z.array(desktopRemotePromptPartSchema).min(1).max(1_000).superRefine((parts, context) => {
  if (parts.filter((part) => part.type === "file").length > DESKTOP_REMOTE_ATTACHMENT_MAX_FILES) {
    context.addIssue({ code: "custom", message: "prompt may contain at most 3 files" })
  }
  const text = parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("")
  if (new TextEncoder().encode(text).byteLength > 200_000) {
    context.addIssue({ code: "custom", message: "prompt text must be at most 200000 UTF-8 bytes" })
  }
  const totalAttachmentBytes = parts.reduce((total, part) => {
    if (part.type !== "file") return total
    const prefix = `data:${part.mime};base64,`
    return total + (decodedBase64ByteLength(part.url.slice(prefix.length)) ?? 0)
  }, 0)
  if (totalAttachmentBytes > DESKTOP_REMOTE_ATTACHMENTS_TOTAL_MAX_DECODED_BYTES) {
    context.addIssue({ code: "custom", message: "prompt attachments are too large" })
  }
  if (!text.trim() && !parts.some((part) => part.type === "file")) {
    context.addIssue({ code: "custom", message: "prompt must contain non-blank text or a file" })
  }
  if (new TextEncoder().encode(JSON.stringify(parts)).byteLength > DESKTOP_REMOTE_PROMPT_MAX_ENCODED_BYTES) {
    context.addIssue({ code: "custom", message: "encoded prompt is too large" })
  }
})

function sessionCreateTitleScalarCount(value: string): number | null {
  if (/\p{Cc}/u.test(value)) return null
  let count = 0
  for (const scalar of value) {
    const codePoint = scalar.codePointAt(0)
    if (codePoint === undefined || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return null
    count += 1
  }
  return count
}

const sessionCreateTitleSchema = z
  .string()
  .refine((value) => value === value.trim(), "title must be trimmed")
  .refine((value) => {
    const scalarCount = sessionCreateTitleScalarCount(value)
    return scalarCount !== null && scalarCount >= 1 && scalarCount <= 120
  }, "title must contain 1 to 120 Unicode scalar values without control characters")
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
const p256KeyIdSchema = z.string().regex(/^p256:[A-Za-z0-9_-]{43}$/)
const p256PublicKeySchema = z.string().regex(/^B[A-P][A-Za-z0-9_-]{85}$/)
const ed25519PublicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const ed25519SignatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/)
const signingFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/)
const signedE2EEKeyAdvertisementSchema = z.object({
  keyId: p256KeyIdSchema,
  publicKey: p256PublicKeySchema,
  algorithm: z.literal("P-256/HKDF-SHA-256/AES-256-GCM"),
  createdAt: dateTimeSchema,
  signedStatement: z.string().min(1).max(1_024),
  statementHash: sha256Schema,
  signature: ed25519SignatureSchema,
  signingIdentity: z.object({
    algorithm: z.literal("Ed25519"),
    keyId: z.string().uuid(),
    publicKey: ed25519PublicKeySchema,
    fingerprint: signingFingerprintSchema,
  }).strict(),
}).strict()
const semverSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)

export const desktopRemoteOperationValues = [
  "workspace.list",
  "session.list",
  "session.snapshot",
  "session.create",
  "session.prompt",
  "session.model.set",
  "session.permission-mode.set",
  "session.abort",
  "session.pending.cancel",
  "interaction.permission.reply",
  "interaction.question.reply",
  "session.pin.list",
  "session.pin.set",
  "session.archive",
  "session.delete",
  "session.group.list",
  "session.group.create",
  "session.group.rename",
  "session.group.assign",
  "session.group.delete",
] as const

export const desktopRemoteOperationSchema = z.enum(desktopRemoteOperationValues)
export type DesktopRemoteOperation = z.infer<typeof desktopRemoteOperationSchema>

export const desktopRemoteReadOperationValues = [
  "workspace.list",
  "session.list",
  "session.snapshot",
  "session.pin.list",
  "session.group.list",
] as const satisfies readonly DesktopRemoteOperation[]

export const desktopRemoteMutationOperationValues = [
  "session.create",
  "session.prompt",
  "session.model.set",
  "session.permission-mode.set",
  "session.abort",
  "session.pending.cancel",
  "interaction.permission.reply",
  "interaction.question.reply",
  "session.pin.set",
  "session.archive",
  "session.delete",
  "session.group.create",
  "session.group.rename",
  "session.group.assign",
  "session.group.delete",
] as const satisfies readonly DesktopRemoteOperation[]

export const desktopRemoteDescendantOperationValues = [
  "session.snapshot",
  "session.prompt",
  "interaction.permission.reply",
  "interaction.question.reply",
] as const satisfies readonly DesktopRemoteOperation[]

export const desktopRemoteFeatureCapabilityValues = [
  "controller.event-resume",
  "live-activity-v3",
  "payload.e2ee-v1",
  "background.lifecycle",
  "session.steer",
  "session.enqueue",
  "session.prompt-model",
  "session.prompt-variant",
  "session.model-selection",
  "session.permission-mode",
  "native-mobile",
] as const

export const desktopRemoteFeatureCapabilitySchema = z.enum(
  desktopRemoteFeatureCapabilityValues,
)
export type DesktopRemoteFeatureCapability = z.infer<
  typeof desktopRemoteFeatureCapabilitySchema
>

export const desktopRemoteOperationCapabilitySchema = z
  .object({
    operation: desktopRemoteOperationSchema,
    payloadVersions: z
      .array(desktopRemotePayloadVersionSchema)
      .min(1)
      .max(DESKTOP_REMOTE_SUPPORTED_PAYLOAD_VERSIONS.length)
      .refine((versions) => new Set(versions).size === versions.length, "payload versions must be unique"),
  })
  .strict()
  .superRefine((capability, context) => {
    const supportsDescendants = desktopRemoteDescendantOperationValues.some(
      (operation) => operation === capability.operation,
    )
    if (!supportsDescendants && capability.payloadVersions.includes(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION)) {
      context.addIssue({
        code: "custom",
        message: "operation supports only payload version 1",
        path: ["payloadVersions"],
      })
    }
  })
export type DesktopRemoteOperationCapability = z.infer<
  typeof desktopRemoteOperationCapabilitySchema
>

export const desktopRemoteCapabilityAdvertisementSchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    operations: z
      .array(desktopRemoteOperationCapabilitySchema)
      .max(desktopRemoteOperationValues.length)
      .refine(
        (capabilities) =>
          new Set(capabilities.map((capability) => capability.operation)).size ===
          capabilities.length,
        "operations must be advertised at most once",
      ),
    features: z
      .array(desktopRemoteFeatureCapabilitySchema)
      .max(desktopRemoteFeatureCapabilityValues.length)
      .refine((features) => new Set(features).size === features.length, "features must be unique"),
  })
  .strict()
export type DesktopRemoteCapabilityAdvertisement = z.infer<
  typeof desktopRemoteCapabilityAdvertisementSchema
>

export const desktopRemoteFeatureGatesSchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    enrollment: z.boolean(),
    readOnlyControl: z.boolean(),
    sessionMutation: z.boolean(),
    interactions: z.boolean(),
    backgroundLifecycle: z.boolean(),
    eventCompaction: z.boolean(),
    multiInstanceRouting: z.boolean(),
    payloadEncryption: z.boolean(),
    busySessionSteer: z.boolean(),
    busySessionEnqueue: z.boolean(),
    nativeMobile: z.boolean(),
  })
  .strict()
export type DesktopRemoteFeatureGates = z.infer<
  typeof desktopRemoteFeatureGatesSchema
>

export const desktopRemoteDisabledFeatureGates: DesktopRemoteFeatureGates = {
  schemaVersion: DESKTOP_REMOTE_SCHEMA_VERSION,
  enrollment: false,
  readOnlyControl: false,
  sessionMutation: false,
  interactions: false,
  backgroundLifecycle: false,
  eventCompaction: false,
  multiInstanceRouting: false,
  payloadEncryption: false,
  busySessionSteer: false,
  busySessionEnqueue: false,
  nativeMobile: false,
}

/**
 * Parse an untrusted Cloud or local feature-gate document without ever
 * inheriting an enabled value. Remote control is a sensitive boundary, so a
 * missing, partial, malformed, future-version, or expanded document disables
 * every phase rather than falling back to ordinary Desktop policy defaults.
 */
export function parseDesktopRemoteFeatureGatesOrDisabled(
  input: unknown,
): DesktopRemoteFeatureGates {
  const parsed = desktopRemoteFeatureGatesSchema.safeParse(input)
  return parsed.success
    ? parsed.data
    : { ...desktopRemoteDisabledFeatureGates }
}

export const desktopRemoteRequiredFeatureGatesByOperation = {
  "workspace.list": ["enrollment", "readOnlyControl"],
  "session.list": ["enrollment", "readOnlyControl"],
  "session.snapshot": ["enrollment", "readOnlyControl"],
  "session.create": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.prompt": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.model.set": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.permission-mode.set": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.abort": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.pending.cancel": ["enrollment", "readOnlyControl", "sessionMutation"],
  "interaction.permission.reply": [
    "enrollment",
    "readOnlyControl",
    "sessionMutation",
    "interactions",
  ],
  "interaction.question.reply": [
    "enrollment",
    "readOnlyControl",
    "sessionMutation",
    "interactions",
  ],
  "session.pin.list": ["enrollment", "readOnlyControl"],
  "session.pin.set": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.archive": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.delete": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.group.list": ["enrollment", "readOnlyControl"],
  "session.group.create": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.group.rename": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.group.assign": ["enrollment", "readOnlyControl", "sessionMutation"],
  "session.group.delete": ["enrollment", "readOnlyControl", "sessionMutation"],
} as const satisfies Record<
  DesktopRemoteOperation,
  readonly (keyof Omit<DesktopRemoteFeatureGates, "schemaVersion">)[]
>

export function isDesktopRemoteOperationEnabled(
  operation: DesktopRemoteOperation,
  input: unknown,
): boolean {
  const gates = parseDesktopRemoteFeatureGatesOrDisabled(input)
  return desktopRemoteRequiredFeatureGatesByOperation[operation].every(
    (gate) => gates[gate] === true,
  )
}

/**
 * Build the only capability advertisement a Desktop may publish from feature
 * gates. Callers cannot smuggle arbitrary operation names or let a later-phase
 * gate bypass enrollment and the preceding operation phase.
 */
export function createDesktopRemoteCapabilityAdvertisement(
  input: unknown,
): DesktopRemoteCapabilityAdvertisement {
  const gates = parseDesktopRemoteFeatureGatesOrDisabled(input)
  const operations = desktopRemoteOperationValues
    .filter((operation) => isDesktopRemoteOperationEnabled(operation, gates))
    .map((operation) => ({
      operation,
      payloadVersions: desktopRemoteDescendantOperationValues.some(
        (descendantOperation) => descendantOperation === operation,
      )
        ? [...DESKTOP_REMOTE_SUPPORTED_PAYLOAD_VERSIONS]
        : [DESKTOP_REMOTE_PAYLOAD_VERSION],
    }))

  const features: DesktopRemoteFeatureCapability[] = []
  const readEnabled = gates.enrollment && gates.readOnlyControl
  const mutationEnabled = readEnabled && gates.sessionMutation
  if (readEnabled) features.push("controller.event-resume")
  if (readEnabled && gates.payloadEncryption) features.push("payload.e2ee-v1")
  if (readEnabled && gates.backgroundLifecycle) features.push("background.lifecycle")
  if (mutationEnabled && gates.busySessionSteer) features.push("session.steer")
  if (mutationEnabled && gates.busySessionEnqueue) features.push("session.enqueue")
  if (mutationEnabled) features.push("session.prompt-model", "session.prompt-variant")
  if (mutationEnabled) features.push("session.model-selection")
  if (mutationEnabled) features.push("session.permission-mode")
  if (readEnabled && gates.nativeMobile) features.push("native-mobile")

  return desktopRemoteCapabilityAdvertisementSchema.parse({
    schemaVersion: DESKTOP_REMOTE_SCHEMA_VERSION,
    operations,
    features,
  })
}

export const desktopRemoteErrorCodeValues = [
  "invalid_request",
  "unauthorized",
  "forbidden",
  "feature_disabled",
  "policy_unavailable",
  "secure_storage_unavailable",
  "device_not_found",
  "device_revoked",
  "device_offline",
  "device_stale",
  "protocol_version_unsupported",
  "payload_version_unsupported",
  "operation_unsupported",
  "capability_not_advertised",
  "control_session_not_found",
  "control_session_expired",
  "workspace_not_found",
  "session_not_found",
  "session_busy",
  "run_mismatch",
  "revision_conflict",
  "interaction_not_found",
  "interaction_expired",
  "already_resolved",
  "persistent_permission_unsupported",
  "idempotency_conflict",
  "command_expired",
  "command_cancelled",
  "delivery_failed",
  "snapshot_required",
  "rate_limited",
  "internal_error",
] as const

export const desktopRemoteErrorCodeSchema = z.enum(desktopRemoteErrorCodeValues)
export type DesktopRemoteErrorCode = z.infer<
  typeof desktopRemoteErrorCodeSchema
>

export const desktopRemoteErrorSchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    code: desktopRemoteErrorCodeSchema,
    message: z.string().trim().min(1).max(500),
    retryable: z.boolean(),
    correlationId: identifierSchema.nullable(),
    currentRunId: identifierSchema.nullable().optional(),
  })
  .strict()
export type DesktopRemoteError = z.infer<typeof desktopRemoteErrorSchema>

export const desktopRemoteActorSchema = z
  .object({
    userId: identifierSchema,
    displayName: displayTextSchema,
  })
  .strict()
export type DesktopRemoteActor = z.infer<typeof desktopRemoteActorSchema>

export const desktopRemoteRunStatusSchema = z.enum([
  "started",
  "running",
  "waiting",
  "retrying",
  "aborting",
  "completed",
  "failed",
  "aborted",
])
export type DesktopRemoteRunStatus = z.infer<
  typeof desktopRemoteRunStatusSchema
>

export const desktopRemoteActiveRunSchema = z
  .object({
    workspaceId: identifierSchema,
    sessionId: identifierSchema,
    runId: identifierSchema,
    status: desktopRemoteRunStatusSchema,
  })
  .strict()
export type DesktopRemoteActiveRun = z.infer<
  typeof desktopRemoteActiveRunSchema
>

export const desktopRemoteDeviceSchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    id: z.string().uuid(),
    ownerUserId: identifierSchema,
    organizationId: identifierSchema,
    displayName: displayTextSchema,
    platform: z.enum(["darwin", "windows", "linux"]),
    appVersion: semverSchema,
    protocolVersion: z.literal(DESKTOP_REMOTE_PROTOCOL_VERSION),
    enrollmentStatus: z.enum(["enrolled", "revoked"]),
    presence: z.enum(["online", "stale", "offline"]),
    localControlEnabled: z.boolean(),
    capabilities: desktopRemoteCapabilityAdvertisementSchema,
    activeRuns: z.array(desktopRemoteActiveRunSchema).max(100),
    connectionGeneration: z.number().int().nonnegative(),
    payloadEncryption: signedE2EEKeyAdvertisementSchema.extend({ mode: z.literal("e2ee-v1") }).strict().optional(),
    enrolledAt: dateTimeSchema,
    lastSeenAt: dateTimeSchema.nullable(),
    revokedAt: dateTimeSchema.nullable(),
  })
  .strict()
  .superRefine((device, context) => {
    if (device.enrollmentStatus === "revoked" && device.revokedAt === null) {
      context.addIssue({
        code: "custom",
        message: "revoked devices require revokedAt",
        path: ["revokedAt"],
      })
    }
    if (device.enrollmentStatus === "enrolled" && device.revokedAt !== null) {
      context.addIssue({
        code: "custom",
        message: "enrolled devices cannot have revokedAt",
        path: ["revokedAt"],
      })
    }
    if (device.presence === "offline" && device.activeRuns.length > 0) {
      context.addIssue({
        code: "custom",
        message: "offline devices cannot advertise active runs",
        path: ["activeRuns"],
      })
    }
  })
export type DesktopRemoteDevice = z.infer<typeof desktopRemoteDeviceSchema>

export const desktopRemoteControlSessionSchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    id: z.string().uuid(),
    actor: desktopRemoteActorSchema,
    deviceId: z.string().uuid(),
    workspaceId: identifierSchema,
    sessionId: identifierSchema.nullable(),
    mode: z.enum(["view", "control"]),
    status: z.enum(["active", "closed", "expired", "revoked"]),
    createdAt: dateTimeSchema,
    lastActiveAt: dateTimeSchema,
    expiresAt: dateTimeSchema,
    closedAt: dateTimeSchema.nullable(),
    payloadEncryption: z.object({
      mode: z.literal("e2ee-v1"),
      desktopKeyId: p256KeyIdSchema,
      desktopPublicKey: p256PublicKeySchema,
      desktopStatementHash: sha256Schema,
      desktopSignedStatement: z.string().min(1).max(1_024),
      desktopSignature: ed25519SignatureSchema,
      desktopSigningIdentity: z.object({
        algorithm: z.literal("Ed25519"), keyId: z.string().uuid(), publicKey: ed25519PublicKeySchema,
        fingerprint: signingFingerprintSchema,
      }).strict(),
      controllerKeyId: p256KeyIdSchema,
    }).strict().optional(),
  })
  .strict()
  .superRefine((session, context) => {
    if (session.status === "active" && session.closedAt !== null) {
      context.addIssue({
        code: "custom",
        message: "active control sessions cannot have closedAt",
        path: ["closedAt"],
      })
    }
    if (session.status !== "active" && session.closedAt === null) {
      context.addIssue({
        code: "custom",
        message: "terminal control sessions require closedAt",
        path: ["closedAt"],
      })
    }
  })
export type DesktopRemoteControlSession = z.infer<
  typeof desktopRemoteControlSessionSchema
>

export const desktopRemoteSessionStatusSchema = z.enum([
  "idle",
  "running",
  "waiting",
  "retrying",
  "aborting",
  "completed",
  "failed",
])
export type DesktopRemoteSessionStatus = z.infer<
  typeof desktopRemoteSessionStatusSchema
>

export const desktopRemoteWorkspaceSummarySchema = z
  .object({
    id: identifierSchema,
    name: displayTextSchema,
  })
  .strict()
export type DesktopRemoteWorkspaceSummary = z.infer<
  typeof desktopRemoteWorkspaceSummarySchema
>

export const desktopRemoteSessionSummarySchema = z
  .object({
    id: identifierSchema,
    workspaceId: identifierSchema,
    title: z.string().trim().min(1).max(1_000),
    status: desktopRemoteSessionStatusSchema,
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    activeRunId: identifierSchema.nullable(),
  })
  .strict()
export type DesktopRemoteSessionSummary = z.infer<
  typeof desktopRemoteSessionSummarySchema
>

export const desktopRemoteMessagePartSchema = z.discriminatedUnion("type", [
  z
    .object({
      id: identifierSchema,
      ...desktopRemotePromptFileShape,
    })
    .strict()
    .superRefine((part, context) => {
      if (!isSafeDesktopRemoteAttachmentDataUrl(part.url, part.mime)) {
        context.addIssue({ code: "custom", message: "file must be a bounded matching data URL", path: ["url"] })
      }
    }),
  z
    .object({
      type: z.literal("text"),
      id: identifierSchema,
      text: z.string().max(2_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("reasoning"),
      id: identifierSchema,
      text: z.string().max(2_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool"),
      id: identifierSchema,
      name: identifierSchema,
      title: z.string().trim().max(500).nullable(),
      status: z.enum(["pending", "running", "completed", "failed"]),
      input: z.json().nullable(),
      output: z.json().nullable(),
    })
    .strict(),
])
export type DesktopRemoteMessagePart = z.infer<
  typeof desktopRemoteMessagePartSchema
>

export const desktopRemoteMessageSchema = z
  .object({
    id: identifierSchema,
    role: z.enum(["user", "assistant", "system", "tool"]),
    createdAt: dateTimeSchema,
    completedAt: dateTimeSchema.nullable(),
    parts: z.array(desktopRemoteMessagePartSchema).max(10_000),
    failureMessage: z.string().min(1).max(256).optional(),
  })
  .strict()
export type DesktopRemoteMessage = z.infer<typeof desktopRemoteMessageSchema>

export const desktopRemoteTodoSchema = z
  .object({
    id: identifierSchema,
    content: z.string().trim().min(1).max(10_000),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    priority: z.enum(["low", "medium", "high"]),
  })
  .strict()
export type DesktopRemoteTodo = z.infer<typeof desktopRemoteTodoSchema>

const interactionBaseShape = {
  id: identifierSchema,
  sessionId: identifierSchema,
  runId: identifierSchema.nullable(),
  status: z.enum(["pending", "resolved", "expired"]),
  title: z.string().trim().min(1).max(500),
  createdAt: dateTimeSchema,
  expiresAt: dateTimeSchema.nullable(),
} as const

const remotePermissionResponse = z.enum(["allow_once", "allow_always", "reject"])

export const desktopRemotePermissionInteractionV1Schema = z
  .object({
    ...interactionBaseShape,
    type: z.literal("permission"),
    description: z.string().trim().max(2_000),
    permittedResponses: z
      .array(remotePermissionResponse)
      .min(1)
      .max(3)
      .refine((responses) => new Set(responses).size === responses.length, "responses must be unique"),
    resolution: remotePermissionResponse.nullable(),
  })
  .strict()

export const desktopRemoteQuestionInteractionV1Schema = z
  .object({
    ...interactionBaseShape,
    type: z.literal("question"),
    questions: z
      .array(
        z
          .object({
            id: identifierSchema,
            prompt: z.string().trim().min(1).max(5_000),
            multiple: z.boolean(),
            options: z.array(z.string().trim().min(1).max(1_000)).max(100),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    resolution: z
      .array(
        z
          .object({
            questionId: identifierSchema,
            values: z.array(z.string().max(10_000)).min(1).max(100),
          })
          .strict(),
      )
      .max(100)
      .nullable(),
  })
  .strict()

export const desktopRemoteInteractionV1Schema = z.discriminatedUnion("type", [
  desktopRemotePermissionInteractionV1Schema,
  desktopRemoteQuestionInteractionV1Schema,
])

const descendantInteractionOwnershipShape = {
  rootSessionId: identifierSchema,
  targetSessionId: identifierSchema,
  parentSessionId: identifierSchema.nullable(),
} as const

export const desktopRemotePermissionInteractionV2Schema = desktopRemotePermissionInteractionV1Schema
  .extend(descendantInteractionOwnershipShape)
  .strict()
export const desktopRemoteQuestionInteractionV2Schema = desktopRemoteQuestionInteractionV1Schema
  .extend(descendantInteractionOwnershipShape)
  .strict()
export const desktopRemoteInteractionV2Schema = z.discriminatedUnion("type", [
  desktopRemotePermissionInteractionV2Schema,
  desktopRemoteQuestionInteractionV2Schema,
]).superRefine((interaction, context) => {
  if (interaction.sessionId !== interaction.targetSessionId) {
    context.addIssue({
      code: "custom",
      message: "sessionId must match targetSessionId",
      path: ["sessionId"],
    })
  }
})
export const desktopRemotePermissionInteractionSchema = z.union([
  desktopRemotePermissionInteractionV1Schema,
  desktopRemotePermissionInteractionV2Schema,
])
export const desktopRemoteQuestionInteractionSchema = z.union([
  desktopRemoteQuestionInteractionV1Schema,
  desktopRemoteQuestionInteractionV2Schema,
])
export const desktopRemoteInteractionSchema = z.union([
  desktopRemoteInteractionV1Schema,
  desktopRemoteInteractionV2Schema,
])
export type DesktopRemoteInteraction = z.infer<
  typeof desktopRemoteInteractionSchema
>

/**
 * Remote projection of the server-owned per-root-session permission mode.
 * `revision` is the shared authority revision used for compare-and-set.
 */
export const desktopRemoteSessionPermissionModeSchema = z.object({
  revision: z.number().int().nonnegative(),
  requestedMode: z.enum(["request-approval", "full-access"]),
  effectiveMode: z.enum(["request-approval", "full-access", "full-access-paused", "full-access-suspended"]),
  profileVersion: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type DesktopRemoteSessionPermissionMode = z.infer<typeof desktopRemoteSessionPermissionModeSchema>

export const DESKTOP_REMOTE_MAX_MODEL_VARIANT_ENTRIES = 200
export const DESKTOP_REMOTE_MAX_VARIANTS_PER_MODEL = 32
export const desktopRemoteModelVariantIdentifierSchema = z.string().min(1).max(256)
  .refine((value) => new TextEncoder().encode(value).length <= 256 && value === value.trim() && !/\p{Cc}/u.test(value), "expected a trim-stable identifier of at most 256 UTF-8 bytes without control characters")

export const desktopRemoteModelVariantsSchema = z.array(z.object({
  providerID: desktopRemoteModelVariantIdentifierSchema,
  modelID: desktopRemoteModelVariantIdentifierSchema,
  variants: z.array(desktopRemoteModelVariantIdentifierSchema).min(1).max(DESKTOP_REMOTE_MAX_VARIANTS_PER_MODEL)
    .refine((variants) => new Set(variants).size === variants.length, "variants must be unique"),
}).strict()).max(DESKTOP_REMOTE_MAX_MODEL_VARIANT_ENTRIES)
  .refine((entries) => new Set(entries.map(({ providerID, modelID }) => JSON.stringify([providerID, modelID]))).size === entries.length,
    "models must be unique")

const sessionSnapshotBaseShape = {
  schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
  workspace: desktopRemoteWorkspaceSummarySchema,
  session: desktopRemoteSessionSummarySchema,
  messages: z.array(desktopRemoteMessageSchema).max(100_000),
  todos: z.array(desktopRemoteTodoSchema).max(10_000),
  pendingOperations: z.array(z.object({
    id: identifierSchema,
    mode: z.enum(["steer", "enqueue"]),
    position: z.number().int().positive(),
    status: z.literal("pending"),
  }).strict()).max(1_000),
  modelPreference: z.object({
    revision: z.number().int().nonnegative(),
    mode: z.enum(["auto", "explicit"]),
    model: z.object({ providerID: identifierSchema, modelID: identifierSchema }).strict().nullable(),
    updatedAt: z.number().int().nonnegative(),
  }).strict(),
  modelVariants: desktopRemoteModelVariantsSchema.optional(),
  // Optional: older local servers do not expose session permission modes.
  permissionMode: desktopRemoteSessionPermissionModeSchema.optional(),
  capturedAt: dateTimeSchema,
} as const

function refineSnapshotWorkspace(
  snapshot: { workspace: { id: string }, session: { workspaceId: string } },
  context: z.core.$RefinementCtx,
) {
  if (snapshot.session.workspaceId !== snapshot.workspace.id) {
    context.addIssue({
      code: "custom",
      message: "session must belong to the snapshot workspace",
      path: ["session", "workspaceId"],
    })
  }
}

export const desktopRemoteSessionSnapshotV1Schema = z
  .object({
    ...sessionSnapshotBaseShape,
    interactions: z.array(desktopRemoteInteractionV1Schema).max(1_000),
  })
  .strict()
  .superRefine(refineSnapshotWorkspace)
export const desktopRemoteSessionSnapshotV2Schema = z
  .object({
    ...sessionSnapshotBaseShape,
    interactions: z.array(desktopRemoteInteractionV2Schema).max(1_000),
  })
  .strict()
  .superRefine(refineSnapshotWorkspace)
export const desktopRemoteSessionSnapshotSchema = z.union([
  desktopRemoteSessionSnapshotV1Schema,
  desktopRemoteSessionSnapshotV2Schema,
])
export type DesktopRemoteSessionSnapshot = z.infer<
  typeof desktopRemoteSessionSnapshotSchema
>

const workspaceListRequestSchema = z
  .object({
    operation: z.literal("workspace.list"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({}).strict(),
  })
  .strict()
const sessionListRequestSchema = z
  .object({
    operation: z.literal("session.list"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema }).strict(),
  })
  .strict()
const sessionSnapshotRequestSchema = z
  .object({
    operation: z.literal("session.snapshot"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({ workspaceId: identifierSchema, sessionId: identifierSchema })
      .strict(),
  })
  .strict()
const sessionSnapshotV2RequestSchema = z
  .object({
    operation: z.literal("session.snapshot"),
    payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema, rootSessionId: identifierSchema }).strict(),
  })
  .strict()
function validPromptVariant(args: { variant?: string; model?: unknown; whenBusy: string }) {
  return args.variant === undefined || (args.model !== undefined && args.whenBusy === "reject")
}
const promptVariantRequirement = { message: "variant requires an explicit model and whenBusy reject", path: ["variant"] }

const sessionPromptRequestSchema = z
  .object({
    operation: z.literal("session.prompt"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        model: z.object({ providerID: identifierSchema, modelID: identifierSchema }).strict().optional(),
        variant: desktopRemoteModelVariantIdentifierSchema.optional(),
        prompt: z.string().min(1)
          .refine((value) => value.trim().length > 0, "prompt must not be blank")
          .refine(
            (value) => new TextEncoder().encode(value).byteLength <= 200_000,
            "prompt must be at most 200000 UTF-8 bytes",
          ),
        whenBusy: z.enum(["reject", "steer", "enqueue"]).default("reject"),
      })
      .strict().refine(validPromptVariant, promptVariantRequirement),
  })
  .strict()
const sessionPromptV2RequestSchema = z
  .object({
    operation: z.literal("session.prompt"),
    payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
    arguments: z.object({
      workspaceId: identifierSchema,
      sessionId: identifierSchema,
      model: z.object({ providerID: identifierSchema, modelID: identifierSchema }).strict().optional(),
      variant: desktopRemoteModelVariantIdentifierSchema.optional(),
      parts: desktopRemotePromptPartsSchema,
      whenBusy: z.enum(["reject", "steer", "enqueue"]).default("reject"),
    }).strict().refine(validPromptVariant, promptVariantRequirement),
  })
  .strict()
const sessionCreateRequestSchema = z
  .object({
    operation: z.literal("session.create"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        title: sessionCreateTitleSchema,
      })
      .strict(),
  })
  .strict()
const sessionModelSetRequestSchema = z.object({
  operation: z.literal("session.model.set"),
  payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
  arguments: z.object({
    workspaceId: identifierSchema,
    sessionId: identifierSchema,
    expectedRevision: z.number().int().nonnegative(),
    preference: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("auto"), model: z.null() }).strict(),
      z.object({ mode: z.literal("explicit"), model: z.object({ providerID: identifierSchema, modelID: identifierSchema }).strict() }).strict(),
    ]),
  }).strict(),
}).strict()
const sessionPermissionModeSetRequestSchema = z.object({
  operation: z.literal("session.permission-mode.set"),
  payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
  arguments: z.object({
    workspaceId: identifierSchema,
    sessionId: identifierSchema,
    expectedRevision: z.number().int().nonnegative(),
    requestedMode: z.enum(["request-approval", "full-access"]),
    // The controller user explicitly acknowledged this Full access profile.
    // Required for full-access, forbidden for request-approval.
    acknowledgedProfileVersion: z.number().int().positive().nullable(),
  }).strict().superRefine((value, context) => {
    if ((value.requestedMode === "full-access") !== (value.acknowledgedProfileVersion !== null)) {
      context.addIssue({ code: "custom", message: "full access requires exactly one profile acknowledgement", path: ["acknowledgedProfileVersion"] })
    }
  }),
}).strict()
const sessionAbortRequestSchema = z
  .object({
    operation: z.literal("session.abort"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        expectedRunId: identifierSchema,
      })
      .strict(),
  })
  .strict()
const sessionPendingCancelRequestSchema = z
  .object({
    operation: z.literal("session.pending.cancel"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        pendingOperationId: identifierSchema,
      })
      .strict(),
  })
  .strict()
// Session management. session.pin.list is workspace-scoped like session.list;
// the per-session operations are bound to one session like session.abort.
const sessionPinListRequestSchema = z
  .object({
    operation: z.literal("session.pin.list"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema }).strict(),
  })
  .strict()
const sessionPinSetRequestSchema = z
  .object({
    operation: z.literal("session.pin.set"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({ workspaceId: identifierSchema, sessionId: identifierSchema, pinned: z.boolean() })
      .strict(),
  })
  .strict()
const sessionArchiveRequestSchema = z
  .object({
    operation: z.literal("session.archive"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({ workspaceId: identifierSchema, sessionId: identifierSchema, archived: z.boolean() })
      .strict(),
  })
  .strict()
const sessionDeleteRequestSchema = z
  .object({
    operation: z.literal("session.delete"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema, sessionId: identifierSchema }).strict(),
  })
  .strict()
const sessionGroupListRequestSchema = z
  .object({
    operation: z.literal("session.group.list"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema }).strict(),
  })
  .strict()
const sessionGroupCreateRequestSchema = z
  .object({
    operation: z.literal("session.group.create"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema, label: z.string().min(1).max(120) }).strict(),
  })
  .strict()
const sessionGroupRenameRequestSchema = z
  .object({
    operation: z.literal("session.group.rename"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({ workspaceId: identifierSchema, groupId: identifierSchema, label: z.string().min(1).max(120) })
      .strict(),
  })
  .strict()
const sessionGroupAssignRequestSchema = z
  .object({
    operation: z.literal("session.group.assign"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        groupId: identifierSchema.nullable(),
      })
      .strict(),
  })
  .strict()
const sessionGroupDeleteRequestSchema = z
  .object({
    operation: z.literal("session.group.delete"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z.object({ workspaceId: identifierSchema, groupId: identifierSchema }).strict(),
  })
  .strict()
const permissionReplyRequestSchema = z
  .object({
    operation: z.literal("interaction.permission.reply"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        interactionId: identifierSchema,
        response: remotePermissionResponse,
      })
      .strict(),
  })
  .strict()
const permissionReplyV2RequestSchema = z
  .object({
    operation: z.literal("interaction.permission.reply"),
    payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
    arguments: z.object({
      workspaceId: identifierSchema,
      rootSessionId: identifierSchema,
      targetSessionId: identifierSchema,
      parentSessionId: identifierSchema.nullable(),
      interactionId: identifierSchema,
      response: remotePermissionResponse,
    }).strict(),
  })
  .strict()
const questionReplyRequestSchema = z
  .object({
    operation: z.literal("interaction.question.reply"),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    arguments: z
      .object({
        workspaceId: identifierSchema,
        sessionId: identifierSchema,
        interactionId: identifierSchema,
        answers: z
          .array(
            z
              .object({
                questionId: identifierSchema,
                values: z.array(z.string().max(10_000)).min(1).max(100),
              })
              .strict(),
          )
          .min(1)
          .max(100)
          .refine(
            (answers) => new Set(answers.map((answer) => answer.questionId)).size === answers.length,
            "questions must be answered at most once",
          ),
      })
      .strict(),
  })
  .strict()
const questionReplyV2RequestSchema = z
  .object({
    operation: z.literal("interaction.question.reply"),
    payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
    arguments: z.object({
      workspaceId: identifierSchema,
      rootSessionId: identifierSchema,
      targetSessionId: identifierSchema,
      parentSessionId: identifierSchema.nullable(),
      interactionId: identifierSchema,
      answers: z.array(z.object({
        questionId: identifierSchema,
        values: z.array(z.string().max(10_000)).min(1).max(100),
      }).strict()).min(1).max(100).refine(
        (answers) => new Set(answers.map((answer) => answer.questionId)).size === answers.length,
        "questions must be answered at most once",
      ),
    }).strict(),
  })
  .strict()

export const desktopRemoteOperationRequestSchema = z.union([
  z.discriminatedUnion("operation", [
    workspaceListRequestSchema,
    sessionListRequestSchema,
    sessionSnapshotRequestSchema,
    sessionCreateRequestSchema,
    sessionPromptRequestSchema,
    sessionModelSetRequestSchema,
    sessionPermissionModeSetRequestSchema,
    sessionAbortRequestSchema,
    sessionPendingCancelRequestSchema,
    permissionReplyRequestSchema,
    questionReplyRequestSchema,
    sessionPinListRequestSchema,
    sessionPinSetRequestSchema,
    sessionArchiveRequestSchema,
    sessionDeleteRequestSchema,
    sessionGroupListRequestSchema,
    sessionGroupCreateRequestSchema,
    sessionGroupRenameRequestSchema,
    sessionGroupAssignRequestSchema,
    sessionGroupDeleteRequestSchema,
  ]),
  z.union([
    sessionSnapshotV2RequestSchema,
    sessionPromptV2RequestSchema,
    permissionReplyV2RequestSchema,
    questionReplyV2RequestSchema,
  ]),
])
export type DesktopRemoteOperationRequest = z.infer<
  typeof desktopRemoteOperationRequestSchema
>

const interactionResolutionResultSchema = z
  .object({
    interactionId: identifierSchema,
    status: z.enum(["resolved", "already_resolved", "expired", "not_found"]),
  })
  .strict()

/** A session pin. `pinnedAt` is epoch milliseconds; lists are newest first. */
export const desktopRemoteSessionPinSchema = z
  .object({ sessionId: identifierSchema, pinnedAt: z.number().int().nonnegative() })
  .strict()
export type DesktopRemoteSessionPin = z.infer<typeof desktopRemoteSessionPinSchema>
const sessionPinsResultSchema = z
  .object({ pins: z.array(desktopRemoteSessionPinSchema).max(1_000) })
  .strict()

/** A session group definition inside one workspace. */
export const desktopRemoteSessionGroupSchema = z
  .object({ id: identifierSchema, label: z.string().min(1).max(120) })
  .strict()
export type DesktopRemoteSessionGroup = z.infer<typeof desktopRemoteSessionGroupSchema>
export const desktopRemoteSessionGroupStateSchema = z
  .object({
    groups: z.array(desktopRemoteSessionGroupSchema).max(1_000),
    assignments: z.record(identifierSchema, identifierSchema),
  })
  .strict()
export type DesktopRemoteSessionGroupState = z.infer<typeof desktopRemoteSessionGroupStateSchema>
const sessionGroupsResultSchema = z
  .object({ state: desktopRemoteSessionGroupStateSchema })
  .strict()

export const desktopRemoteOperationResultSchema = z.union([
    z.object({
      operation: z.literal("session.pin.list"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionPinsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.pin.set"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionPinsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.archive"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: z.object({ sessionId: identifierSchema, archived: z.boolean() }).strict(),
    }).strict(),
    z.object({
      operation: z.literal("session.group.list"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionGroupsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.group.create"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionGroupsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.group.rename"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionGroupsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.group.assign"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionGroupsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.group.delete"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: sessionGroupsResultSchema,
    }).strict(),
    z.object({
      operation: z.literal("session.delete"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: z.object({ sessionId: identifierSchema, deleted: z.literal(true) }).strict(),
    }).strict(),
    z
      .object({
        operation: z.literal("session.create"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: z.object({ sessionId: identifierSchema }).strict(),
      })
      .strict(),
    z.object({
      operation: z.literal("session.model.set"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: z.object({
        revision: z.number().int().positive(), mode: z.enum(["auto", "explicit"]),
        model: z.object({ providerID: identifierSchema, modelID: identifierSchema }).strict().nullable(),
        updatedAt: z.number().int().nonnegative(),
      }).strict(),
    }).strict(),
    z.object({
      operation: z.literal("session.permission-mode.set"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: desktopRemoteSessionPermissionModeSchema.refine((value) => value.revision > 0, "a successful update advances the revision"),
    }).strict(),
    z
      .object({
        operation: z.literal("workspace.list"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: z.object({ workspaces: z.array(desktopRemoteWorkspaceSummarySchema).max(10_000) }).strict(),
      })
      .strict(),
    z
      .object({
        operation: z.literal("session.list"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: z.object({ sessions: z.array(desktopRemoteSessionSummarySchema).max(100_000) }).strict(),
      })
      .strict(),
    z.object({
      operation: z.literal("session.snapshot"),
      payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
      result: desktopRemoteSessionSnapshotV1Schema,
    }).strict(),
    z.object({
      operation: z.literal("session.snapshot"),
      payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
      result: desktopRemoteSessionSnapshotV2Schema,
    }).strict(),
    z
      .object({
        operation: z.literal("session.prompt"),
        payloadVersion: desktopRemotePayloadVersionSchema,
        result: z.discriminatedUnion("disposition", [
          z.object({ disposition: z.literal("started"), runId: identifierSchema, generation: z.number().int().positive() }).strict(),
          z.object({ disposition: z.literal("steered"), pendingOperationId: identifierSchema, admittedId: identifierSchema }).strict(),
          z.object({ disposition: z.literal("enqueued"), pendingOperationId: identifierSchema, position: z.number().int().positive() }).strict(),
        ]),
      })
      .strict(),
    z
      .object({
        operation: z.literal("session.pending.cancel"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: z.object({
          pendingOperationId: identifierSchema,
          status: z.enum(["cancelled", "already_cancelled", "not_cancellable"]),
        }).strict(),
      })
      .strict(),
    z
      .object({
        operation: z.literal("session.abort"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: z.object({ runId: identifierSchema, abortRequested: z.literal(true) }).strict(),
      })
      .strict(),
    z
      .object({
        operation: z.literal("interaction.permission.reply"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: interactionResolutionResultSchema,
      })
      .strict(),
    z.object({
      operation: z.literal("interaction.permission.reply"),
      payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
      result: interactionResolutionResultSchema,
    }).strict(),
    z
      .object({
        operation: z.literal("interaction.question.reply"),
        payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
        result: interactionResolutionResultSchema,
      })
      .strict(),
    z.object({
      operation: z.literal("interaction.question.reply"),
      payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
      result: interactionResolutionResultSchema,
    }).strict(),
])
export type DesktopRemoteOperationResult = z.infer<
  typeof desktopRemoteOperationResultSchema
>

export function isDesktopRemoteOperationAdvertised(
  request: DesktopRemoteOperationRequest,
  capabilities: DesktopRemoteCapabilityAdvertisement,
): boolean {
  return capabilities.operations.some(
    (capability) =>
      capability.operation === request.operation &&
      capability.payloadVersions.includes(request.payloadVersion),
  )
}

export function createDesktopRemoteOperationRequestSchema(
  capabilities: DesktopRemoteCapabilityAdvertisement,
) {
  const parsedCapabilities = desktopRemoteCapabilityAdvertisementSchema.parse(capabilities)
  return desktopRemoteOperationRequestSchema.superRefine((request, context) => {
    if (request.operation === "session.prompt" && request.arguments.model !== undefined &&
      !parsedCapabilities.features.includes("session.prompt-model")) {
      context.addIssue({ code: "custom", message: "model selection must be advertised by the target device", path: ["arguments", "model"], params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode } })
    }
    if (request.operation === "session.prompt" && request.arguments.variant !== undefined &&
      !parsedCapabilities.features.includes("session.prompt-variant")) {
      context.addIssue({ code: "custom", message: "variant selection must be advertised by the target device", path: ["arguments", "variant"], params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode } })
    }
    if (request.operation === "session.model.set" && !parsedCapabilities.features.includes("session.model-selection")) {
      context.addIssue({ code: "custom", message: "session model selection must be advertised by the target device", path: ["operation"], params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode } })
    }
    if (request.operation === "session.permission-mode.set" && !parsedCapabilities.features.includes("session.permission-mode")) {
      context.addIssue({ code: "custom", message: "session permission mode must be advertised by the target device", path: ["operation"], params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode } })
    }
    if (!isDesktopRemoteOperationAdvertised(request, parsedCapabilities)) {
      context.addIssue({
        code: "custom",
        message: "operation and payload version must be advertised by the target device",
        path: ["operation"],
        params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode },
      })
    }
  })
}

export function parseDesktopRemoteOperationRequest(
  input: unknown,
  capabilities: DesktopRemoteCapabilityAdvertisement,
): DesktopRemoteOperationRequest {
  return createDesktopRemoteOperationRequestSchema(capabilities).parse(input)
}

export const desktopRemoteCommandStatusSchema = z.enum([
  "pending",
  "leased",
  "delivered",
  "accepted",
  "running",
  "succeeded",
  "failed",
  "rejected",
  "expired",
  "cancelled",
])
export type DesktopRemoteCommandStatus = z.infer<
  typeof desktopRemoteCommandStatusSchema
>

function isDesktopRemoteMutationOperation(
  operation: DesktopRemoteOperation,
): operation is (typeof desktopRemoteMutationOperationValues)[number] {
  return desktopRemoteMutationOperationValues.some(
    (mutationOperation) => mutationOperation === operation,
  )
}

export const desktopRemoteCommandDeliverySchema = z
  .object({
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    commandId: z.string().uuid(),
    controlSessionId: z.string().uuid(),
    deviceId: z.string().uuid(),
    actor: desktopRemoteActorSchema,
    request: desktopRemoteOperationRequestSchema,
    idempotencyKey: identifierSchema.nullable(),
    payloadHash: sha256Schema,
    createdAt: dateTimeSchema,
    expiresAt: dateTimeSchema,
  })
  .strict()
  .superRefine((command, context) => {
    if (isDesktopRemoteMutationOperation(command.request.operation) && command.idempotencyKey === null) {
      context.addIssue({
        code: "custom",
        message: "mutating operations require an idempotency key",
        path: ["idempotencyKey"],
      })
    }
  })
export type DesktopRemoteCommandDelivery = z.infer<
  typeof desktopRemoteCommandDeliverySchema
>

const terminalCommandStatuses = new Set<DesktopRemoteCommandStatus>([
  "succeeded",
  "failed",
  "rejected",
  "expired",
  "cancelled",
])

export const desktopRemoteCommandLifecycleSchema = z
  .object({
    ...desktopRemoteCommandDeliverySchema.shape,
    status: desktopRemoteCommandStatusSchema,
    deliveryAttempt: z.number().int().nonnegative(),
    leaseId: identifierSchema.nullable(),
    leaseExpiresAt: dateTimeSchema.nullable(),
    acceptedAt: dateTimeSchema.nullable(),
    runningAt: dateTimeSchema.nullable(),
    completedAt: dateTimeSchema.nullable(),
    result: desktopRemoteOperationResultSchema.nullable(),
    error: desktopRemoteErrorSchema.nullable(),
  })
  .strict()
  .superRefine((command, context) => {
    if (isDesktopRemoteMutationOperation(command.request.operation) && command.idempotencyKey === null) {
      context.addIssue({
        code: "custom",
        message: "mutating operations require an idempotency key",
        path: ["idempotencyKey"],
      })
    }
    const terminal = terminalCommandStatuses.has(command.status)
    if (terminal !== (command.completedAt !== null)) {
      context.addIssue({
        code: "custom",
        message: "completedAt must be present exactly for terminal commands",
        path: ["completedAt"],
      })
    }
    if (command.status === "succeeded") {
      if (command.result === null || command.error !== null) {
        context.addIssue({
          code: "custom",
          message: "succeeded commands require a result and cannot contain an error",
          path: ["result"],
        })
      }
    } else if (terminal && (command.error === null || command.result !== null)) {
      context.addIssue({
        code: "custom",
        message: "unsuccessful terminal commands require an error and cannot contain a result",
        path: ["error"],
      })
    } else if (!terminal && (command.result !== null || command.error !== null)) {
      context.addIssue({
        code: "custom",
        message: "non-terminal commands cannot contain a result or error",
        path: ["status"],
      })
    }
    if (command.result !== null && command.result.operation !== command.request.operation) {
      context.addIssue({
        code: "custom",
        message: "command result operation must match the request operation",
        path: ["result", "operation"],
      })
    }
  })
export type DesktopRemoteCommandLifecycle = z.infer<
  typeof desktopRemoteCommandLifecycleSchema
>

const normalizedSessionEventDataV1Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), snapshot: desktopRemoteSessionSnapshotV1Schema }).strict(),
  z.object({ type: z.literal("message.upsert"), message: desktopRemoteMessageSchema }).strict(),
  z.object({ type: z.literal("message.remove"), messageId: identifierSchema }).strict(),
  z
    .object({
      type: z.literal("message.part.upsert"),
      messageId: identifierSchema,
      part: desktopRemoteMessagePartSchema,
    })
    .strict(),
  z.object({ type: z.literal("todos.replace"), todos: z.array(desktopRemoteTodoSchema).max(10_000) }).strict(),
  z.object({ type: z.literal("session.model.updated"), preference: sessionSnapshotBaseShape.modelPreference }).strict(),
  z.object({ type: z.literal("session.permission-mode.updated"), permissionMode: desktopRemoteSessionPermissionModeSchema }).strict(),
  z.object({ type: z.literal("interaction.upsert"), interaction: desktopRemoteInteractionV1Schema }).strict(),
  z.object({ type: z.literal("interaction.remove"), interactionId: identifierSchema }).strict(),
  z
    .object({
      type: z.literal("session.status"),
      status: desktopRemoteSessionStatusSchema,
      run: desktopRemoteActiveRunSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("run.status"),
      runId: identifierSchema,
      status: desktopRemoteRunStatusSchema,
      error: desktopRemoteErrorSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("snapshot_required"),
      reason: z.enum(["cursor_missing", "cursor_expired", "sequence_gap"]),
    })
    .strict(),
])

const normalizedSessionEventDataV2Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), snapshot: desktopRemoteSessionSnapshotV2Schema }).strict(),
  z.object({ type: z.literal("message.upsert"), message: desktopRemoteMessageSchema }).strict(),
  z.object({ type: z.literal("message.remove"), messageId: identifierSchema }).strict(),
  z.object({ type: z.literal("message.part.upsert"), messageId: identifierSchema, part: desktopRemoteMessagePartSchema }).strict(),
  z.object({ type: z.literal("todos.replace"), todos: z.array(desktopRemoteTodoSchema).max(10_000) }).strict(),
  z.object({ type: z.literal("session.model.updated"), preference: sessionSnapshotBaseShape.modelPreference }).strict(),
  z.object({ type: z.literal("session.permission-mode.updated"), permissionMode: desktopRemoteSessionPermissionModeSchema }).strict(),
  z.object({ type: z.literal("interaction.upsert"), interaction: desktopRemoteInteractionV2Schema }).strict(),
  z.object({
    type: z.literal("interaction.remove"),
    interactionId: identifierSchema,
    rootSessionId: identifierSchema,
    targetSessionId: identifierSchema,
  }).strict(),
  z.object({ type: z.literal("session.status"), status: desktopRemoteSessionStatusSchema, run: desktopRemoteActiveRunSchema.nullable() }).strict(),
  z.object({ type: z.literal("run.status"), runId: identifierSchema, status: desktopRemoteRunStatusSchema, error: desktopRemoteErrorSchema.nullable() }).strict(),
  z.object({ type: z.literal("snapshot_required"), reason: z.enum(["cursor_missing", "cursor_expired", "sequence_gap"]) }).strict(),
])

const sessionEventBaseShape = {
    schemaVersion: z.literal(DESKTOP_REMOTE_SCHEMA_VERSION),
    eventId: z.string().uuid(),
    controlSessionId: z.string().uuid(),
    deviceId: z.string().uuid(),
    workspaceId: identifierSchema,
    sessionId: identifierSchema,
    sequence: z.number().int().positive(),
    occurredAt: dateTimeSchema,
} as const
export const desktopRemoteSessionEventV1Schema = z.object({
  ...sessionEventBaseShape,
  payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
  data: normalizedSessionEventDataV1Schema,
}).strict()
export const desktopRemoteSessionEventV2Schema = z.object({
  ...sessionEventBaseShape,
  payloadVersion: z.literal(DESKTOP_REMOTE_DESCENDANT_PAYLOAD_VERSION),
  data: normalizedSessionEventDataV2Schema,
}).strict()
export const desktopRemoteSessionEventSchema = z.union([
  desktopRemoteSessionEventV1Schema,
  desktopRemoteSessionEventV2Schema,
])
export type DesktopRemoteSessionEvent = z.infer<
  typeof desktopRemoteSessionEventSchema
>

const noEncryptionSchema = z
  .object({ mode: z.literal("none"), keyId: z.null() })
  .strict()
const e2eeEncryptionSchema = z
  .object({ mode: z.literal("e2ee-v1"), keyId: p256KeyIdSchema })
  .strict()
export const desktopRemoteEncryptionSchema = z.discriminatedUnion("mode", [
  noEncryptionSchema,
  e2eeEncryptionSchema,
])
export type DesktopRemoteEncryption = z.infer<
  typeof desktopRemoteEncryptionSchema
>

const envelopeBaseShape = {
  protocolVersion: z.literal(DESKTOP_REMOTE_PROTOCOL_VERSION),
  payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
  messageId: z.string().uuid(),
  sentAt: dateTimeSchema,
  encryption: noEncryptionSchema,
} as const

const desktopHelloEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("device.hello"),
    payload: z
      .object({
        deviceId: z.string().uuid(),
        connectionGeneration: z.number().int().positive(),
        appVersion: semverSchema,
        capabilities: desktopRemoteCapabilityAdvertisementSchema,
        activeRuns: z.array(desktopRemoteActiveRunSchema).max(100),
        policyVersion: identifierSchema,
        localControlEnabled: z.boolean(),
        payloadEncryption: signedE2EEKeyAdvertisementSchema.nullable().optional(),
      })
      .strict(),
  })
  .strict()

const desktopHeartbeatEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("device.heartbeat"),
    payload: z
      .object({
        deviceId: z.string().uuid(),
        connectionGeneration: z.number().int().positive(),
        appVersion: semverSchema,
        capabilities: desktopRemoteCapabilityAdvertisementSchema,
        activeRuns: z.array(desktopRemoteActiveRunSchema).max(100),
        policyVersion: identifierSchema,
        localControlEnabled: z.boolean(),
        payloadEncryption: signedE2EEKeyAdvertisementSchema.nullable().optional(),
      })
      .strict(),
  })
  .strict()

const cloudWelcomeEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("connection.welcome"),
    payload: z
      .object({
        deviceId: z.string().uuid(),
        connectionGeneration: z.number().int().positive(),
        heartbeatSeconds: z.number().int().positive(),
        staleSeconds: z.number().int().positive(),
        offlineSeconds: z.number().int().positive(),
      })
      .strict(),
  })
  .strict()

const cloudPingEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("cloud.ping"),
    payload: z.object({ nonce: identifierSchema }).strict(),
  })
  .strict()

const desktopPongEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("device.pong"),
    payload: z.object({ nonce: identifierSchema }).strict(),
  })
  .strict()

const commandDeliverEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("command.deliver"),
    payload: desktopRemoteCommandDeliverySchema,
  })
  .strict()

const commandLifecycleEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("command.lifecycle"),
    payload: z
      .object({
        commandId: z.string().uuid(),
        status: desktopRemoteCommandStatusSchema,
        occurredAt: dateTimeSchema,
        result: desktopRemoteOperationResultSchema.nullable(),
        error: desktopRemoteErrorSchema.nullable(),
      })
      .strict(),
  })
  .strict()

const sessionEventEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("session.event"),
    payload: desktopRemoteSessionEventSchema,
  })
  .strict()

const deviceRevokedEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("device.revoked"),
    payload: z.object({ deviceId: z.string().uuid(), reason: displayTextSchema }).strict(),
  })
  .strict()

const deviceDisabledEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("device.disabled"),
    payload: z.object({ deviceId: z.string().uuid(), reason: displayTextSchema }).strict(),
  })
  .strict()

const sessionUnboundEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("session.unbound"),
    payload: z
      .object({
        controlSessionId: z.string().uuid(),
        reason: z.enum(["closed", "expired", "not_found", "snapshot_required"]),
      })
      .strict(),
  })
  .strict()

const protocolErrorEnvelopeSchema = z
  .object({
    ...envelopeBaseShape,
    type: z.literal("protocol.error"),
    payload: desktopRemoteErrorSchema,
  })
  .strict()

const encryptedPayloadEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(DESKTOP_REMOTE_PROTOCOL_VERSION),
    payloadVersion: z.literal(DESKTOP_REMOTE_PAYLOAD_VERSION),
    messageId: z.string().uuid(),
    sentAt: dateTimeSchema,
    encryption: e2eeEncryptionSchema,
    type: z.literal("encrypted.payload"),
    routing: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("command"),
          commandId: z.string().uuid(), controlSessionId: z.string().uuid(), deviceId: z.string().uuid(),
          actor: desktopRemoteActorSchema, operation: desktopRemoteOperationSchema,
          workspaceId: identifierSchema.nullable(), sessionId: identifierSchema.nullable(),
          idempotencyKey: identifierSchema, payloadHash: sha256Schema,
          createdAt: dateTimeSchema, expiresAt: dateTimeSchema,
          desktopKeyId: p256KeyIdSchema, desktopStatementHash: sha256Schema,
          controllerKeyId: p256KeyIdSchema, controllerPublicKey: p256PublicKeySchema,
        })
        .strict(),
      z
        .object({
          kind: z.literal("command-result"), commandId: z.string().uuid(), controlSessionId: z.string().uuid(),
          deviceId: z.string().uuid(), operation: desktopRemoteOperationSchema,
          status: z.enum(["succeeded", "failed", "rejected", "expired", "cancelled"]),
          desktopKeyId: p256KeyIdSchema, desktopStatementHash: sha256Schema, controllerKeyId: p256KeyIdSchema,
        })
        .strict(),
      z.object({
        kind: z.literal("session-event"), eventId: z.string().uuid(), controlSessionId: z.string().uuid(),
        deviceId: z.string().uuid(), workspaceId: identifierSchema, sessionId: identifierSchema,
        sourceSequence: z.number().int().positive(), eventType: identifierSchema, occurredAt: dateTimeSchema,
        desktopKeyId: p256KeyIdSchema, desktopStatementHash: sha256Schema, controllerKeyId: p256KeyIdSchema,
      }).strict(),
    ]),
    payload: z
      .object({
        nonce: z.string().base64url().length(16),
        ciphertext: z.string().base64url().min(23).max(DESKTOP_REMOTE_ENCRYPTED_PAYLOAD_MAX_BYTES),
      })
      .strict(),
  })
  .strict()
  .superRefine((envelope, context) => {
    if (envelope.encryption.keyId !== envelope.routing.desktopKeyId) {
      context.addIssue({ code: "custom", message: "encrypted envelope key does not match routing", path: ["encryption", "keyId"] })
    }
  })

export const desktopRemoteWssEnvelopeSchema = z.discriminatedUnion("type", [
  desktopHelloEnvelopeSchema,
  desktopHeartbeatEnvelopeSchema,
  cloudWelcomeEnvelopeSchema,
  cloudPingEnvelopeSchema,
  desktopPongEnvelopeSchema,
  commandDeliverEnvelopeSchema,
  commandLifecycleEnvelopeSchema,
  sessionEventEnvelopeSchema,
  deviceRevokedEnvelopeSchema,
  deviceDisabledEnvelopeSchema,
  sessionUnboundEnvelopeSchema,
  protocolErrorEnvelopeSchema,
  encryptedPayloadEnvelopeSchema,
])
export type DesktopRemoteWssEnvelope = z.infer<
  typeof desktopRemoteWssEnvelopeSchema
>

export function createDesktopRemoteWssEnvelopeSchema(
  capabilities: DesktopRemoteCapabilityAdvertisement,
) {
  const requestSchema = createDesktopRemoteOperationRequestSchema(capabilities)
  return desktopRemoteWssEnvelopeSchema.superRefine((envelope, context) => {
    if (envelope.type !== "command.deliver") return
    const parsed = requestSchema.safeParse(envelope.payload.request)
    if (!parsed.success) {
      context.addIssue({
        code: "custom",
        message: "delivered command is not advertised by the target device",
        path: ["payload", "request", "operation"],
        params: { errorCode: "capability_not_advertised" satisfies DesktopRemoteErrorCode },
      })
    }
  })
}

export function parseDesktopRemoteWssEnvelope(
  input: unknown,
  capabilities?: DesktopRemoteCapabilityAdvertisement,
): DesktopRemoteWssEnvelope {
  return capabilities === undefined
    ? desktopRemoteWssEnvelopeSchema.parse(input)
    : createDesktopRemoteWssEnvelopeSchema(capabilities).parse(input)
}
