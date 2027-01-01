import { expect, test } from "bun:test";
import { canUseLocalSample } from "../src/react-app/shell/workshop-access";

test("本机 Dev 示例同样要求工坊已安装、已启用且获准使用", () => {
  const local = new URL("http://localhost:5173/");
  expect(canUseLocalSample(true, true, true, local)).toBe(true);
  expect(canUseLocalSample(true, true, true, new URL("http://127.0.0.1:5173/"))).toBe(true);
  expect(canUseLocalSample(true, true, true, new URL("https://[::1]/"))).toBe(true);
  expect(canUseLocalSample(true, true, true)).toBe(false);
  expect(canUseLocalSample(false, true, true, local)).toBe(false);
  expect(canUseLocalSample(true, false, true, local)).toBe(false);
  expect(canUseLocalSample(true, true, false, local)).toBe(false);
  for (const url of ["file:///app/index.html", "https://localhost.example.org", "http://192.168.0.1"]) {
    expect(canUseLocalSample(true, true, true, new URL(url))).toBe(false);
  }
});
