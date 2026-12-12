/**
 * Cover art is a crop, not a screenshot: a game is played at whatever size the window happens to
 * be, while a storefront wants one exact ratio. Keeping the geometry pure means the awkward part
 * — which pixels survive — is decided by tests instead of by an eyeball.
 */

const limits = {
  minSide: 240,
  maxSide: 2160,
  /** Ratio drift allowed before a request is refused. 1% is under a pixel at storefront sizes. */
  tolerance: 0.01,
};

const ratios = { landscape: 16 / 9, portrait: 9 / 16 };

function invalid(message) {
  const error = new Error(message);
  error.code = "GAME_COVER_INVALID";
  return error;
}

/**
 * A cover request is an orientation plus an optional exact size. The default sizes are the ones a
 * storefront actually asks for, so the common case needs no numbers at all.
 */
export function normalizeCover(input) {
  if (input != null && (typeof input !== "object" || Array.isArray(input))) throw invalid("封面参数必须是一个对象");
  const raw = input ?? {};
  const orientation = raw.orientation ?? "landscape";
  if (!Object.hasOwn(ratios, orientation)) throw invalid("orientation 只能是 landscape 或 portrait，收到：" + String(orientation).slice(0, 24));
  const ratio = ratios[orientation];
  const fallback = orientation === "landscape" ? { width: 1280, height: 720 } : { width: 720, height: 1280 };
  const width = raw.width ?? fallback.width;
  const height = raw.height ?? fallback.height;
  for (const [name, value] of [["width", width], ["height", height]]) {
    if (!Number.isInteger(value)) throw invalid(name + " 必须是整数，收到：" + String(value).slice(0, 24));
    if (value < limits.minSide || value > limits.maxSide) {
      throw invalid(name + " 必须在 " + limits.minSide + " 到 " + limits.maxSide + " 之间，收到：" + value);
    }
  }
  if (Math.abs(width / height - ratio) / ratio > limits.tolerance) {
    throw invalid("尺寸 " + width + "×" + height + " 不是 " + orientation + " 比例的封面（要求约 " + ratio.toFixed(3) + "，实际 " + (width / height).toFixed(3) + "）");
  }
  return { orientation, ratio, width, height, format: "png" };
}

/**
 * Centre-crop geometry: the largest box of the requested ratio that fits inside the source, so a
 * cover never stretches and never letterboxes. Both crops are inclusive-exclusive rectangles in
 * device pixels, which is what `capturePage` takes.
 */
export function coverCrop(source, plan) {
  if (!plan || !Number.isInteger(plan.width) || !Number.isInteger(plan.height)) throw invalid("封面计划缺少尺寸");
  if (!Number.isFinite(plan.ratio) || plan.ratio <= 0) throw invalid("封面计划缺少比例");
  const width = Math.floor(source?.width ?? 0);
  const height = Math.floor(source?.height ?? 0);
  if (width < limits.minSide || height < limits.minSide) {
    throw invalid("可截取区域太小，至少需要 " + limits.minSide + " 像素：" + width + "×" + height);
  }
  let cropWidth = width;
  let cropHeight = Math.round(width / plan.ratio);
  if (cropHeight > height) {
    cropHeight = height;
    cropWidth = Math.round(height * plan.ratio);
  }
  if (cropWidth < limits.minSide || cropHeight < limits.minSide) {
    throw invalid("按 " + plan.orientation + " 比例裁切后可截取区域太小：" + cropWidth + "×" + cropHeight);
  }
  return {
    x: Math.floor((width - cropWidth) / 2),
    y: Math.floor((height - cropHeight) / 2),
    width: cropWidth,
    height: cropHeight,
  };
}

export { limits as coverLimits, ratios as coverRatios };
