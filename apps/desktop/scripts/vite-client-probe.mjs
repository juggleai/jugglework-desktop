/** Recognize transformed Vite clients as well as older clients with inline HMR code. */
export function isViteClient(contentType, body) {
  if (!/^(?:text|application)\/(?:javascript|ecmascript)\b/i.test(contentType ?? "")) return false;
  return body.includes("@vite/client") || body.includes("import.meta.hot") ||
    (body.includes("createHotContext") && body.includes("vite:beforeUpdate"));
}
