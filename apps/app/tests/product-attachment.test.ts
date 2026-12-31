import { test, expect } from "bun:test";
import {
  attachProductFile,
  displayProductInput,
  readProductFile,
} from "../src/react-app/domains/session/surface/product-attachment";

test("UTF-8 file contents are included verbatim with an explicit label and a bounded prompt", async () => {
  const file = await readProductFile(new File(["你好\nworld"], "demo.md"));
  expect(attachProductFile("read", file)).toBe('read\n\n--- UTF-8 文件 "demo.md" ---\n你好\nworld');
  expect(() => attachProductFile("界".repeat(67000), file)).toThrow();
  await expect(readProductFile(new File(["\0"], "demo.md"))).rejects.toThrow();
  await expect(readProductFile(new File(["anything"], "demo.pdf"))).rejects.toThrow();
});
test("history replaces inline JPEG data with the original filename", () => {
  expect(
    displayProductInput(
      attachProductFile("identify", { name: "x.png", image: "data:image/jpeg;base64,/9j/AA==" }),
    ),
  ).toBe("identify\n[图片 · x.png]");
  expect(displayProductInput("literal\n[jw-image-v1]")).toBe("literal\n[jw-image-v1]");
});
