import { expect, test, mock } from "bun:test";
import { dispatchDenSessionClearing } from "../src/app/lib/den-session-events";
import { duringManagedProviderSwitch, managedProviderConfirmationCurrent, managedProviderEpoch, subscribeManagedProviderSwitchSettled } from "../src/app/lib/managed-provider-scope";

test("dual org switches await V2 fence; only Den clearing revokes the login", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const invokeDesktop = mock(() => { throw new Error("unexpected v1"); });
  const order: string[] = [];
  const signOut = mock(async () => { throw new Error("offline"); });
  const fence = mock(async () => { await Promise.resolve(); order.push("fenced"); });
  const bridge = { invoke: mock(), onRevoked: mock(), fence, signOut };
  const target = Object.assign(new EventTarget(), { __JUGGLEWORK_ELECTRON__: { invokeDesktop }, __JUGGLEWORK_V2_MAIN_WINDOW__: bridge });
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  try {
    await duringManagedProviderSwitch(async () => { order.push("switch"); });
    expect(order).toEqual(["fenced", "switch"]);
    expect(fence.mock.calls).toEqual([[]]);
    expect(signOut).not.toHaveBeenCalled();
    fence.mockRejectedValueOnce(new Error("refused"));
    await expect(duringManagedProviderSwitch(async () => order.push("unsafe"))).rejects.toThrow("refused");
    expect(order).not.toContain("unsafe");
    dispatchDenSessionClearing({ baseUrl: "https://fixture.invalid", organizationId: "old" });
    expect(signOut.mock.calls).toEqual([[]]);
    expect(invokeDesktop).not.toHaveBeenCalled();
    Reflect.deleteProperty(target, "__JUGGLEWORK_ELECTRON__");
    dispatchDenSessionClearing({ baseUrl: "https://fixture.invalid", organizationId: "other" });
    expect(signOut).toHaveBeenCalledTimes(1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("overlapping switches invalidate an older confirmation and resume sync only after the last switch settles", async () => {
  const epoch = managedProviderEpoch();
  const order: string[] = [];
  const unsubscribe = subscribeManagedProviderSwitchSettled(() => order.push("sync"));
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  try {
    const first = duringManagedProviderSwitch(async () => {
      order.push("first");
      await held;
      throw new Error("uncertain switch response");
    });
    const second = duringManagedProviderSwitch(async () => {
      expect(managedProviderConfirmationCurrent(managedProviderEpoch())).toBe(false);
      order.push("second");
    });
    expect(managedProviderConfirmationCurrent(epoch)).toBe(false);
    release();
    await expect(first).rejects.toThrow("uncertain switch response");
    await second;
    expect(order).toEqual(["first", "second", "sync"]);
    expect(managedProviderConfirmationCurrent(managedProviderEpoch())).toBe(true);
  } finally {
    unsubscribe();
  }
});
