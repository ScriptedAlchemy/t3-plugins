import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fetchCompanion } from "./companion.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const variant = (platform: string, architecture: string) => {
  const engine = `engine for ${platform}`;
  const inventory = JSON.stringify({ files: [{ path: "node/engine.mjs", sha256: sha256(engine) }] });
  return { platform, architecture, engine, inventory, inventorySha256: sha256(inventory) };
};
const mac = variant("darwin", "arm64");
const linux = variant("linux", "x64");
const manifest = JSON.stringify({
  variants: [mac, linux].map(({ platform, architecture, inventorySha256 }) => ({
    platform, architecture, inventorySha256, release: { pluginId: "test/plugin", releaseId: "test-v1.0.0" },
  })),
});
const npm = {
  packages: { "darwin-arm64": "@test/mac", "linux-x64": "@test/linux" },
  version: "1.0.0",
  sha256: sha256(manifest),
};

const realFetch = globalThis.fetch;
let temp: string;
let stage: string;
let served: Map<string, Buffer>;

/** Serves a package as npm does, with an integrity that matches its bytes. */
function serve(name: string, { inventorySha256, inventory, engine }: typeof mac) {
  const work = mkdtempSync(join(temp, "pack-"));
  const directory = `package/plugin-artifacts/installed/${inventorySha256}`;
  const files = {
    "package/federation-artifacts.json": manifest,
    [`${directory}/inventory.json`]: inventory,
    [`${directory}/files/node/engine.mjs`]: engine,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  execFileSync("tar", ["-czf", "out.tgz", "package"], { cwd: work });
  const archive = readFileSync(join(work, "out.tgz"));
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  const base = `https://registry.npmjs.org/@test/${name}`;
  served.set(`${base}/1.0.0`, Buffer.from(JSON.stringify({ dist: { integrity } })));
  served.set(`${base}/-/${name}-1.0.0.tgz`, archive);
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "companion-"));
  stage = join(temp, "stage");
  mkdirSync(stage);
  served = new Map();
  serve("mac", mac);
  serve("linux", linux);
  globalThis.fetch = async (url) => {
    const body = served.get(String(url));
    return new Response(body && new Uint8Array(body), { status: body ? 200 : 404 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(temp, { recursive: true });
});

test("joins the packages of a companion", async () => {
  const { archives } = await fetchCompanion(npm, stage, temp);
  expect(archives).toEqual({
    "darwin-arm64": "https://registry.npmjs.org/@test/mac/-/mac-1.0.0.tgz",
    "linux-x64": "https://registry.npmjs.org/@test/linux/-/linux-1.0.0.tgz",
  });
  expect(readFileSync(join(stage, "federation-artifacts.json"), "utf8")).toBe(manifest);
  for (const { inventorySha256, engine } of [mac, linux])
    expect(
      readFileSync(join(stage, "plugin-artifacts/installed", inventorySha256, "files/node/engine.mjs"), "utf8"),
    ).toBe(engine);
});

test("refuses packages that hold another release", async () => {
  for (const name of ["mac", "linux"])
    for (const path of ["2.0.0", `-/${name}-2.0.0.tgz`])
      served.set(`https://registry.npmjs.org/@test/${name}/${path}`,
        served.get(`https://registry.npmjs.org/@test/${name}/${path.replace("2.0.0", "1.0.0")}`)!);
  await expect(fetchCompanion({ ...npm, version: "2.0.0" }, stage, temp)).rejects.toThrow("hold test-v1.0.0");
});

test.each<[string, string, () => typeof npm | void]>([
  ["no reviewed hash", "is not a SHA-256", () => ({ ...npm, sha256: "FILL IN" })],
  ["another hash", "does not match npm.sha256", () => ({ ...npm, sha256: "0".repeat(64) })],
  ["a missing package", "returned HTTP 404", () => void served.delete("https://registry.npmjs.org/@test/linux/-/linux-1.0.0.tgz")],
  ["another platform's package", "is not the package for linux-x64", () => serve("linux", mac)],
  ["a changed file", "has a changed", () => serve("linux", { ...linux, engine: "changed" })],
  ["a wrong npm integrity", "npm integrity", () => void served.set("https://registry.npmjs.org/@test/mac/1.0.0", Buffer.from('{"dist":{"integrity":"sha512-x"}}'))],
  ["another recorded integrity", "publisher's record", () => ({ ...npm, integrity: { "darwin-arm64": "sha512-x", "linux-x64": "sha512-x" } })],
  ["an unlisted platform", "The release is for", () => ({ ...npm, packages: { "darwin-arm64": "@test/mac" } as typeof npm.packages })],
])("refuses %s", async (_, message, change) => {
  await expect(fetchCompanion(change() ?? npm, stage, temp)).rejects.toThrow(message);
  expect(existsSync(join(stage, "federation-artifacts.json"))).toBe(false);
});
