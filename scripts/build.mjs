// Builds every plugin in plugins.json against a T3 Code checkout.
// Usage: node scripts/build.mjs <t3code checkout> <new output directory>
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { stagePlugins } from "./stage.mjs";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const [t3, out] = process.argv.slice(2).map((path) => resolve(path));
if (!t3 || !out) throw new Error("Usage: build.mjs <t3code checkout> <new output directory>");
await mkdir(out);

const staged = await stagePlugins(t3);

const platforms = [
  ["darwin", "arm64"],
  ["darwin", "x64"],
  ["linux", "arm64"],
  ["linux", "x64"],
  ["win32", "arm64"],
  ["win32", "x64"],
];
const allPlatforms = platforms.map((target) => target.join("-"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const node = async (cwd, ...args) => {
  const { stdout } = await run(process.execPath, args, { cwd, maxBuffer: 1 << 26 });
  return stdout;
};
// Runs with the package as the working directory, so bare imports resolve from its dependencies.
const evaluate = (cwd, code) => node(cwd, "--input-type=module", "--eval", code);

async function hashDirectory(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();
  const lines = await Promise.all(
    files.map(async (file) => `${sha256(await readFile(join(directory, file)))}  ${file}\n`),
  );
  return sha256(lines.join(""));
}

const withoutStats = { recursive: true, filter: (path) => !path.endsWith("mf-stats.json") };
const summary = ({ pluginId, releaseId, hostApiVersion, effectVersion }) => ({
  pluginId,
  releaseId,
  hostApiVersion,
  effectVersion,
});

// These build one variant for each platform and write their own manifest.
const multiPlatform = new Set(["peekaboo", "tla-ts"]);

const builders = {
  async provider({ source }, stage) {
    const cwd = join(root, source);
    await node(cwd, "build.mjs", t3);
    for (const file of ["provider.json", "node", "web"])
      await cp(join(cwd, "dist", file), join(stage, file), withoutStats);
    const release = await readJson(join(stage, "provider.json"));
    const lock = await node(t3, "scripts/pack-provider-plugin.ts", stage, join(stage, "package"));
    return {
      ...summary(release),
      entry: "package/lock.json",
      sha256: lock.trim(),
      platforms: allPlatforms,
    };
  },

  async feature({ slug, platforms: supported = allPlatforms }, stage) {
    const cwd = staged(slug);
    await node(cwd, "--run", "build:federation");
    const work = `${stage}.work`;
    await mkdir(work);
    const selection = join(work, "selection.json");
    await writeFile(selection, await featureSelection(slug, cwd));
    const packed = join(work, slug);
    const lock = await node(
      t3,
      "scripts/pack-feature-plugin.ts",
      selection,
      join(cwd, "dist/federation"),
      packed,
    );
    const pointer = await readJson(join(packed, "selection.json"));
    const { release } = JSON.parse(pointer.environment.T3CODE_FEATURE_PLUGINS).plugins[0];
    await run("tar", ["-czf", join(stage, `${slug}.tar.gz`), "-C", work, slug]);
    // The unpacked remotes are for Module Federation hosts that load from a URL.
    await cp(packed, join(stage, "package"), { recursive: true });
    await cp(join(cwd, "dist/federation"), stage, withoutStats);
    await rm(work, { recursive: true, force: true });
    return {
      ...summary(release),
      entry: "package/lock.json",
      sha256: lock.trim(),
      platforms: supported,
    };
  },

  async companion({ slug }, stage) {
    const cwd = staged(slug);
    // Peekaboo builds both Mac variants at once. TLA-ts builds one variant for each target.
    const targets = slug === "tla-ts" ? platforms : [["darwin", "arm64"]];
    let manifest;
    for (const [platform, architecture] of targets) {
      // The server package resolves every import below. The plugin packages do not.
      await evaluate(
        join(t3, "apps/server"),
        `import { buildCompanion } from ${JSON.stringify(join(cwd, "scripts/build.ts"))};
         import * as HostProcess from "@t3tools/shared/HostProcess";
         import * as NodeServices from "@effect/platform-node/NodeServices";
         import * as Effect from "effect/Effect";
         await Effect.runPromise(buildCompanion.pipe(
           Effect.provideService(HostProcess.Platform, ${JSON.stringify(platform)}),
           Effect.provideService(HostProcess.Architecture, ${JSON.stringify(architecture)}),
           Effect.provideService(HostProcess.LinuxLibc, "gnu"),
           Effect.provide(NodeServices.layer)));`,
      );
      const built = await readJson(join(cwd, "dist/federation-artifacts.json"));
      if (manifest) manifest.variants.push(...built.variants);
      else manifest = built;
      await cp(join(cwd, "dist/plugin-artifacts"), join(stage, "plugin-artifacts"), {
        recursive: true,
      });
    }
    const bytes = JSON.stringify(manifest);
    await writeFile(join(stage, "federation-artifacts.json"), bytes);
    return {
      ...summary(manifest.variants[0].release),
      entry: "federation-artifacts.json",
      sha256: sha256(bytes),
      platforms: manifest.variants.map((item) => `${item.platform}-${item.architecture}`),
    };
  },

  async "memory-planner"({ slug }, stage) {
    const cwd = join(t3, "packages", `plugin-${slug}`);
    await node(cwd, "--run", "build:federation");
    await run("tar", ["-czf", join(stage, `${slug}.tar.gz`), "-C", join(cwd, "dist/federation"), "."]);
    await cp(join(cwd, "dist/federation"), stage, withoutStats);
    return {
      pluginId: "t3/memory-plan",
      releaseId: "memory-plan-v1",
      entry: "remoteEntry.cjs",
      sha256: await hashDirectory(join(cwd, "dist/federation")),
      platforms: allPlatforms,
    };
  },
};

async function featureSelection(slug, cwd) {
  if (slug === "pr-lens") return readFile(join(cwd, "examples/selection.json"));
  if (slug === "tracedecay-search")
    return evaluate(
      cwd,
      `import { selection } from "./scripts/selection.ts"; console.log(JSON.stringify(selection));`,
    );
  return evaluate(
    cwd,
    `const [release] = Object.values(await import("./src/release.ts"));
     console.log(JSON.stringify({ format: 1, plugins: [{ enabled: true, release: release() }] }));`,
  );
}

const plugins = await readJson(join(root, "plugins.json"));
const settled = await Promise.allSettled(
  plugins.map(async (plugin) => {
    const { slug, kind, title, description, publisher = "ScriptedAlchemy" } = plugin;
    const stage = join(out, slug, "stage");
    await mkdir(stage, { recursive: true });
    const { entry, ...release } = await builders[multiPlatform.has(slug) ? "companion" : kind](plugin, stage);
    // A new build gets a new address. T3 loads provider code from its URL at every start.
    const directory = `${slug}/${release.releaseId}/${release.sha256.slice(0, 12)}/`;
    await cp(stage, join(out, directory), { recursive: true });
    await rm(stage, { recursive: true });
    const homepage = `https://github.com/ScriptedAlchemy/t3-plugins/tree/main/plugins/${slug}`;
    return { slug, kind, title, description, publisher, homepage, ...release, url: directory + entry };
  }),
);
const failed = settled.flatMap((result, index) =>
  result.status === "rejected" ? [{ slug: plugins[index].slug, reason: result.reason }] : [],
);
for (const { slug, reason } of failed) console.error(`${slug} failed\n`, reason.stdout ?? "", reason);
if (failed.length) process.exit(1);

// This package has every import the build needs.
const workspace = join(staged("tracedecay-search"), ".t3-api");
await cp(join(root, "t3-api"), workspace, { recursive: true });
await Promise.all(
  ["web", "node"].map(async (target) => {
    const directory = join(out, "t3-api", target);
    await node(workspace, "build.mjs", target, directory);
    await rm(join(directory, "mf-stats.json"));
  }),
);
await rm(workspace, { recursive: true });

const { stdout: commit } = await run("git", ["rev-parse", "HEAD"], { cwd: t3 });
const registry = {
  format: 1,
  name: "T3 Code plugins",
  t3code: { ref: process.env.T3CODE_REF ?? commit.trim(), commit: commit.trim() },
  plugins: settled.map(({ value }) => value),
};
await cp(join(t3, "LICENSE"), join(out, "T3CODE-LICENSE.txt"));
await writeFile(join(out, "registry.json"), JSON.stringify(registry, null, 2) + "\n");
console.log(registry.plugins.map(({ sha256, url }) => `${sha256}  ${url}`).join("\n"));
