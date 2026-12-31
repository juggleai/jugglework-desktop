import { expect, mock, test } from "bun:test";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import type { DesktopPetBridge, GuideConfig, GuideReply, GuideVoice } from "../src/app/lib/desktop-pet-types";
import { acquireMicrophone, getMicrophoneOwner, releaseMicrophone } from "../src/react-app/domains/session/voice/microphone";

mock.module("../src/react-app/domains/cloud/desktop-config-provider", () => ({
  useCheckDesktopRestriction: () => () => false, useDesktopAllowedModels: () => [], useDesktopRestriction: () => false,
}));
const { useScreenGuide, useGuidePreference } = await import("../src/react-app/domains/screen-assistant/use-screen-guide");

test("guide host requires voice opt-in and local workspace and shares the dictation microphone lease", async () => {
  const globals = ["window", "navigator"] as const;
  const descriptors = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const storage = new Map();
  const replies: GuideReply[] = [];
  let settings!: ReturnType<typeof useGuidePreference>, config: GuideConfig | undefined;
  let receive: ((request: GuideVoice) => void) | undefined;
  const bridge = {
    setVisible: async () => {},
    guideResult: (v: GuideReply) => replies.push(v),
    onGuideVoice(fn: typeof receive) { receive = fn; return () => { receive = undefined; }; },
  } as unknown as DesktopPetBridge;
  const window = Object.assign(new EventTarget(), {
    __JUGGLEWORK_ELECTRON__: { pet: bridge, system: { askMicrophoneAccess: async () => ({ platform: "darwin", granted: false }) } },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
  });
  function Host({ remote }: { remote: boolean }) {
    settings = useGuidePreference();
    config = useScreenGuide(bridge, "context", "w1", { isRemote: remote, client: {} } as never, null);
    return null;
  }
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  try {
    Object.defineProperty(globalThis, "window", { value: window, configurable: true });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel",
      mediaDevices: { getUserMedia: () => { throw new Error("Unexpected capture"); } } } });
    await act(async () => { renderer = TestRenderer.create(<Host remote={false}/>); });
    expect(config).toBeUndefined();
    await act(async () => settings.set("text"));
    expect(config).toMatchObject({ workspaceId: "w1", voiceEnabled: false });
    expect(receive).toBeUndefined();
    await act(async () => settings.set("voice"));
    expect(config?.voiceEnabled).toBe(true);
    expect(acquireMicrophone("another-session").ok).toBe(true);
    receive!({ id: "busy", kind: "start" });
    expect(replies.at(-1)).toMatchObject({ kind: "error", id: "busy", busy: true });
    releaseMicrophone("another-session");
    await act(async () => receive!({ id: "denied", kind: "start" }));
    expect(replies.at(-1)).toMatchObject({ kind: "error", id: "denied", busy: false });
    expect(getMicrophoneOwner()).toBeNull();
    await act(async () => renderer!.update(<Host remote/>));
    expect(config).toBeUndefined();
    expect(receive).toBeUndefined();
  } finally {
    releaseMicrophone("another-session");
    await act(async () => renderer?.unmount());
    globals.forEach((key, i) => {
      if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});
