import { Zap } from "lucide-react";
import { t } from "@/i18n";
import { resolveExtensionIconSrc } from "@/react-app/design-system/extension-icon-src";

export function SessionStarters({ connected, onConnect, onPrompt, onSettings }: {
  connected: boolean;
  onConnect?: () => void;
  onPrompt: (prompt: string) => void;
  onSettings?: () => void;
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-1 text-center">
          <h2 className="text-lg font-semibold text-dls-text">
            {!connected
              ? t("session.connect_model_to_start")
              : t("session.select_or_create_session")}
          </h2>
          <p className="text-xs text-dls-secondary">
            {!connected
              ? t("session.new_session_provider_hint")
              : t("session.new_session_starter_hint")}
          </p>
        </div>
        <div className="space-y-2">
          {!connected ? (
            <button
              type="button"
              className="flex w-full items-start gap-3 rounded-xl border border-blue-7/50 bg-blue-2/40 p-3.5 text-left transition-colors hover:bg-blue-3/50"
              onClick={() => onConnect?.()}
            >
              <Zap className="mt-0.5 size-5 shrink-0 text-blue-10" />
              <div>
                <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_connect_provider_title")}</div>
                <div className="mt-0.5 text-[11px] text-dls-secondary">
                  {t("session.new_session_connect_provider_desc")}
                </div>
              </div>
            </button>
          ) : null}
          <button
            type="button"
            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
            onClick={() => {
              onPrompt(t("session.new_session_csv_prompt"));
            }}
          >
            <img src="https://cdn.simpleicons.org/googlesheets" alt="" width={20} height={20} className="mt-0.5 shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_csv_title")}</div>
              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_csv_desc")}</div>
            </div>
          </button>
          <button
            type="button"
            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
            onClick={() => {
              onPrompt(t("session.new_session_browser_prompt"));
            }}
          >
            <img src={resolveExtensionIconSrc("/jugglework-logo.png")} alt="" width={20} height={20} className="mt-0.5 shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_browser_title")}</div>
              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_browser_desc")}</div>
            </div>
          </button>
          <button
            type="button"
            className="flex w-full items-start gap-3 rounded-xl border border-dls-border bg-dls-surface p-3.5 text-left transition-colors hover:bg-dls-hover"
            onClick={() => {
              onSettings?.();
            }}
          >
            <img src="https://cdn.simpleicons.org/hackthebox" alt="" width={20} height={20} className="mt-0.5 shrink-0" />
            <div>
              <div className="text-[13px] font-medium text-dls-text">{t("session.new_session_extension_title")}</div>
              <div className="mt-0.5 text-[11px] text-dls-secondary">{t("session.new_session_extension_desc")}</div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
