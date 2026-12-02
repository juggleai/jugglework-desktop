export function createMeetingAnnotationRouter({ legacy, semantic }) {
  const selected = event => semantic.state(event).selected === true;
  return {
    state(event) {
      const state = semantic.state(event);
      return state.selected ? state : legacy.state(event);
    },
    open(event, expectedSpace) {
      if (selected(event)) return semantic.open(event, expectedSpace);
      if (expectedSpace) throw new Error('共享来源已改变，请重新开启标注');
      return legacy.open(event);
    },
    async close(event, input) {
      const closing = semantic.close(event, input);
      // Clear both backends' share state before waiting for native disposal.
      await Promise.all([closing, legacy.close(event, input)]);
    },
    windowShareReady(event, input) {
      semantic.windowShareReady(event, input);
      if (!isSemanticOnlyReady(input) && !selected(event)) legacy.windowShareReady(event, input);
    },
    writeSemantic: (event, input) => semantic.write(event, input),
    // Collaborative whole-screen / macOS window annotation lives on the legacy canvas.
    collabStart: (event, expectedSpace) => legacy.collabStart(event, expectedSpace),
    collabScene: (event, input) => legacy.collabScene(event, input),
  };
}

const isSemanticOnlyReady = input => input.resizeAnnotationId !== undefined || (input.ready === false && input.reason === 'compositor-failed');

export function reportMeetingWindowShareReady(event, input, annotation, picker) {
  if (!input) return;
  annotation.windowShareReady(event, input);
  if (!isSemanticOnlyReady(input)) picker.windowShareReady(event, input);
}
