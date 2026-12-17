import { createProjectStore, gameErrorCode } from "./projectStore.mjs";

/**
 * Two transports share one queue:
 * - Electron utilityProcess delivers `parentPort` messages.
 * - The agent tool bridge spawns this file as a child and speaks JSON lines on
 *   stdin/stdout, one `{ id, input }` per line and one `{ id, result | error }`
 *   per line back.
 */
const store = createProjectStore(process.argv[2]);
const handle = await store;
let queue = Promise.resolve();

function settle(message, reply) {
  queue = queue.then(async () => {
    try {
      reply({ id: message?.id, result: await handle(message?.input) });
    } catch (error) {
      // The code is the contract with renderers and tools; the issues list explains a refusal.
      reply({
        id: message?.id,
        error: error.message,
        code: error.code ?? gameErrorCode(error.message),
        ...(Array.isArray(error.issues) ? { issues: error.issues.slice(0, 20) } : {}),
      });
    }
  });
}

if (process.parentPort) {
  process.parentPort.on("message", ({ data }) => settle(data, message => process.parentPort.postMessage(message)));
} else {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", chunk => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
        const verified = message?.input?.verifiedTemplate;
        if (verified && Array.isArray(verified.files)) {
          verified.files = verified.files.map(file => typeof file?.base64 === 'string'
            ? {name:file.name, data:Buffer.from(file.base64,'base64')} : file);
        }
      } catch { continue; }
      settle(message, reply => process.stdout.write(JSON.stringify(reply) + "\n"));
    }
  });
  // Answer everything already accepted, then exit so an idle bridge can be reaped.
  let ending = false;
  const finish = () => {
    if (ending) return;
    ending = true;
    queue = queue.then(() => process.exit(0));
  };
  process.stdin.on("end", finish);
  process.stdin.on("close", finish);
}
