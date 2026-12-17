import type { DenSettings, DenUser } from "./den-types";
import { dualMainWindowBridge } from "./main-window-bridge";

export const denSessionUpdatedEvent = "jugglework-den-session-updated";
export const denSettingsChangedEvent = "jugglework-den-settings-changed";
export const denSessionRevokedEvent = "jugglework-den-session-revoked";
export const denSessionClearingEvent = "jugglework-den-session-clearing";

export type DenSessionClearingDetail = {
  baseUrl: string;
  organizationId: string;
  generation: number;
};

let denSessionClearGeneration = 0;
export const currentDenSessionClearGeneration = () => denSessionClearGeneration;

/** Synchronous capture only. Listeners must not delay or prevent local sign-out. */
export function dispatchDenSessionClearing(scope: Omit<DenSessionClearingDetail, "generation">) {
  if (typeof window === "undefined") return;
  // Capture the old login synchronously. A later identity fence must never sign out its replacement.
  try {
    void dualMainWindowBridge()?.signOut?.().catch(() => undefined);
  } catch {
    // A disconnected preload cannot prevent local credential removal.
  }
  window.dispatchEvent(new CustomEvent<DenSessionClearingDetail>(denSessionClearingEvent, {
    detail: { ...scope, generation: ++denSessionClearGeneration },
  }));
}

export type DenCredentialAuthorityChangeReason =
  | "session_established"
  | "account_switched"
  | "organization_switched"
  | "signed_out";

export type DenSessionUpdatedDetail = {
  status?: "success" | "error" | "signed_out" | "authority_changed";
  /** Non-secret generation for deduplicating credential-authority cleanup. */
  authEpoch?: number;
  reason?: DenCredentialAuthorityChangeReason;
  baseUrl?: string | null;
  user?: DenUser | null;
  email?: string | null;
  message?: string | null;
};

let credentialAuthorityEpoch = Date.now();

export function createDenCredentialAuthorityChange(
  reason: DenCredentialAuthorityChangeReason,
): Pick<DenSessionUpdatedDetail, "authEpoch" | "reason"> {
  credentialAuthorityEpoch += 1;
  return { authEpoch: credentialAuthorityEpoch, reason };
}

export function dispatchDenSessionUpdated(detail: DenSessionUpdatedDetail) {
  if (typeof window === "undefined") {
    return;
  }

  const normalizedDetail = detail.reason && detail.authEpoch
    ? detail
    : detail.status === "signed_out"
      ? { ...detail, ...createDenCredentialAuthorityChange("signed_out") }
      : detail;

  window.dispatchEvent(
    new CustomEvent<DenSessionUpdatedDetail>(denSessionUpdatedEvent, {
      detail: normalizedDetail,
    }),
  );
}

export type DenSessionRevokedDetail = {
  /** Non-secret fingerprint used to ignore a late 401 from an older session. */
  authFingerprint: string;
  status: 401;
  code: string;
  message: string;
};

export function dispatchDenSessionRevoked(detail: DenSessionRevokedDetail) {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<DenSessionRevokedDetail>(denSessionRevokedEvent, {
      detail,
    }),
  );
}

export type DenSettingsChangedDetail = {
  settings: DenSettings;
};

export function dispatchDenSettingsChanged(detail: DenSettingsChangedDetail) {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<DenSettingsChangedDetail>(denSettingsChangedEvent, {
      detail,
    }),
  );
}
