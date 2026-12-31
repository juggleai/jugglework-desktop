/**
 * Identifiers the game workshop used before it was renamed to jugglegame.
 * They stay here only so existing stored preferences, pins and bookmarks keep
 * resolving; nothing in this file may be written back as an active name.
 */
export const LEGACY_IDENTIFIERS = {
  extensionId: "opengame",
  navigationPin: "opengame",
  routeSegment: "opengame",
} as const;
