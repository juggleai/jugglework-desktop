import { expect, mock, test } from "bun:test";
import { directoryServices, mediaServices } from "../src/react-app/shell/workshop-services";

test("no grants: neither server nor directory handles reach the workshop", () => {
  const fake = { unrelatedSecretAccess: mock() } as never;
  expect(Object.keys(mediaServices({ id: "workshop-notes", version: "2.0.0" }, fake, "workspace", "session"))).toEqual([]);
  expect(directoryServices({ capabilities: [] }, fake, "root")).toBeNull();
});

test("media facade binds plugin, version, service, workspace and session; preview is read-only", async () => {
  const generate = mock(async () => ({}));
  const previewFile = mock(async () => ({}));
  const jobs = mock(async () => ({}));
  const workshopMedia = mock(() => ({ generate, jobs, preview: previewFile, unrelated: true }));
  const client = { workshopMedia } as never;
  const grant = { id: "workshop-art", version: "2.1.2", capabilities: ["media:art", "media:../unsafe"] };
  const preview = mediaServices(grant, client, "ws");
  expect(Object.keys(preview)).toEqual(["art"]);
  expect(preview.art.generate).toBeUndefined();
  expect(preview.art.jobs).toBeUndefined();
  await preview.art.preview("object.png");
  expect(previewFile).toHaveBeenCalledWith("object.png");
  const api = mediaServices(grant, client, "ws", "session");
  expect(workshopMedia).toHaveBeenCalledWith("ws", grant.id, grant.version, "art");
  expect(Object.hasOwn(api.art, "unrelated")).toBe(false);
  await api.art.jobs!();
  expect(jobs).toHaveBeenCalledWith("session");
  await api.art.generate!({ mode: "paint", sessionId: "other" });
  expect(generate).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledWith({ mode: "paint", sessionId: "session" });
});

test("directory adapter binds root and does not forward secondary options or traversal", async () => {
  const list = mock(async () => ({}));
  const reader = directoryServices({ capabilities: ["directory:list"] }, { file: { list } } as never, "root")!;
  for (const path of ["../outside", "/outside", "dir/.hidden", "a\\b", "D:/x"]) {
    expect(() => reader.file.list({ path })).toThrow("invalid_directory");
  }
  await reader.file.list({ path: "art", directory: "other" });
  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledWith({ path: "art", directory: "root" });
});
