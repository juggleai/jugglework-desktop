import { test, expect } from "bun:test";
import { workshopMode } from "../src/app/lib/workshop-mode";

test("reference and explicit storyboard take priority over visual effects", () => {
  expect(workshopMode("参考 https://example.com/Logo.mp4 制作动画")).toBe("storyboard");
  expect(workshopMode("制作三个分镜，开头有 Logo 动画")).toBe("storyboard");
  expect(workshopMode("20 秒宣传片，片尾 Logo")).toBe("storyboard");
  expect(workshopMode("制作一个 10 秒的科技感 Logo 入场动画，包含粒子聚合和光效")).toBe("animation");
  expect(workshopMode("Animated typography")).toBe("animation");
});
