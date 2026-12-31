// Downloads a companion that its publisher ships as one npm package per platform.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

export interface NpmCompanion {
  /** Package names by platform, such as `linux-x64`. */
  readonly packages: Record<string, string>;
  readonly version: string;
  /** SHA-256 of federation-artifacts.json, from the publisher's reviewed record. Never take it from npm. */
  readonly sha256: string;
  /** npm integrity by platform, when the publisher's record has it. */
  readonly integrity?: Record<string, string>;
}
export interface Release {
  readonly pluginId: string;
  readonly releaseId: string;
  readonly hostApiVersion: string;
  /** A release without its own Node code can leave this out. The registry cannot. */
  readonly effectVersion?: string;
}
interface Variant {
  readonly platform: string;
  readonly architecture: string;
  readonly inventorySha256: string;
  readonly release: Release;
}

const registry = "https://registry.npmjs.org";
const manifestName = "federation-artifacts.json";
const run = promisify(execFile);
const sha256Of = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// T3 Code follows no redirects when it installs, so an address that redirects must fail here too.
async function download(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(300_000) }).catch((cause) => {
    throw new Error(`Cannot download ${url}.`, { cause });
  });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

/** Downloads one platform's package and checks it against npm and the publisher's pin. */
async function fetchPackage(
  { version, sha256, integrity: recorded }: NpmCompanion,
  platform: string,
  name: string,
  temp: string,
) {
  const url = `${registry}/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
  const [metadata, archive] = await Promise.all([download(`${registry}/${name}/${version}`), download(url)]);
  const { integrity } = JSON.parse(metadata.toString()).dist;
  if (integrity !== `sha512-${createHash("sha512").update(archive).digest("base64")}`)
    throw new Error(`${url} does not match its npm integrity.`);
  if (recorded && recorded[platform] !== integrity)
    throw new Error(`${url} does not match the integrity in the publisher's record.`);
  const work = await mkdtemp(join(temp, "npm-"));
  await writeFile(join(work, "package.tgz"), archive);
  await run("tar", ["-xzf", "package.tgz"], { cwd: work });
  const files = join(work, "package");
  const manifest = await readFile(join(files, manifestName));
  if (sha256Of(manifest) !== sha256)
    throw new Error(`${name}@${version} has a ${manifestName} that does not match npm.sha256 in plugins.json.`);
  return { platform, name, url, files, manifest };
}

/**
 * The releases of a companion, from one platform's package. Every package holds the same pinned
 * manifest, so this is what the build publishes, without downloading every platform.
 */
export async function fetchCompanionVariants(npm: NpmCompanion, temp: string): Promise<Variant[]> {
  if (!/^[a-f0-9]{64}$/.test(npm.sha256))
    throw new Error(`npm.sha256 in plugins.json is not a SHA-256: "${npm.sha256}"`);
  const [platform, name] = Object.entries(npm.packages)[0]!;
  const { manifest } = await fetchPackage(npm, platform, name, temp);
  return JSON.parse(manifest.toString()).variants;
}

/** Writes the companion for all platforms to `stage`. The pin covers the manifest, which covers every other file. */
export async function fetchCompanion(npm: NpmCompanion, stage: string, temp: string) {
  const { packages, version, sha256 } = npm;
  if (!/^[a-f0-9]{64}$/.test(sha256))
    throw new Error(`npm.sha256 in plugins.json is not a SHA-256: "${sha256}"`);
  const platforms = Object.keys(packages);
  // Wait for every package, even after one fails. The caller deletes `temp` next, and an unpacking tar would still write there.
  const settled = await Promise.allSettled(
    Object.entries(packages).map(([platform, name]) =>
      fetchPackage(npm, platform, name, temp),
    ),
  );
  const targets = settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });

  const { manifest } = targets[0]!;
  const { variants }: { variants: Variant[] } = JSON.parse(manifest.toString());
  const built = variants.map(({ platform, architecture }) => `${platform}-${architecture}`);
  if (built.toSorted().join() !== platforms.toSorted().join())
    throw new Error(`The release is for ${built.join(", ")}, but plugins.json lists ${platforms.join(", ")}.`);
  const other = variants.find(({ release }) => !release.releaseId.endsWith(`v${version}`));
  if (other) throw new Error(`The packages for ${version} hold ${other.release.releaseId}.`);
  for (const { platform, name, files } of targets) {
    const copy = async (path: string, expected: string) => {
      const bytes = await readFile(join(files, path)).catch((cause) => {
        throw new Error(`${name}@${version} is not the package for ${platform}. It has no ${path}.`, { cause });
      });
      if (sha256Of(bytes) !== expected) throw new Error(`${name}@${version} has a changed ${path}.`);
      await mkdir(dirname(join(stage, path)), { recursive: true });
      await writeFile(join(stage, path), bytes);
      return bytes;
    };
    const { inventorySha256 } = variants[built.indexOf(platform)]!;
    const directory = `plugin-artifacts/installed/${inventorySha256}`;
    const inventory = JSON.parse((await copy(`${directory}/inventory.json`, inventorySha256)).toString());
    for (const file of inventory.files) await copy(`${directory}/files/${file.path}`, file.sha256);
  }
  await writeFile(join(stage, manifestName), manifest);
  return { variants, archives: Object.fromEntries(targets.map(({ platform, url }) => [platform, url])) };
}
