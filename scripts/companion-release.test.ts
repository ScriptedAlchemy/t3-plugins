import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { createHash } from "node:crypto";
import { compareVersions, newestCompanion } from "./companion-release.ts";

const integrity = `sha512-${"A".repeat(86)}==`;
const commit = "c".repeat(40);
const hash = (version: string) => createHash("sha256").update(version).digest("hex");
const fallback = { packages: { "linux-x64": "@tracedecay/t3-companion-linux-x64-glibc" }, version: "1.0.0-beta.152", sha256: hash("1.0.0-beta.152") };
const api = "https://api.github.com/repos/ScriptedAlchemy/tracedecay";
const site = "https://scriptedalchemy.github.io/t3-plugins/registry.json";

const realFetch = globalThis.fetch;
let served: Map<string, string>;
let releases: object[];

const metadata = (version: string) => ({
  releaseId: `tracedecay-v${version}`,
  traceDecayRevision: commit,
  companionSha256: hash(version),
  packages: { "darwin-arm64": integrity, "linux-x64-glibc": integrity } as Record<string, string>,
});
function release(version: string, body: unknown = metadata(version), { draft = false, state = "uploaded", digest = "" } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const url = `https://github.com/download/${version}`;
  digest ||= `sha256:${createHash("sha256").update(text).digest("hex")}`;
  const assets = [{ name: "t3-companion.json", state, digest, browser_download_url: url }];
  releases.push({ tag_name: `v${version}`, draft, assets: body === undefined ? [] : assets });
  served.set(url, text);
  served.set(`${api}/commits/tags/v${version}`, JSON.stringify({ sha: commit }));
}
const list = (version: string, sha256 = hash(version)) =>
  served.set(site, JSON.stringify({ plugins: [{
    slug: "tracedecay", releaseId: `tracedecay-v${version}`, sha256,
    archives: { "linux-x64": `https://registry.npmjs.org/@tracedecay/t3-companion-linux-x64-glibc/-/t3-companion-linux-x64-glibc-${version}.tgz` },
  }] }));
const newest = () => newestCompanion("tracedecay", fallback);

beforeEach(() => {
  served = new Map();
  releases = [];
  list("1.0.0-beta.152");
  globalThis.fetch = async (input) => {
    const url = String(input);
    const body = url === `${api}/releases?per_page=30` ? JSON.stringify(releases) : served.get(url);
    return new Response(body, { status: body === undefined ? 404 : 200 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("orders betas by number and before their final release", () => {
  const versions = ["1.0.0", "1.0.0-beta.99", "1.0.1-beta.1", "1.0.0-beta.154"];
  expect(versions.toSorted(compareVersions)).toEqual(["1.0.0-beta.99", "1.0.0-beta.154", "1.0.0", "1.0.1-beta.1"]);
});

test("takes the newest release with metadata", async () => {
  release("1.0.0-beta.99");
  release("1.0.0-beta.154");
  release("1.0.0-beta.153");
  expect(await newest()).toEqual({
    changed: true,
    npm: {
      version: "1.0.0-beta.154",
      sha256: hash("1.0.0-beta.154"),
      packages: { "darwin-arm64": "@tracedecay/t3-companion-darwin-arm64", "linux-x64": "@tracedecay/t3-companion-linux-x64-glibc" },
      integrity: { "darwin-arm64": integrity, "linux-x64": integrity },
    },
  });
  list("1.0.0-beta.154");
  expect(await newest()).toMatchObject({ changed: false, npm: { version: "1.0.0-beta.154" } });
});

test("keeps the published version until a release has metadata", async () => {
  releases.push({ tag_name: "v1.0.0-beta.156", draft: false, assets: [] });
  release("1.0.0-beta.155", metadata("1.0.0-beta.155"), { draft: true });
  release("1.0.0-beta.154", metadata("1.0.0-beta.154"), { state: "starter" });
  expect(await newest()).toEqual({ changed: false, npm: fallback });
});

test("never goes back when a release disappears", async () => {
  release("1.0.0-beta.153");
  list("1.0.0-beta.154");
  expect(await newest()).toEqual({
    changed: false,
    npm: { ...fallback, version: "1.0.0-beta.154", sha256: hash("1.0.0-beta.154") },
  });
});

const next = "1.0.0-beta.154";
test.each<[string, string, () => void]>([
  ["text that is not JSON", "JSON", () => release(next, "<html>")],
  ["empty metadata", "is for undefined", () => release(next, null)],
  ["an unknown field", "unknown fields: extra", () => release(next, { ...metadata(next), extra: 1 })],
  ["another release's metadata", "is for tracedecay-v1.0.0-beta.153", () => release(next, metadata("1.0.0-beta.153"))],
  ["another commit", "but the tag is", () => release(next, { ...metadata(next), traceDecayRevision: "d".repeat(40) })],
  ["an invalid hash", "companionSha256", () => release(next, { ...metadata(next), companionSha256: "x" })],
  ["no packages", "one package for each platform", () => release(next, { ...metadata(next), packages: {} })],
  ["an unknown target", "invalid package: ../x", () => release(next, { ...metadata(next), packages: { "../x": integrity } })],
  ["an invalid integrity", "invalid package: win32-x64", () => release(next, { ...metadata(next), packages: { "win32-x64": "sha512-x" } })],
  ["two packages for one platform", "one package for each platform", () =>
    release(next, { ...metadata(next), packages: { "linux-x64": integrity, "linux-x64-glibc": integrity } })],
  ["a changed download", "GitHub digest", () => release(next, metadata(next), { digest: "sha256:0" })],
  ["a missing download", "HTTP 404", () => { release(next); served.delete(`https://github.com/download/${next}`); }],
  ["a version with other bytes", "two different builds", () => { release(next); list(next, "0".repeat(64)); }],
  ["an unreadable site", "HTTP 404", () => { release(next); served.delete(site); }],
])("refuses %s", async (_, message, change) => {
  change();
  await expect(newest()).rejects.toThrow(message);
});
