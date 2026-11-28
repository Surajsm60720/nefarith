import { spawn } from "node:child_process";

const server = spawn(
  process.execPath,
  ["node_modules/tsx/dist/cli.mjs", "watch", "src/server/index.ts"],
  { stdio: "inherit" },
);
const web = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5173"],
  { stdio: "inherit" },
);

function stop(code = 0) {
  server.kill("SIGTERM");
  web.kill("SIGTERM");
  process.exit(code);
}

for (const child of [server, web]) {
  child.on("exit", (code, signal) => {
    if (signal) return;
    if (code && code !== 0) stop(code);
  });
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
