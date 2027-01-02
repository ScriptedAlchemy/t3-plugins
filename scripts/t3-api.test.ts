import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const warning = "No T3 Code here serves the plugin API";
const nightly = "https://scriptedalchemy.github.io/t3code/t3_api/nightly.json";
let temp: string;
let server: Server;
let api: string;
let status: number;
let body: string;

beforeEach(async () => {
  [status, body] = [200, "{}"];
  temp = mkdtempSync(join(tmpdir(), "t3-api-test-"));
  server = createServer((request, response) => {
    response.writeHead(request.url === "/federation/t3_api/node/mf-manifest.json" ? status : 404).end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api = `${origin}/federation/t3_api`;
  mkdirSync(join(temp, "userdata"));
  writeFileSync(join(temp, "userdata/server-runtime.json"), JSON.stringify({ origin }));
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true });
});

/** Imports t3-api.ts in a new Node process, which cannot download anything. */
function load(T3_API_URL?: string) {
  const script = "console.log((await import(process.argv[1])).apiUrl)";
  const module = pathToFileURL(join(import.meta.dirname, "../t3-api.ts")).href;
  return promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script, module], {
    env: {
      ...process.env,
      T3_API_URL,
      T3CODE_HOME: temp,
      TMPDIR: temp,
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

const fails = (T3_API_URL?: string) =>
  load(T3_API_URL).then(() => expect.unreachable(), (error: { stderr: string }) => error.stderr);

test("uses a running T3 Code that serves the plugin API", async () => {
  const { stdout, stderr } = await load();
  expect(stdout.trim()).toBe(api);
  expect(stderr).not.toContain(warning);
});

test("accepts T3_API_URL with a trailing slash", async () => {
  expect((await load(`${api}/`)).stdout.trim()).toBe(api);
});

test("uses the nightly when T3 Code is too old and answers with its web page", async () => {
  body = "<!doctype html>";
  const stderr = await fails();
  expect(stderr).toContain(warning);
  expect(stderr).toContain(`Cannot download the T3 API at ${nightly}.`);
});

test("uses the nightly when T3 Code has stopped", async () => {
  server.close();
  const stderr = await fails();
  expect(stderr).toContain(warning);
  expect(stderr).toContain(`Cannot download the T3 API at ${nightly}.`);
});

test("does not fall back from T3_API_URL", async () => {
  status = 404;
  const stderr = await fails(api);
  expect(stderr).toContain(`${api} does not serve the T3 API.`);
  expect(stderr).toContain("HTTP 404");
  expect(stderr).not.toContain(warning);
});
