import { expect, mock, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

type State = { available: boolean; active: boolean };
const available = { available: true, active: false };
let readState: () => Promise<State>;
let nativeActive = false;
let collabActive = false;
let finishPrepare: () => void;
let prepared = Promise.resolve();
let poll: () => void;
let closes = 0;
const desktop = await import("../src/app/lib/desktop");
mock.module("../src/app/lib/desktop", () => ({
  ...desktop,
  readMeetingAnnotationState: () => readState(),
  openMeetingAnnotation: async () => { nativeActive = true; },
  closeMeetingAnnotation: async () => { nativeActive = false; closes++; },
}));
mock.module("../src/react-app/domains/meeting/collaboration/meeting-annotation-collab", () => ({
  meetingAnnotationCollab: {
    prepare: async () => { await prepared; return collabActive; },
    attachCanvas: async () => {},
    close: () => { collabActive = false; },
    active: () => collabActive,
  },
}));
const { useMeetingAnnotation } = await import("../src/react-app/domains/meeting/use-meeting-annotation");

async function fixture(run: (annotation: () => ReturnType<typeof useMeetingAnnotation>) => Promise<void>) {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const savedAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __JUGGLEWORK_ELECTRON__: { invokeDesktop() {} } } });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
  const savedInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  globalThis.setInterval = ((callback: () => void) => { poll = callback; return 0; }) as typeof setInterval;
  globalThis.clearInterval = (() => {}) as typeof clearInterval;
  nativeActive = collabActive = false;
  closes = 0;
  prepared = new Promise<void>(resolve => { finishPrepare = resolve; });
  readState = async () => ({ ...available, active: nativeActive });
  const share = {} as MediaStream;
  let value!: ReturnType<typeof useMeetingAnnotation>;
  function Probe() { value = useMeetingAnnotation(share, error => { throw new Error(error); }); return null; }
  let root: ReactTestRenderer | undefined;
  try {
    await act(async () => { root = create(<Probe />); });
    await run(() => value);
  } finally {
    await act(async () => { root?.unmount(); finishPrepare(); });
    globalThis.setInterval = savedInterval;
    globalThis.clearInterval = savedClearInterval;
    for (const [key, saved] of [["window", savedWindow], ["IS_REACT_ACT_ENVIRONMENT", savedAct]] as const) {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("single-user annotation can be closed before Canvas collaboration finishes preparing", async () => {
  await fixture(async annotation => {
    await act(async () => { annotation().toggle(); });
    expect(nativeActive).toBe(true);
    expect(annotation().active).toBe(true);
    await act(async () => { annotation().toggle(); });
    expect(closes).toBe(1);
    expect(annotation().active).toBe(false);
    await act(async () => { finishPrepare(); });
    expect(annotation().active).toBe(false);
  });
});

test("a pre-open inactive poll cannot roll back active annotation or close collaboration", async () => {
  await fixture(async annotation => {
    let release!: (state: State) => void;
    const normalRead = readState;
    readState = () => { readState = normalRead; return new Promise(resolve => { release = resolve; }); };
    await act(async () => { poll(); });
    await act(async () => { annotation().toggle(); });
    await act(async () => { collabActive = true; finishPrepare(); });
    expect(annotation().active).toBe(true);
    await act(async () => { release(available); });
    expect(annotation().active).toBe(true);
    expect(collabActive).toBe(true);
  });
});
