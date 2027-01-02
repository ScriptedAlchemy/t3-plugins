import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { localApi } from "../local-api.ts";

const site = "https://scriptedalchemy.github.io/t3code/t3_api";
const release = {
  "node/mf-manifest.json": "node manifest",
  "node/chunks/a.js": "node\nchunk\n",
  "web/mf-manifest.json": "web manifest",
  "web/@mf-types.zip": "web types",
  "web/@mf-types.d.ts": "web type entry",
};
const quick = { retryDelay: 10, timeout: 20_000 };
const saved = { ...process.env };
let temp: string;
let downloads: string;
let commit: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "local-api-test-"));
  downloads = join(temp, "downloads");
  const repo = join(temp, "repo");
  mkdirSync(downloads);
  const files = {
    ...Object.fromEntries(Object.entries(release).map(([path, text]) => [`t3_api/v1/${path}`, text])),
    "t3_api/v1/web/remoteEntry.js": "not downloaded",
    "t3_api/nightly.json": JSON.stringify({ url: `${site}/v1` }),
    "t3_api/empty.json": JSON.stringify({ url: "https://example.com/t3_api/v1" }),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const run = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  run("init", "--quiet", "--initial-branch=gh-pages");
  run("config", "uploadpack.allowFilter", "true");
  run("config", "uploadpack.allowAnySHA1InWant", "true");
  run("add", ".");
  run("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "release");
  commit = run("rev-parse", "HEAD").trim();
  // The default of Git for Windows, which must not change the files.
  const config = join(temp, "gitconfig");
  writeFileSync(config, "[core]\n\tautocrlf = true\n");
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: config,
    TMPDIR: downloads,
    // Nothing but the fixture can be reached.
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(repo).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/ScriptedAlchemy/t3code.git",
  });
});

afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  rmSync(temp, { recursive: true, force: true });
});

/** Runs `script` in place of the server side of each transfer. `$n` counts the transfers. */
function transfer(script: string) {
  const file = join(temp, "upload-pack");
  const log = join(temp, "transfers");
  writeFileSync(log, "");
  writeFileSync(
    file,
    `#!/bin/sh\necho $$ >> '${log}'\nn=$(($(wc -l < '${log}')))\n${script}\nexec git-upload-pack "$@"\n`,
  );
  chmodSync(file, 0o755);
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_1: "remote.origin.uploadpack",
    GIT_CONFIG_VALUE_1: file,
  });
  return () => (readFileSync(log, "utf8").match(/\d+/g) ?? []).map(Number);
}

async function serves(url: string) {
  const api = await localApi(url, quick);
  expect(api).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  for (const [path, text] of Object.entries(release))
    expect(await (await fetch(`${api}/${path}`)).text()).toBe(text);
  for (const path of ["web/remoteEntry.js", "unknown"])
    expect((await fetch(`${api}/${path}`)).status).toBe(404);
  expect(readdirSync(downloads)).toEqual([]);
}

test("serves a commit URL", async () => {
  await serves(`https://raw.githubusercontent.com/ScriptedAlchemy/t3code/${commit}/t3_api/v1`);
});

test("resolves nightly.json through gh-pages", async () => {
  await serves(`${site}/nightly.json`);
});

test("returns other URLs unchanged", async () => {
  for (const url of ["http://localhost:3000/federation/t3_api/", "https://example.com/t3_api/v1/"])
    expect(await localApi(url, quick)).toBe(url);
});

for (const [path, message] of [
  ["empty.json", "t3_api/empty.json does not name a T3 API release."],
  ["v9", "t3_api/v9 is not a published T3 API."],
] as const) {
  test(`does not retry ${path}, which has no release`, async () => {
    const transfers = transfer("");
    await localApi(`${site}/nightly.json`, quick);
    const once = transfers().length;
    writeFileSync(join(temp, "transfers"), "");
    await expect(localApi(`${site}/${path}`, quick)).rejects.toThrow(message);
    // A successful download also checks out the release, so one failed attempt needs fewer transfers.
    expect(transfers().length).toBeLessThan(once);
    expect(readdirSync(downloads)).toEqual([]);
  });
}

for (const [command, failing] of [["fetch", 1], ["checkout", 2]] as const) {
  test(`recovers from a brief failure of ${command}`, async () => {
    const transfers = transfer(`[ $n -eq ${failing} ] && exit 1`);
    await serves(`${site}/v1`);
    expect(transfers().length).toBeGreaterThan(failing);
  });
}

test("stops after 3 attempts", async () => {
  const transfers = transfer("exit 1");
  const error: Error = await localApi(`${site}/v1`, quick).catch((thrown) => thrown);
  expect(error.message).toBe(`Cannot download the T3 API at ${site}/v1.`);
  expect((error.cause as Error).message).toMatch(/Command failed: git .* fetch /);
  expect(transfers()).toHaveLength(3);
  expect(readdirSync(downloads)).toEqual([]);
});

test("times out when Git hangs", async () => {
  const transfers = transfer("exec sleep 60");
  try {
    // No attempt can succeed. On a busy machine an earlier command can also run out of time, so don't count transfers.
    const error: Error = await localApi(`${site}/v1`, { retryDelay: 10, timeout: 1000 }).catch((thrown) => thrown);
    expect(error.message).toBe(`Cannot download the T3 API at ${site}/v1.`);
    expect(error.cause).toMatchObject({ killed: true, signal: "SIGKILL" });
    expect(readdirSync(downloads)).toEqual([]);
  } finally {
    // The killed Git leaves its transfer running.
    for (const pid of transfers())
      try {
        process.kill(pid);
      } catch {} // It has already ended.
  }
});
