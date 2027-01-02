// The trial has no workspace documents, task runtime or authenticated services
// to start or drain. The full desktop keeps its own startup and quit fences.
if (process.argv.includes("--workspace")) await import("../main.mjs");
else await import("./p16-host.mjs");
