/** @jsxImportSource react */
import { dualMainWindowBridge } from "@/app/lib/main-window-bridge";
import {
  createContext,
  useCallback,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  clearDenSession,
  createDenClient,
  DenApiError,
  denCredentialFingerprint,
  ensureDenActiveOrganization,
  denOriginComparisonKey,
  isDenSessionRevokedError,
  readDenBootstrapConfig,
  readDenLastOrganization,
  readDenUserId,
  readDenSettings,
  resolveDenDefaultOrganization,
  resolveDenBaseUrls,
  setDenBootstrapConfig,
  writeDenIMLoginBootstrap,
  writeDenLastOrganization,
  writeDenSettings,
  type DenBootstrapConfig,
  type DenIMLoginBootstrap,
  type DenOrgSummary,
  type DenTenantAccount,
  type DenUser,
} from "../../../app/lib/den";
import { classifyAccountTransition, reconcileDenAccountIdentity } from "./den-account-switch";
import { createActiveDayRecorder, listenForActiveDay } from "../../../app/lib/active-day";
import { fenceManagedProviderHost } from "../../../app/lib/managed-provider-scope";
import { exchangeHandoffAndSignIn } from "../../../app/lib/den-handoff";
import {
  denSessionRevokedEvent,
  denSessionUpdatedEvent,
  denSettingsChangedEvent,
  createDenCredentialAuthorityChange,
  dispatchDenSessionUpdated,
  type DenSessionUpdatedDetail,
  type DenSessionRevokedDetail,
} from "../../../app/lib/den-session-events";
import { closeToonFactoryForDenSession } from "../../../app/lib/toon-factory-auth-lifecycle";
import {
  deepLinkBridgeEvent,
  drainPendingDeepLinks,
} from "../../../app/lib/deep-link-bridge";
import { parseDenAuthDeepLink } from "../../../app/lib/jugglework-links";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { t } from "@/i18n";

export type DenAuthStatus =
  | "checking"
  | "signed_in"
  | "unavailable"
  | "signed_out";

export const DEN_AUTH_SIGNAL_RETRY_COOLDOWN_MS = 5_000;
export const DEN_AUTH_UNAVAILABLE_RETRY_INTERVAL_MS = 30_000;
export const DEN_AUTH_SIGNED_IN_REFRESH_INTERVAL_MS = 60_000;
export const DEN_ACCOUNT_REFRESH_TTL_MS = 60_000;

export function resolveDenAuthFailureStatus(
  error: unknown,
): Extract<DenAuthStatus, "signed_out" | "unavailable"> {
  return isDenSessionRevokedError(error) ? "signed_out" : "unavailable";
}

export function hasRetainedDenSession(status: DenAuthStatus): boolean {
  return status === "signed_in" || status === "unavailable";
}

export function shouldRetryDenAuthOnSignal(input: {
  status: DenAuthStatus;
  online: boolean;
  now: number;
  lastAttemptAt: number | null;
}): boolean {
  if (input.status !== "unavailable" || !input.online) return false;
  if (input.lastAttemptAt === null || input.now < input.lastAttemptAt) return true;
  return input.now - input.lastAttemptAt >= DEN_AUTH_SIGNAL_RETRY_COOLDOWN_MS;
}

export function shouldValidateSignedInSession(input: {
  status: DenAuthStatus;
  online: boolean;
  now: number;
  lastValidationAt: number;
  validationInFlight: boolean;
}): boolean {
  return input.status === "signed_in"
    && input.online
    && !input.validationInFlight
    && input.now - input.lastValidationAt >= DEN_AUTH_SIGNED_IN_REFRESH_INTERVAL_MS;
}

type OrganizationSwitchClient = {
  setActiveOrganization: (input: {
    organizationId: string;
  }) => Promise<{ im: DenIMLoginBootstrap | null } | null>;
  listOrgs: () => Promise<{
    orgs: DenOrgSummary[];
    activeOrgId: string | null;
  }>;
};

/**
 * 切换组织并处理响应丢失：仅在网络或服务端异常后读取权威状态，不自动重发切换请求。
 * @param client 当前登录账号的 Server 客户端
 * @param targetOrganizationId 目标组织 ID
 */
export async function switchDenOrganizationWithRecovery(
  client: OrganizationSwitchClient,
  targetOrganizationId: string,
): Promise<{ im: DenIMLoginBootstrap | null; recovered: boolean }> {
  try {
    const result = await client.setActiveOrganization({
      organizationId: targetOrganizationId,
    });
    return { im: result?.im ?? null, recovered: false };
  } catch (error) {
    const uncertain =
      !(error instanceof DenApiError) ||
      error.status === 408 ||
      error.status >= 500;
    if (!uncertain) throw error;
    let snapshot: Awaited<ReturnType<OrganizationSwitchClient["listOrgs"]>>;
    try {
      snapshot = await client.listOrgs();
    } catch {
      throw error;
    }
    const target = snapshot.orgs.find(
      (organization) => organization.id === targetOrganizationId,
    );
    if (!target || snapshot.activeOrgId !== targetOrganizationId) throw error;
    // TIPS: POST 已生效但响应丢失时拿不到新的 IM 凭据；清空旧组织凭据即可，Docs 仍按 B 身份工作。
    return { im: null, recovered: true };
  }
}

export type DenAuthStore = {
  status: DenAuthStatus;
  user: DenUser | null;
  error: string | null;
  isSignedIn: boolean;
  organizations: DenOrgSummary[];
  activeOrganization: DenOrgSummary | null;
  tenantAccount: DenTenantAccount | null;
  accountBusy: boolean;
  accountError: string | null;
  signOutBusy: boolean;
  refresh: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const DenAuthContext = createContext<DenAuthStore | undefined>(undefined);

type DenAuthProviderProps = {
  children: ReactNode;
};

type PendingServerSwitch = {
  grant: string;
  denBaseUrl: string;
  currentHost: string;
  newHost: string;
};

function hostLabel(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  }
}

function readDeepLinkEventUrls(detail: unknown): string[] {
  if (!detail || typeof detail !== "object" || !("urls" in detail)) return [];
  const urlsValue = detail.urls;
  const items: readonly unknown[] = Array.isArray(urlsValue) ? urlsValue : [];
  return items.flatMap((url) => typeof url === "string" ? [url] : []);
}

function pendingServerSwitchForDeepLink(input: { grant: string; denBaseUrl: string }): PendingServerSwitch | null {
  const bootstrap = readDenBootstrapConfig();
  if (bootstrap.source !== "file") return null;

  const currentApiBaseUrl = resolveDenBaseUrls(bootstrap).apiBaseUrl;
  const newApiBaseUrl = resolveDenBaseUrls(input.denBaseUrl).apiBaseUrl;
  const currentOrigin = denOriginComparisonKey(currentApiBaseUrl);
  const newOrigin = denOriginComparisonKey(newApiBaseUrl);
  if (!currentOrigin || !newOrigin || currentOrigin === newOrigin) return null;

  return {
    grant: input.grant,
    denBaseUrl: input.denBaseUrl,
    currentHost: hostLabel(currentApiBaseUrl),
    newHost: hostLabel(newApiBaseUrl),
  };
}

/**
 * React port of the Solid `DenAuthProvider` (`apps/app/src/app/cloud/den-auth-provider.tsx`
 * on dev). Drives the Den auth status signal the forced-signin gate and
 * desktop-config reader rely on, and syncs Better-Auth's active organization
 * on every refresh so subsequent requests resolve against the right org.
 */
export function DenAuthProvider({ children }: DenAuthProviderProps) {
  const [status, setStatus] = useState<DenAuthStatus>("checking");
  const [user, setUser] = useState<DenUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<DenOrgSummary[]>([]);
  const [activeOrganization, setActiveOrganization] = useState<DenOrgSummary | null>(null);
  const [tenantAccount, setTenantAccount] = useState<DenTenantAccount | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [signOutBusy, setSignOutBusy] = useState(false);
  const accountSnapshotRef = useRef(false);
  const accountLastRefreshAtRef = useRef(0);
  const accountRefreshGenerationRef = useRef(0);
  const organizationSwitchGenerationRef = useRef(0);
  const accountRefreshInFlightRef = useRef<Promise<void> | null>(null);
  // Monotonic token so stale async refreshes can't clobber a newer result.
  const refreshTokenRef = useRef(0);
  const statusRef = useRef<DenAuthStatus>("checking");
  const activitySession = useRef<{ scope: string; baseUrl: string; token: string } | null>(null);
  const recordActiveDay = useMemo(() => createActiveDayRecorder(), []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    return listenForActiveDay(document, () => {
      const session = activitySession.current;
      if (statusRef.current !== "signed_in" || !session) return;
      try {
        void recordActiveDay(session.scope, () => createDenClient(session).recordActiveDay(), window.localStorage, () => {
          const live = readDenSettings();
          return session.baseUrl === live.baseUrl && session.token === live.authToken;
        }).catch(() => undefined);
      } catch { /* Optional activity reporting must not interrupt input. */ }
    });
  }, [recordActiveDay]);
  const lastSignalRetryAtRef = useRef<number | null>(null);
  const signalRetryInFlightRef = useRef(false);
  const lastSessionValidationAtRef = useRef(0);
  const handledGrantsRef = useRef<Set<string>>(new Set());
  const pendingSessionAuthorityRef = useRef<DenSessionUpdatedDetail | null>(null);
  const [pendingServerSwitch, setPendingServerSwitch] = useState<PendingServerSwitch | null>(null);

  const updateStatus = useCallback((nextStatus: DenAuthStatus) => {
    if (nextStatus !== "signed_in") activitySession.current = null;
    statusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const clearAccountState = useCallback(() => {
    accountRefreshGenerationRef.current += 1;
    organizationSwitchGenerationRef.current += 1;
    accountRefreshInFlightRef.current = null;
    accountSnapshotRef.current = false;
    accountLastRefreshAtRef.current = 0;
    setOrganizations([]);
    setActiveOrganization(null);
    setTenantAccount(null);
    setAccountError(null);
  }, []);

  const refreshAccount = useCallback((): Promise<void> => {
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    if (!token) {
      clearAccountState();
      return Promise.resolve();
    }
    const now = Date.now();
    if (
      accountSnapshotRef.current
      && now - accountLastRefreshAtRef.current < DEN_ACCOUNT_REFRESH_TTL_MS
    ) {
      return Promise.resolve();
    }
    if (accountRefreshInFlightRef.current) return accountRefreshInFlightRef.current;

    const generation = ++accountRefreshGenerationRef.current;
    // A passive refresh must not invalidate a usable account snapshot. The
    // previous implementation reused accountBusy for every menu-open refresh,
    // which disabled Sign out and temporarily removed Chat/Contacts.
    const blocksAccountUi = !accountSnapshotRef.current;
    if (blocksAccountUi) setAccountBusy(true);
    setAccountError(null);
    const run = (async () => {
      const client = createDenClient({ baseUrl: settings.baseUrl, token });
      const response = await client.listOrgs();
      const live = readDenSettings();
      if (generation !== accountRefreshGenerationRef.current || live.authToken !== token || live.baseUrl !== settings.baseUrl || live.activeOrgId !== settings.activeOrgId) return;
      const serverActive = response.orgs.find((organization) => organization.id === response.activeOrgId);
      const active = dualMainWindowBridge() ? serverActive ?? null : resolveDenDefaultOrganization(response.orgs, {
        rememberedOrgId: readDenLastOrganization(readDenUserId()),
        currentOrgId: settings.activeOrgId,
        currentOrgSlug: settings.activeOrgSlug,
        serverActiveOrgId: response.activeOrgId,
        serverActiveOrgSlug: response.activeOrgSlug,
      });
      setOrganizations(response.orgs);
      setActiveOrganization(active);
      // A menu fallback is not evidence of an active Cloud organization.
      // Only bootstrap or an explicit switch may establish that identity.
      writeDenSettings({ ...settings, activeOrgId: serverActive?.id ?? null,
        activeOrgSlug: serverActive?.slug ?? null, activeOrgName: serverActive?.name ?? null }, { persistBootstrap: false });
      if (!active) {
        setTenantAccount(null);
        accountSnapshotRef.current = true;
        accountLastRefreshAtRef.current = Date.now();
        return;
      }
      if (serverActive) writeDenLastOrganization(readDenUserId(), serverActive.id);
      // Older Den deployments may not expose tenant accounts yet. Keep the
      // identity and organization menu usable while tier/balance degrades to
      // the directory summary or an em dash.
      const account = await client.getTenantAccount(active.id).catch(() => null);
      if (generation !== accountRefreshGenerationRef.current) return;
      setTenantAccount(account);
      accountSnapshotRef.current = true;
      accountLastRefreshAtRef.current = Date.now();
    })().catch((nextError) => {
      if (generation !== accountRefreshGenerationRef.current) return;
      setAccountError(nextError instanceof Error ? nextError.message : t("den.error_load_orgs"));
    }).finally(() => {
      if (generation === accountRefreshGenerationRef.current) {
        accountRefreshInFlightRef.current = null;
      }
      if (generation === accountRefreshGenerationRef.current && blocksAccountUi) {
        setAccountBusy(false);
      }
    });
    accountRefreshInFlightRef.current = run;
    return run;
  }, [clearAccountState]);

  const switchOrganization = useCallback(async (organizationId: string) => {
    const next = organizations.find((organization) => organization.id === organizationId);
    if (!next) return;
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    if (!token) throw new Error(t("den.signed_out"));
    if (next.id === settings.activeOrgId?.trim()) return;

    accountRefreshGenerationRef.current += 1;
    const generation = ++organizationSwitchGenerationRef.current;
    accountRefreshInFlightRef.current = null;
    setAccountBusy(true);
    setAccountError(null);
    try {
      const authorityChange = createDenCredentialAuthorityChange("organization_switched");
      const docs = await window.__JUGGLEWORK_ELECTRON__?.cloudDocs?.close(undefined, { requireSaved: true });
      if (docs?.closed === false) throw new Error(t("cloud_docs.close_save_pending"));
      await closeToonFactoryForDenSession(authorityChange);
      if (generation !== organizationSwitchGenerationRef.current) return;
      const client = createDenClient({ baseUrl: settings.baseUrl, token });
      // TIPS: 这次切换的响应里带着新组织重新供给的 IM 凭据（可能是 null，比如切进一个
      // 没开 IM 的组织）——之前这里没接住，切完组织聊天/通讯录永远连不上新组织的 IM，
      // 见 den.ts 的 ensureActiveOrganization 决策记录。明确切换的返回值就是本次权威结果；
      // im=null 也必须原样落地，不能再调用强制同步重复发送一次切换请求。
      const switchResult = await switchDenOrganizationWithRecovery(
        client,
        next.id,
      );
      if (generation !== organizationSwitchGenerationRef.current) return;
      const account = await client.getTenantAccount(next.id).catch(() => null);
      if (generation !== organizationSwitchGenerationRef.current) return;
      writeDenSettings({
        ...settings,
        activeOrgId: next.id,
        activeOrgSlug: next.slug,
        activeOrgName: next.name,
      }, { persistBootstrap: false });
      writeDenIMLoginBootstrap(switchResult.im, next.id);
      writeDenLastOrganization(readDenUserId(), next.id);
      setActiveOrganization(next);
      setTenantAccount(account);
      accountSnapshotRef.current = true;
      accountLastRefreshAtRef.current = Date.now();
      dispatchDenSessionUpdated({
        status: "authority_changed",
        ...authorityChange,
        baseUrl: settings.baseUrl,
      });
    } catch (nextError) {
      if (generation !== organizationSwitchGenerationRef.current) return;
      const message = nextError instanceof Error ? nextError.message : t("den.error_load_orgs");
      setAccountError(message);
      throw nextError;
    } finally {
      if (generation === organizationSwitchGenerationRef.current)
        setAccountBusy(false);
    }
  }, [organizations]);

  const signOut = useCallback(async () => {
    if (signOutBusy) return;
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    // Explicit user intent must always provide a local escape hatch. Clear the
    // renderer session before attempting remote revocation so an expired token,
    // unavailable Den, or proxy-generated 401 cannot strand the old app UI.
    refreshTokenRef.current += 1;
    organizationSwitchGenerationRef.current += 1;
    accountRefreshGenerationRef.current += 1;
    setSignOutBusy(true);
    // Clear the local identity before the first await so background sync cannot
    // re-confirm the just-fenced scope during document cleanup.
    clearDenSession();
    await fenceManagedProviderHost().catch(() => undefined);
    await window.__JUGGLEWORK_ELECTRON__?.cloudDocs?.close(undefined, { forgetRecent: true });
    clearAccountState();
    setAccountBusy(false);
    setPendingServerSwitch(null);
    setUser(null);
    setError(null);
    lastSignalRetryAtRef.current = null;
    updateStatus("signed_out");
    dispatchDenSessionUpdated({ status: "signed_out", baseUrl: settings.baseUrl });

    setSignOutBusy(false);
    if (token) {
      // Server revocation is best effort after local sign-out. Do not await it:
      // the sign-in surface and its controls must become usable immediately.
      void createDenClient({ baseUrl: settings.baseUrl, token }).signOut().catch(() => undefined);
    }
  }, [clearAccountState, signOutBusy, updateStatus]);

  const refresh = useCallback(async () => {
    const currentRun = ++refreshTokenRef.current;
    const pendingSessionAuthority = pendingSessionAuthorityRef.current;
    pendingSessionAuthorityRef.current = null;
    lastSessionValidationAtRef.current = Date.now();
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";

    if (!token) {
      setUser(null);
      clearAccountState();
      setAccountBusy(false);
      setPendingServerSwitch(null);
      setError(null);
      lastSignalRetryAtRef.current = null;
      updateStatus("signed_out");
      return;
    }

    // Keep a usable session visible during background checks. Only the first
    // check (or a refresh from a confirmed signed-out state) should gate the
    // app while the request is in flight.
    if (statusRef.current === "signed_out") {
      updateStatus("checking");
    }

    try {
      const nextUser = await createDenClient({
        baseUrl: settings.baseUrl,
        token,
      }).getSession();

      if (currentRun !== refreshTokenRef.current) return;

      // Every sign-in path — settings, forced sign-in, welcome, handoff deep
      // link — ends here with a confirmed identity, so this is the only place
      // that can tell a re-login from a different person. Runs before the org
      // sync so the switch is recorded and the stale local state dropped
      // before anything reads it under the new account.
      const accountTransition = classifyAccountTransition(readDenUserId(), nextUser?.id);
      if (accountTransition === "switched") {
        await fenceManagedProviderHost().catch(() => undefined);
        organizationSwitchGenerationRef.current += 1;
        await window.__JUGGLEWORK_ELECTRON__?.cloudDocs?.close();
        await closeToonFactoryForDenSession(
          pendingSessionAuthority?.reason === "account_switched"
            ? pendingSessionAuthority
            : createDenCredentialAuthorityChange("account_switched"),
        );
        if (currentRun !== refreshTokenRef.current) return;
      }
      reconcileDenAccountIdentity(nextUser?.id);

      // TIPS: 之前这里只在本地完全没有 activeOrgId 时才 forceServerSync——但 handoff
      // 登录（比如 desktop-bootstrap.json 里带着目标组织）会先把 activeOrgId 写到本地，
      // 而服务端那次 exchange 选的活跃组织（`ensureAndSelectOrganization`，默认落在
      // Personal Workspace）跟这个本地值完全没同步过。此前的条件因为"本地已经有值"就
      // 误判成"已经同步好了"，直接跳过对服务端的纠正，导致会话永远卡在 Personal
      // Workspace——而 Personal Workspace 在服务端是硬编码不带 IM 的，聊天/通讯录因此
      // 白屏，且退出重登也不会自愈。`ensureDenActiveOrganization` 内部本来就只在
      // `response.activeOrgId !== targetOrg.id` 时才真的发起同步请求，这里始终传
      // true 交给它自己判断即可，不会增加多余请求。
      await ensureDenActiveOrganization({ forceServerSync: true }).catch(() => null);

      if (currentRun !== refreshTokenRef.current) return;

      setUser(nextUser);
      activitySession.current = nextUser.id ? {
        scope: JSON.stringify([settings.baseUrl, nextUser.id]), baseUrl: settings.baseUrl, token,
      } : null;
      setError(null);
      lastSignalRetryAtRef.current = null;
      updateStatus("signed_in");
    } catch (nextError) {
      if (currentRun !== refreshTokenRef.current) return;

      const failureStatus = resolveDenAuthFailureStatus(nextError);
      void fenceManagedProviderHost().catch(() => undefined);
      if (failureStatus === "signed_out") {
        clearDenSession();
        void window.__JUGGLEWORK_ELECTRON__?.cloudDocs?.close(undefined, { forgetRecent: true }).catch(() => {});
        clearAccountState();
        setAccountBusy(false);
        setPendingServerSwitch(null);
        setUser(null);
        lastSignalRetryAtRef.current = null;
      }

      setError(
        nextError instanceof Error
          ? nextError.message
          : "Failed to restore JuggleWork Cloud session.",
      );
      updateStatus(failureStatus);
    }
  }, [clearAccountState, updateStatus]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleSessionRevoked = (event: Event) => {
      const detail = event instanceof CustomEvent
        ? event.detail as DenSessionRevokedDetail | undefined
        : undefined;
      const currentSettings = readDenSettings();
      const currentToken = currentSettings.authToken?.trim() ?? "";
      if (
        !detail?.authFingerprint ||
        !currentToken ||
        denCredentialFingerprint(currentToken) !== detail.authFingerprint
      ) {
        return;
      }

      // Fence any in-flight refresh that used the revoked credential before
      // clearing it. The sign-in gate reacts to signed_out in the same render,
      // while the fingerprint comparison prevents a late 401 from an older
      // account from signing out a newly authenticated session.
      refreshTokenRef.current += 1;
      void fenceManagedProviderHost().catch(() => undefined);
      clearDenSession();
      void window.__JUGGLEWORK_ELECTRON__?.cloudDocs?.close(undefined, { forgetRecent: true }).catch(() => {});
      clearAccountState();
      setAccountBusy(false);
      setPendingServerSwitch(null);
      setUser(null);
      setError(detail.message || t("den.signed_out"));
      lastSignalRetryAtRef.current = null;
      updateStatus("signed_out");
      dispatchDenSessionUpdated({
        status: "signed_out",
        baseUrl: currentSettings.baseUrl,
        message: detail.message,
      });
    };

    window.addEventListener(denSessionRevokedEvent, handleSessionRevoked);
    return () => window.removeEventListener(denSessionRevokedEvent, handleSessionRevoked);
  }, [clearAccountState, updateStatus]);

  useEffect(() => {
    void refresh();

    if (typeof window === "undefined") return;

    const handleSessionUpdated = (event: WindowEventMap[typeof denSessionUpdatedEvent]) => {
      if (event.detail?.status === "success") {
        // A fresh handoff must not reuse the last login's cached organization or in-flight lookup.
        if (dualMainWindowBridge()) {
          clearAccountState();
          updateStatus("checking");
        }
        // TIPS: 新登录会话一旦到达就使旧账号的组织切换失效，不能等待异步身份查询后再设防。
        organizationSwitchGenerationRef.current += 1;
        pendingSessionAuthorityRef.current = event.detail;
      }
      void refresh();
    };

    window.addEventListener(denSessionUpdatedEvent, handleSessionUpdated);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, handleSessionUpdated);
    };
  }, [refresh, clearAccountState, updateStatus]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const validateSignedInSession = () => {
      if (!shouldValidateSignedInSession({
        status: statusRef.current,
        online: window.navigator.onLine !== false,
        now: Date.now(),
        lastValidationAt: lastSessionValidationAtRef.current,
        validationInFlight: signalRetryInFlightRef.current,
      })) {
        return;
      }

      signalRetryInFlightRef.current = true;
      void refresh().finally(() => {
        signalRetryInFlightRef.current = false;
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") validateSignedInSession();
    };
    window.addEventListener("focus", validateSignedInSession);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    const validationInterval = window.setInterval(
      validateSignedInSession,
      DEN_AUTH_SIGNED_IN_REFRESH_INTERVAL_MS,
    );
    return () => {
      window.removeEventListener("focus", validateSignedInSession);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.clearInterval(validationInterval);
    };
  }, [refresh]);

  useEffect(() => {
    if (!user || !hasRetainedDenSession(status)) {
      if (status === "signed_out") clearAccountState();
      return;
    }
    void refreshAccount();
  }, [clearAccountState, refreshAccount, status, user]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const retryUnavailableSession = () => {
      const now = Date.now();
      if (
        signalRetryInFlightRef.current ||
        !shouldRetryDenAuthOnSignal({
          status: statusRef.current,
          online: window.navigator.onLine !== false,
          now,
          lastAttemptAt: lastSignalRetryAtRef.current,
        })
      ) {
        return;
      }

      lastSignalRetryAtRef.current = now;
      signalRetryInFlightRef.current = true;
      void refresh().finally(() => {
        signalRetryInFlightRef.current = false;
      });
    };

    window.addEventListener("online", retryUnavailableSession);
    window.addEventListener("focus", retryUnavailableSession);
    const retryInterval = window.setInterval(
      retryUnavailableSession,
      DEN_AUTH_UNAVAILABLE_RETRY_INTERVAL_MS,
    );
    return () => {
      window.removeEventListener("online", retryUnavailableSession);
      window.removeEventListener("focus", retryUnavailableSession);
      window.clearInterval(retryInterval);
    };
  }, [refresh]);

  // Strip the consumed one-time grant from the persisted bootstrap so a
  // relaunch never re-exchanges it. Persisting is best-effort: a failure here
  // must NOT be reported as an auth failure, since the user is already signed
  // in at this point.
  const clearConsumedBootstrapHandoff = useCallback((bootstrap: DenBootstrapConfig, denBaseUrl: string) => {
    void setDenBootstrapConfig({
      baseUrl: denBaseUrl,
      requireSignin: bootstrap.requireSignin,
      ...(bootstrap.brandAppName ? { brandAppName: bootstrap.brandAppName } : {}),
      ...(bootstrap.brandLogoUrl ? { brandLogoUrl: bootstrap.brandLogoUrl } : {}),
      ...(bootstrap.brandIconUrl ? { brandIconUrl: bootstrap.brandIconUrl } : {}),
      ...(bootstrap.claimLinks ? { claimLinks: bootstrap.claimLinks } : {}),
      handoff: null,
      ...(bootstrap.prepared ? { prepared: bootstrap.prepared } : {}),
    }).catch(() => undefined);
  }, []);

  const consumeBootstrapHandoff = useCallback(() => {
    if (typeof window === "undefined") return;

    const bootstrap = readDenBootstrapConfig();
    const handoff = bootstrap.handoff;
    if (!handoff?.grant || handledGrantsRef.current.has(handoff.grant)) return;

    // Already signed in: just drop the now-unused grant from disk.
    if (readDenSettings().authToken?.trim()) {
      handledGrantsRef.current.add(handoff.grant);
      clearConsumedBootstrapHandoff(bootstrap, bootstrap.baseUrl);
      return;
    }

    handledGrantsRef.current.add(handoff.grant);
    const client = createDenClient({
      baseUrl: handoff.denBaseUrl,
    });

    void exchangeHandoffAndSignIn(handoff.grant, {
      baseUrl: handoff.denBaseUrl,
      client,
      activeOrg: { id: handoff.orgId, slug: handoff.orgSlug || null, name: handoff.orgName || null },
    }).then((result) => {
      if (!result.ok) {
        handledGrantsRef.current.delete(handoff.grant);
        return;
      }
      // Best-effort cleanup; not part of the auth success/failure path.
      clearConsumedBootstrapHandoff(bootstrap, handoff.denBaseUrl);
    });
  }, [clearConsumedBootstrapHandoff]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Run now, and again whenever the bootstrap config heals in later (the
    // shell IPC bridge can deliver the prepared bootstrap after first render).
    consumeBootstrapHandoff();
    const handleSettingsChanged = () => consumeBootstrapHandoff();
    window.addEventListener(denSettingsChangedEvent, handleSettingsChanged);
    return () => window.removeEventListener(denSettingsChangedEvent, handleSettingsChanged);
  }, [consumeBootstrapHandoff]);

  const exchangeDeepLinkGrant = useCallback((grant: string, denBaseUrl: string) => {
    handledGrantsRef.current.add(grant);
    const client = createDenClient({
      baseUrl: denBaseUrl,
    });
    void exchangeHandoffAndSignIn(grant, {
      baseUrl: denBaseUrl,
      client,
    }).then((result) => {
      if (!result.ok) handledGrantsRef.current.delete(grant);
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleUrls = (urls: readonly string[]) => {
      for (const rawUrl of urls) {
        const parsed = parseDenAuthDeepLink(rawUrl);
        if (!parsed || handledGrantsRef.current.has(parsed.grant)) continue;
        handledGrantsRef.current.add(parsed.grant);

        const pending = pendingServerSwitchForDeepLink(parsed);
        if (pending) {
          setPendingServerSwitch(pending);
          continue;
        }

        exchangeDeepLinkGrant(parsed.grant, parsed.denBaseUrl);
      }
    };

    handleUrls(drainPendingDeepLinks(window));
    const handleDeepLink = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      handleUrls(readDeepLinkEventUrls(event.detail));
    };

    window.addEventListener(deepLinkBridgeEvent, handleDeepLink);
    return () => window.removeEventListener(deepLinkBridgeEvent, handleDeepLink);
  }, [exchangeDeepLinkGrant]);

  const value = useMemo<DenAuthStore>(
    () => ({
      status,
      user,
      error,
      isSignedIn: hasRetainedDenSession(status),
      organizations,
      activeOrganization,
      tenantAccount,
      accountBusy,
      accountError,
      signOutBusy,
      refresh,
      refreshAccount,
      switchOrganization,
      signOut,
    }),
    [accountBusy, accountError, activeOrganization, error, organizations, refresh, refreshAccount, signOut, signOutBusy, status, switchOrganization, tenantAccount, user],
  );

  return (
    <DenAuthContext.Provider value={value}>
      {children}
      <AlertDialog
        open={Boolean(pendingServerSwitch)}
        onOpenChange={(open) => {
          if (!open) setPendingServerSwitch(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("den.switch_server_title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingServerSwitch
                ? t("den.switch_server_body", {
                    currentHost: pendingServerSwitch.currentHost,
                    newHost: pendingServerSwitch.newHost,
                  })
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingServerSwitch(null)}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!pendingServerSwitch) return;
                const next = pendingServerSwitch;
                setPendingServerSwitch(null);
                exchangeDeepLinkGrant(next.grant, next.denBaseUrl);
              }}
            >
              {t("den.switch_server_confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DenAuthContext.Provider>
  );
}

/** 读取可选的云端登录状态，供可独立挂载的工作台壳层使用。 */
export function useOptionalDenAuth(): DenAuthStore | undefined {
  return use(DenAuthContext);
}

export function useDenAuth(): DenAuthStore {
  const context = useOptionalDenAuth();
  if (!context) {
    throw new Error("useDenAuth must be used within a DenAuthProvider");
  }
  return context;
}
