import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const LIMIT = 1_000_000_000;
let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "publish-test-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const write = (path: string, text: string) => {
  const file = join(temp, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
/** Sparse, so it has this size without using the disk. */
const pad = (path: string, size: number) => {
  write(path, "");
  truncateSync(join(temp, path), size);
};

const plugin = (slug: string, version: number, entry: string) => {
  const sha256 = String(version).repeat(64);
  const directory = `${slug}/v${version}/${sha256.slice(0, 12)}`;
  return {
    directory, slug, sha256, url: `${directory}/${entry}`,
    kind: "feature", title: slug, description: slug, platforms: ["linux-x64"],
    pluginId: `test/${slug}`, releaseId: `v${version}`, hostApiVersion: "1", effectVersion: "4",
  };
};
const release = (slug: string, version: number, entry: string) => {
  const { directory, ...listed } = plugin(slug, version, entry);
  write(`site/${listed.url}`, "{}");
  write(`site/${directory}/release.json`, JSON.stringify({ ...listed, publishedAt: `2026-01-0${version}` }));
  return directory;
};
const publish = (icon?: string) => {
  const { directory: _, ...listed } = plugin("companion", 4, "federation-artifacts.json");
  write(`out/${listed.url}`, "{}");
  write("out/T3CODE-LICENSE.txt", "License");
  write("out/registry.json", JSON.stringify({ t3code: { ref: "v1" }, plugins: [{ ...listed, icon }] }));
  return spawnSync(process.execPath, ["scripts/publish.mjs", join(temp, "out"), join(temp, "site")], {
    encoding: "utf8",
    env: { ...process.env, SITE_URL: "https://example.test/" },
  });
};
const reported = (stdout: string) => Number(/The site is ([\d,]+) of/.exec(stdout)?.[1]?.replaceAll(",", ""));

test("removes stale platform builds, keeps the previous one and every other build, then measures", () => {
  // Over the limit until the two oldest go. Git's own files never count.
  for (const version of [1, 2, 3])
    pad(`site/${release("companion", version, "federation-artifacts.json")}/engine`, 400_000_000);
  for (const version of [1, 2, 3]) release("provider", version, "package/lock.json");
  pad("site/.git/objects/pack", 2 * LIMIT);

  const { status, stdout, stderr } = publish();
  expect(stderr).toBe("");
  expect(status).toBe(0);
  expect(readdirSync(join(temp, "site/companion")).filter((name) =>
    readdirSync(join(temp, "site/companion", name)).length > 0)).toEqual(["v3", "v4"]);
  expect(readdirSync(join(temp, "site/provider"))).toEqual(["v1", "v2", "v3"]);
  expect(JSON.parse(readFileSync(join(temp, "site/registry.json"), "utf8")).plugins[0].releaseId).toBe("v4");
  expect(reported(stdout)).toBeGreaterThan(400_000_000);
  expect(reported(stdout)).toBeLessThan(401_000_000);
});

test("accepts a site of exactly the limit and refuses one byte more", () => {
  pad("site/provider/files", 1_000);
  const rest = reported(publish().stdout) - 1_000;
  pad("site/provider/files", LIMIT - rest);
  expect(publish()).toMatchObject({ status: 0, stderr: "" });

  pad("site/provider/files", LIMIT - rest + 1);
  const { status, stderr } = publish();
  expect(status).toBe(1);
  expect(stderr).toContain("The site is 1,000,000,001 bytes, over the 1,000,000,000 bytes that GitHub Pages allows.");
  expect(stderr).toContain("Largest: provider 999,99");
});

test("refuses a registry that T3 Code would not read, and keeps the published one", () => {
  expect(publish("x".repeat(1_000_000)).status).toBe(0);
  const before = readFileSync(join(temp, "site/registry.json"), "utf8");
  const { status, stderr } = publish("x".repeat(1024 * 1024));
  expect(status).toBe(1);
  expect(stderr).toContain("over the 1,048,576 bytes that T3 Code reads. Make icons smaller. Largest: companion 1,048,576.");
  expect(readFileSync(join(temp, "site/registry.json"), "utf8")).toBe(before);
});

test("refuses to replace a TraceDecay release with an older one", () => {
  const list = (directory: string, releaseId: string) =>
    write(`${directory}/registry.json`, JSON.stringify({
      t3code: { ref: "v1" },
      plugins: [{ slug: "tracedecay", releaseId, archives: {} }],
    }));
  list("site", "tracedecay-v1.0.0-beta.154");
  list("out", "tracedecay-v1.0.0-beta.99");
  const before = readFileSync(join(temp, "site/registry.json"), "utf8");
  const { status, stderr } = spawnSync(process.execPath, ["scripts/publish.mjs", join(temp, "out"), join(temp, "site")], {
    encoding: "utf8",
    env: { ...process.env, SITE_URL: "https://example.test/" },
  });
  expect(status).toBe(1);
  expect(stderr).toContain("already lists tracedecay-v1.0.0-beta.154");
  expect(readFileSync(join(temp, "site/registry.json"), "utf8")).toBe(before);
});
