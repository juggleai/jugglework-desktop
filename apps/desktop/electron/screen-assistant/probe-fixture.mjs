/** @typedef {ReturnType<typeof import('./probe.mjs').launchProbe>} Probe */

/** @param {Partial<Probe>} overrides @returns {Probe} */
export function probeFixture(overrides) {
  const unexpected = async () => { throw new Error('Unexpected probe call in test'); };
  return {
    ready: Promise.resolve({}), close() {}, demo: unexpected, swap: unexpected,
    startVision: unexpected, stopVision: unexpected, visionStatus: unexpected,
    checkVision: unexpected, visionImage: unexpected, windows: unexpected, select: unexpected,
    catalog: async () => ({ installed: ["calculator", "clock", "fonts"] }),
    activateApp: unexpected, cancelSwitch: unexpected, calculatorFocus: unexpected, boundFocus: unexpected, inspect: unexpected,
    calculatorReading: unexpected, prepare: unexpected, commit: unexpected, scan: unexpected,
    mark: unexpected, clear: unexpected, bind: unexpected, observe: unexpected, release: unexpected,
    ...overrides,
  };
}
