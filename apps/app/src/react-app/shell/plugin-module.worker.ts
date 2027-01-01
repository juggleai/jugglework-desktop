// Same-origin bootstrap for Chromium's worker-src 'self'. No parser is bundled.
self.onmessage = async (event: MessageEvent<string>) => {
  self.onmessage = null;
  try {
    if (!/^jw-workshop:\/\/(?:juggle3d|workshop-[a-z][a-z0-9-]{0,47})\/[0-9a-f-]{36}\/parser\.mjs$/.test(event.data)) throw Error();
    await import(/* @vite-ignore */ event.data);
    self.postMessage(true);
  } catch { self.postMessage(false); }
};
export {};
