import { ApiError } from "../errors.js";
import { openReferenceUrl } from "../motion-reference/ingest-url.js";
import { MAX_REFERENCE_BYTES, readReferenceJson, referenceOwner, referenceTooLarge, type ReferenceJobs } from "../motion-reference/jobs.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

function contentType(request: Request) {
  return request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function registerMotionReferenceRoutes(routes: Route[], jobs: ReferenceJobs, ensureWritable: (config: RequestContext["config"]) => void) {
  const writableOwner = (ctx: RequestContext) => {
    const owner = referenceOwner(ctx);
    ensureWritable(ctx.config);
    return owner;
  };
  addRoute(routes, "POST", "/motion-reference", "host", async ctx => {
    const owner = writableOwner(ctx);
    const { request } = ctx;
    switch (contentType(request)) {
      case "application/octet-stream": {
        const stream = request.body;
        if (!stream) throw new ApiError(400, "invalid_payload", "需要 MP4 文件内容");
        if (Number(request.headers.get("content-length")) > MAX_REFERENCE_BYTES) throw referenceTooLarge();
        const { id, ingested } = jobs.start(owner, () => stream, request.signal);
        // Finish consuming the body before replying so HTTP clients cannot
        // discard the remainder of an upload on an early successful response.
        await ingested;
        return json({ id }, 202);
      }
      case "application/json": {
        const input = await readReferenceJson(request);
        if (Object.keys(input).length !== 1 || typeof input.url !== "string" || !input.url.trim() || input.url.length > 4096) {
          throw new ApiError(400, "invalid_payload", "需要 HTTPS MP4 直链");
        }
        const url = input.url.trim();
        const { id } = jobs.start(owner, signal => openReferenceUrl(url, signal));
        return json({ id }, 202);
      }
      default:
        throw new ApiError(415, "unsupported_media_type", "需要 application/octet-stream 或 application/json");
    }
  });

  addRoute(routes, "GET", "/motion-reference", "host", async ctx => json({ jobs: jobs.list(referenceOwner(ctx)) }));
  addRoute(routes, "GET", "/motion-reference/:id", "host", async ctx => json(jobs.get(referenceOwner(ctx), ctx.params.id)));
  addRoute(routes, "DELETE", "/motion-reference/:id", "host", async ctx => {
    await jobs.cancel(writableOwner(ctx), ctx.params.id);
    return json(jobs.get(referenceOwner(ctx), ctx.params.id));
  });
  addRoute(routes, "POST", "/motion-reference/:id/cuts", "host", async ctx => {
    const owner = writableOwner(ctx);
    if (contentType(ctx.request) !== "application/json") throw new ApiError(415, "unsupported_media_type", "需要 application/json");
    const { revision, cuts } = await readReferenceJson(ctx.request);
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 || !Array.isArray(cuts)) {
      throw new ApiError(400, "invalid_payload", "需要 revision 和 cuts");
    }
    return json(jobs.updateCuts(owner, ctx.params.id, revision, cuts));
  });
  addRoute(routes, "GET", "/motion-reference/:id/media", "host", async ctx =>
    jobs.media(referenceOwner(ctx), ctx.params.id, ctx.url.searchParams.get("name"), ctx.request.signal));
}
