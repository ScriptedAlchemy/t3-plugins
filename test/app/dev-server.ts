// Starts a T3 Code dev server from a checkout, with its own home folder and this checkout's plugins in it.
// Usage: node test/app/dev-server.ts <T3 Code checkout> <new home folder> [plugin...]
// It prints the pairing address and runs until Ctrl-C. The home folder stays, for a look afterwards.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const [checkout, folder, ...plugins] = process.argv.slice(2);
if (!checkout || !folder)
  throw Error("Usage: dev-server.ts <T3 Code checkout> <new home folder> [plugin...]");
const t3 = await realpath(checkout);
await mkdir(folder, { recursive: true });
const home = await realpath(folder);
const own = join(homedir(), ".t3");
if (!relative(own, home).startsWith("..")) throw Error(`${home} belongs to your own T3 Code.`);
if ((await readdir(home)).length) throw Error(`${home} is not empty.`);

const run = promisify(execFile);
const big = { maxBuffer: 1 << 26 };
// Nothing of a T3 Code that runs around this may leak into the new one.
const env: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(T3CODE_|T3_|VITE_)/.test(name)),
);

console.log("Building the plugin API of this T3 Code…");
await run(process.execPath, ["scripts/t3-api/build.ts"], { cwd: t3, env, ...big });
const api = join(t3, "apps/server/dist/client/federation/t3_api");
const server = createServer(async (request, response) => {
  const file = join(api, new URL(request.url ?? "/", "http://localhost").pathname);
  const body = file.startsWith(api) ? await readFile(file).catch(() => undefined) : undefined;
  response.writeHead(body ? 200 : 404).end(body);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");

const work = await mkdtemp(join(tmpdir(), "foreman-dev-"));
try {
  const bin = join(work, "t3");
  await writeFile(bin, `#!/bin/sh\nexec "${process.execPath}" "${t3}/apps/server/src/bin.ts" "$@"\n`);
  await chmod(bin, 0o755);
  const names = plugins.length ? plugins : ["foreman"];
  console.log(`Building ${names.join(", ")} against it…`);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const out = join(work, "out");
  await run(process.execPath, ["scripts/build.ts", out, ...names], {
    cwd: resolve(import.meta.dirname, "../.."),
    env: { ...env, T3_API_URL: url, T3_BIN: bin },
    ...big,
  });
  const registry: { plugins: { pluginId: string; url: string; sha256: string }[] } = JSON.parse(
    await readFile(join(out, "registry.json"), "utf8"),
  );
  for (const { pluginId, url, sha256 } of registry.plugins) {
    const source = dirname(join(out, url));
    const enable = ["plugins", "feature", "enable", source, "--manifest-sha256", sha256];
    await run(bin, [...enable, "--base-dir", home], { cwd: home, env, ...big });
    console.log(`Installed ${pluginId}`);
  }
} finally {
  server.close();
  await rm(work, { recursive: true, force: true });
}

console.log(`Starting T3 Code in ${home}. It prints the pairing address once it serves.`);
const dev = spawn("pnpm", ["run", "dev", "--home-dir", home, "--no-seed"], {
  cwd: t3,
  env,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => dev.kill(signal));
const [code] = await once(dev, "exit");
process.exitCode = code ?? 0;
