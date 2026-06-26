// Keeps the Node server process alive even if a background task (such as our
// `after()` meeting processing, which makes outbound HTTP calls) produces an
// unhandled promise rejection or a stray socket error. Without this, Node's
// default behaviour is to terminate the whole process (exit code 1), which
// would leave any in-flight meeting stuck on "processing" forever.
//
// Installed once per process via a global flag.
const g = globalThis as unknown as { __meetingAiGuardInstalled?: boolean };

if (!g.__meetingAiGuardInstalled) {
  g.__meetingAiGuardInstalled = true;

  process.on("unhandledRejection", (reason) => {
    console.error("[runtime-guard] Unhandled promise rejection:", reason);
  });

  process.on("uncaughtException", (err) => {
    console.error("[runtime-guard] Uncaught exception:", err);
  });
}

export {};
