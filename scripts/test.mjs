// Runs the plugin tests against the t3_api build in out/, or the one at T3_API_URL.
// Usage: node scripts/test.mjs [Rstest arguments]
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, normalize, resolve } from "node:path";
import { stagePlugins } from "./stage.mjs";

const root = resolve(import.meta.dirname, "..");
const env = { ...process.env, T3_ROOT: resolve(process.env.T3_ROOT ?? join(root, "t3code")) };
await stagePlugins(env.T3_ROOT);
let server;
if (!env.T3_API_URL) {
  const directory = join(root, "out/t3-api/node");
  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    try {
      response.end(await readFile(join(directory, normalize(pathname))));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  env.T3_API_URL = `http://127.0.0.1:${server.address().port}/mf-manifest.json`;
}
const rstest = spawn(join(root, "node_modules/.bin/rstest"), ["run", ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
});
rstest.on("exit", (code) => {
  server?.close();
  process.exitCode = code ?? 1;
});
