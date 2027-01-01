// Builds the plugins in plugins.json and packages them with T3 Code's CLI.
// Plugins with `npm` are already built. Those are downloaded and checked against their pin.
// Usage: node scripts/build.ts <new output directory> [plugin...]
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { loadApi, nodeApiUrl } from "../t3-api.ts";
import { type NpmCompanion, type Release, fetchCompanion } from "./companion.ts";
import { checkSurfaceParity, loadSurfaceParity } from "./parity.ts";
import { resolveT3 } from "./t3.ts";

interface Plugin {
  readonly slug: string;
  readonly kind: "provider" | "feature";
  readonly title: string;
  readonly description: string;
  readonly publisher?: string;
  readonly homepage?: string;
  readonly platforms?: string[];
  /** A plugin that its publisher builds, instead of source in plugins/. */
  readonly npm?: NpmCompanion;
}

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const [output, ...slugs] = process.argv.slice(2);
if (!output) throw new Error("Usage: build.ts <new output directory> [plugin...]");
const out = resolve(output);
const all: Plugin[] = JSON.parse(await readFile(join(root, "plugins.json"), "utf8"));
const unknown = slugs.filter((slug) => !all.some((plugin) => plugin.slug === slug));
if (unknown.length) throw new Error(`plugins.json does not list ${unknown.join(", ")}.`);
const plugins = slugs.length ? all.filter(({ slug }) => slugs.includes(slug)) : all;

const { release: t3code } = await loadApi("build");
// Refuses any plugin, built here or by its publisher, that T3 Code cannot show on every platform.
const assertParity = await loadSurfaceParity();
const home = await mkdtemp(join(tmpdir(), "t3-plugins-"));
const env = { ...process.env, HOME: home, T3CODE_HOME: home };
// Every plugin must see the same API, even if a nightly is published during the build.
const buildEnv = { ...process.env, T3_API_URL: await nodeApiUrl() };

const allPlatforms = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"];
const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const summary = ({ pluginId, releaseId, hostApiVersion, effectVersion }: Release) => ({
  pluginId,
  releaseId,
  hostApiVersion,
  effectVersion: effectVersion ?? t3code.effectVersion,
});

/** T3 Code shows a square SVG or PNG from the registry itself, at most 32 KB as a data URL. */
async function readIcon(slug: string) {
  for (const [extension, type] of [["svg", "image/svg+xml"], ["png", "image/png"]]) {
    const file = await readFile(join(root, "icons", `${slug}.${extension}`)).catch(() => undefined);
    if (!file) continue;
    const icon = `data:${type};base64,${file.toString("base64")}`;
    if (icon.length > 32 * 1024) throw new Error(`The icon of ${slug} is larger than 32 KB.`);
    return icon;
  }
  throw new Error(`Add icons/${slug}.svg or icons/${slug}.png.`);
}

/** Packages dist and returns the hash that `t3 plugins pack` reports. */
async function pack(t3: string, dist: string, target: string) {
  const { stdout } = await run(t3, ["plugins", "pack", dist, target], { cwd: home, env });
  const hash = /^SHA-256 ([a-f0-9]{64})$/m.exec(stdout)?.[1];
  if (!hash) throw new Error(`t3 plugins pack did not report a hash.\n${stdout}`);
  return hash;
}

async function build(t3: string, { slug, kind, platforms = allPlatforms }: Plugin, stage: string) {
  const cwd = join(root, "plugins", slug);
  const dist = join(cwd, "dist");
  await rm(dist, { recursive: true, force: true });
  await run(process.execPath, ["--run", "build"], { cwd, env: buildEnv, maxBuffer: 1 << 26 });

  const release = await readJson(join(dist, `${kind}.json`));
  checkSurfaceParity(slug, release, assertParity);
  if ("variants" in release) {
    await rm(stage, { recursive: true });
    const variants: { platform: string; architecture: string; release: Release }[] = release.variants;
    return {
      sha256: await pack(t3, dist, stage),
      ...summary(variants[0]!.release),
      entry: "federation-artifacts.json",
      platforms: variants.map((item) => `${item.platform}-${item.architecture}`),
    };
  }

  const packed = join(stage, "package");
  const hash = await pack(t3, dist, packed);
  if (kind === "feature") {
    // The archive holds one directory, named for the plugin.
    const work = await mkdtemp(join(home, "tar-"));
    await cp(packed, join(work, slug), { recursive: true });
    await run("tar", ["-czf", join(stage, `${slug}.tar.gz`), "-C", work, slug]);
  }
  // The unpacked remotes are for Module Federation hosts that load from a URL.
  await cp(dist, stage, { recursive: true, filter: (path) => !path.endsWith("feature.json") });
  return { ...summary(release), entry: "package/lock.json", sha256: hash, platforms };
}

async function buildFromNpm(slug: string, npm: NpmCompanion, stage: string) {
  const { variants, archives } = await fetchCompanion(npm, stage, home);
  checkSurfaceParity(slug, { variants }, assertParity);
  return {
    sha256: npm.sha256,
    ...summary(variants[0]!.release),
    entry: "federation-artifacts.json",
    platforms: Object.keys(archives),
    archives,
  };
}

try {
  const t3 = await resolveT3(t3code.version, env, home);
  await mkdir(out);
  const settled = await Promise.allSettled(
    plugins.map(async (plugin) => {
      const { slug, kind, title, description, publisher = "ScriptedAlchemy" } = plugin;
      const icon = await readIcon(slug);
      const stage = join(out, slug, "stage");
      await mkdir(stage, { recursive: true });
      const { entry, ...release } = plugin.npm
        ? await buildFromNpm(slug, plugin.npm, stage)
        : await build(t3, plugin, stage);
      // A new build gets a new address. T3 loads provider code from its URL at every start.
      const directory = `${slug}/${release.releaseId}/${release.sha256.slice(0, 12)}/`;
      await cp(stage, join(out, directory), { recursive: true });
      await rm(stage, { recursive: true });
      const { homepage = `https://github.com/ScriptedAlchemy/t3-plugins/tree/main/plugins/${slug}` } = plugin;
      return { slug, kind, title, description, publisher, homepage, icon, ...release, url: directory + entry };
    }),
  );
  const built = [];
  for (const [index, result] of settled.entries()) {
    if (result.status === "fulfilled") built.push(result.value);
    else console.error(`${plugins[index]!.slug} failed\n`, result.reason.stdout ?? "", result.reason);
  }
  if (built.length < plugins.length) process.exitCode = 1;
  else {
    const registry = {
      format: 1,
      name: "T3 Code plugins",
      t3code: { ref: `v${t3code.version}`, apiDigest: t3code.apiDigest },
      plugins: built,
    };
    await cp(join(root, "T3CODE-LICENSE.txt"), join(out, "T3CODE-LICENSE.txt"));
    await writeFile(join(out, "registry.json"), JSON.stringify(registry, null, 2) + "\n");
    console.log(built.map(({ sha256, url }) => `${sha256}  ${url}`).join("\n"));
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
