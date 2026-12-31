// Keep the original admission fingerprint stable across worker restarts. The
// private relay converts this inline image into a multimodal user message.
export type ProductAttachment = { name: string; image?: string; text?: string };
const marker = "\n[jw-image-v1]";

export function attachProductFile(text: string, file?: ProductAttachment) {
  if (!file) return text;
  const title = JSON.stringify(file.name);
  const value = file.image
    ? text + marker + JSON.stringify({ name: file.name, image: file.image })
    : text + "\n\n--- UTF-8 文件 " + title + " ---\n" + file.text;
  if (new TextEncoder().encode(value).length > 200000)
    throw new Error("附件与正文合计超过 200 KB，请缩短正文或更换附件。");
  return value;
}

export function displayProductInput(text: string) {
  const index = text.lastIndexOf(marker);
  if (index < 0) return text;
  try {
    const file = JSON.parse(text.slice(index + marker.length));
    if (
      typeof file?.name === "string" &&
      typeof file.image === "string" &&
      file.image.startsWith("data:image/jpeg;base64,")
    )
      return text.slice(0, index) + "\n[图片 · " + file.name + "]";
  } catch {
    /* A literal marker is ordinary text. */
  }
  return text;
}

export async function readProductFile(file: File): Promise<ProductAttachment> {
  const name = file.name.slice(0, 200);
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) {
    if (file.size > 12 * 1024 * 1024) throw new Error("图片不能超过 12 MB。");
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      for (const size of [1280, 960, 720, 512, 384]) {
        const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d")!;
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const image = canvas.toDataURL("image/jpeg", 0.82);
        if (image.length <= 165000) return { name, image };
      }
    } finally {
      bitmap.close();
    }
    throw new Error("图片过大，无法生成预览。");
  }
  if (file.size > 190000 || !/\.(txt|md|csv|json|ts|tsx|js|py|log|yaml|yml|xml|html|css)$/i.test(name))
    throw new Error("请选择 190 KB 以内的 UTF-8 文本或 PNG、JPEG、WebP 图片。");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  if (text.includes("\0")) throw new Error("不支持二进制文件。");
  return { name, text };
}
