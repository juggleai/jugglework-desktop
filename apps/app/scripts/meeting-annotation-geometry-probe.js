// One-shot, read-only DevTools expression for a test meeting, not app runtime code.
// Does not read media pixels, stroke contents, URLs, logs, or storage.
(() => {
  const bounds = element => {
    if (!element) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const fit = (box, frame) => {
    if (!box || !box.width || !box.height || !frame.width || !frame.height) return null;
    const scale = Math.min(box.width / frame.width, box.height / frame.height);
    const width = frame.width * scale, height = frame.height * scale;
    return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
  };
  const landmarks = [0.25, 0.75];
  const viewport = { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio };
  const layer = document.querySelector(".share-stage .annotation-stage");
  const video = layer?.parentElement?.querySelector("video");
  if (layer && video) {
    const frame = { width: video.videoWidth, height: video.videoHeight };
    const videoBox = bounds(video), layerBox = bounds(layer);
    const { objectFit, objectPosition, transform } = getComputedStyle(video);
    const inputPicture = fit(layerBox, frame);
    // Do not claim this approximation is the visible picture for a different fit or position.
    const picture = objectFit === "contain" && objectPosition === "50% 50%" && transform === "none" ? fit(videoBox, frame) : null;
    const group = layer.querySelector("svg.annotation-stage-preview > g");
    const matrix = group?.getScreenCTM();
    const local = group?.transform?.baseVal;
    const scale = local && local.numberOfItems === 2 ? local.getItem(1) : null;
    // The stage's <g> is translate(...) scale(...). Undo its local scale to recover
    // source units rather than assuming the declared source size equals decoded pixels.
    const previewLandmarks = inputPicture && matrix && scale?.type === 3 && scale.matrix.a > 0 && scale.matrix.d > 0
      ? landmarks.map(v => ({ v, y: matrix.b * (inputPicture.width / scale.matrix.a / 2) +
          matrix.d * (v * inputPicture.height / scale.matrix.d) + matrix.f })) : null;
    return { role: "viewer", viewport, frame, video: videoBox, layer: layerBox, objectFit, objectPosition, transform,
      picture, inputPicture, pictureLandmarks: picture && landmarks.map(v => ({ v, y: picture.y + picture.height * v })),
      previewMatrix: matrix && { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f }, previewLandmarks };
  }
  const stage = document.querySelector(".annotation-canvas .konvajs-content");
  if (stage) {
    const { width, height, availWidth, availHeight } = window.screen;
    return { role: "sharer-canvas", viewport, display: { width, height, availWidth, availHeight },
      origin: { x: window.screenX, y: window.screenY }, stage: bounds(stage) };
  }
  return { error: "annotation-surface-not-found" };
})()
