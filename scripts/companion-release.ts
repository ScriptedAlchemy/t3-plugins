// Points plugins.json at the newest TraceDecay companion, so that no release needs a pull request here.
// Usage: node scripts/companion-release.ts [release tag that was announced]
import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NpmCompanion } from "./companion.ts";

const repository = "ScriptedAlchemy/tracedecay";
const asset = "t3-companion.json";
const site = "https://scriptedalchemy.github.io/t3-plugins/registry.json";
const packagePrefix = "@tracedecay/t3-companion-";

const versionShape = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/;
const versionOf = (text: string, prefix: string) => {
  const version = text.slice(prefix.length);
  return text.startsWith(prefix) && versionShape.test(version) ? version : undefined;
};

/** Negative when `a` is older than `b`. A beta is older than its final release. */
export function compareVersions(a: string, b: string) {
  const [left, right] = [a, b].map((version) => {
    const match = versionShape.exec(version);
    if (!match) throw new Error(`Not a TraceDecay version: "${version}"`);
    return match.slice(1).map((part) => (part === undefined ? Infinity : Number(part)));
  });
  const index = left!.findIndex((part, at) => part !== right![at]);
  return index < 0 ? 0 : left![index]! - right![index]!;
}

async function get(url: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) }).catch((cause) => {
    throw new Error(`Cannot download ${url}.`, { cause });
  });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}
async function github<T>(path: string): Promise<T> {
  const token = process.env.GH_TOKEN;
  const url = `https://api.github.com/repos/${repository}/${path}`;
  return JSON.parse((await get(url, token ? { authorization: `Bearer ${token}` } : {})).toString());
}

const matches = (value: unknown, shape: RegExp): value is string => typeof value === "string" && shape.test(value);

/** Reads the record that TraceDecay attaches to a release after it has verified the npm packages. */
export function parseMetadata(text: string, tag: string, revision: string): NpmCompanion {
  const { releaseId, traceDecayRevision, companionSha256, packages, ...rest } = JSON.parse(text) ?? {};
  const refuse = (reason: string) => new Error(`${asset} of ${tag} ${reason}.`);
  const unknown = Object.keys(rest).join(", ");
  if (unknown) throw refuse(`has unknown fields: ${unknown}`);
  if (releaseId !== `tracedecay-${tag}`) throw refuse(`is for ${releaseId}`);
  if (traceDecayRevision !== revision) throw refuse(`names commit ${traceDecayRevision}, but the tag is ${revision}`);
  if (!matches(companionSha256, /^[a-f0-9]{64}$/)) throw refuse("has no valid companionSha256");
  const targets = Object.entries(packages ?? {}).map(([target, integrity]) => {
    const platform = /^((?:darwin|linux|win32)-(?:arm64|x64))(?:-glibc)?$/.exec(target)?.[1];
    if (!platform || !matches(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)) throw refuse(`has an invalid package: ${target}`);
    return { platform, name: packagePrefix + target, integrity };
  });
  if (!targets.length || new Set(targets.map(({ platform }) => platform)).size < targets.length)
    throw refuse("needs one package for each platform");
  return {
    packages: Object.fromEntries(targets.map(({ platform, name }) => [platform, name])),
    version: tag.slice(1),
    sha256: companionSha256,
    integrity: Object.fromEntries(targets.map(({ platform, integrity }) => [platform, integrity])),
  };
}

interface GitHubRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly assets: { name: string; state: string; digest?: string | null; browser_download_url: string }[];
}

/** The newest public release with metadata. Older TraceDecay releases have none. */
async function released(): Promise<NpmCompanion | undefined> {
  const releases = await github<GitHubRelease[]>("releases?per_page=30");
  const newest = releases
    .flatMap(({ tag_name: tag, draft, assets }) => {
      const version = versionOf(tag, "v");
      const file = assets.find(({ name, state }) => name === asset && state === "uploaded");
      return version && file && !draft ? [{ tag, version, file }] : [];
    })
    .sort((a, b) => compareVersions(b.version, a.version))[0];
  if (!newest) return undefined;
  const { tag, file } = newest;
  const [bytes, commit] = await Promise.all([
    get(file.browser_download_url),
    github<{ sha: string }>(`commits/tags/${tag}`),
  ]);
  if (file.digest && file.digest !== `sha256:${createHash("sha256").update(bytes).digest("hex")}`)
    throw new Error(`${asset} of ${tag} does not match its GitHub digest.`);
  return parseMetadata(bytes.toString(), tag, commit.sha);
}

/** The companion that the site lists now. */
async function published(slug: string): Promise<NpmCompanion | undefined> {
  const { plugins } = JSON.parse((await get(site)).toString());
  const entry = plugins.find((plugin: { slug: string }) => plugin.slug === slug);
  if (!entry) return undefined;
  const version = versionOf(entry.releaseId, "tracedecay-v");
  if (!version || !entry.archives) throw new Error(`${site} has an unknown ${slug} release: ${entry.releaseId}`);
  const packages = Object.entries<string>(entry.archives).map(([platform, url]) => [
    platform,
    new URL(url).pathname.slice(1).split("/-/")[0]!,
  ]);
  return { packages: Object.fromEntries(packages), version, sha256: entry.sha256 };
}

/** The newest of the release, the site and plugins.json, so a deleted release never brings back an older build. */
export async function newestCompanion(slug: string, fallback: NpmCompanion) {
  const [release, current] = await Promise.all([released(), published(slug)]);
  let npm = release ?? current ?? fallback;
  for (const other of [current, fallback]) {
    if (!other) continue;
    const order = compareVersions(other.version, npm.version);
    if (order === 0 && other.sha256 !== npm.sha256)
      throw new Error(`TraceDecay ${npm.version} has two different builds: ${npm.sha256} and ${other.sha256}.`);
    if (order > 0) npm = other;
  }
  return { npm, changed: npm.version !== current?.version };
}

if (import.meta.main) {
  const announced = process.argv[2];
  if (announced && !versionOf(announced, "v")) throw new Error(`Not a TraceDecay release tag: "${announced}"`);
  const path = join(import.meta.dirname, "../plugins.json");
  const plugins: { slug: string; npm?: NpmCompanion }[] = JSON.parse(await readFile(path, "utf8"));
  const plugin = plugins.find(({ slug }) => slug === "tracedecay");
  if (!plugin?.npm) throw new Error("plugins.json has no npm entry for tracedecay.");
  const { npm, changed } = await newestCompanion(plugin.slug, plugin.npm);
  plugin.npm = npm;
  await writeFile(path, JSON.stringify(plugins, null, 2) + "\n");
  console.log(`TraceDecay ${npm.version} is ${changed ? "new" : "already published"}.`);
  if (announced && compareVersions(announced.slice(1), npm.version) > 0)
    console.log(`::notice::${announced} is not public with ${asset} yet. The hourly check will find it.`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}
