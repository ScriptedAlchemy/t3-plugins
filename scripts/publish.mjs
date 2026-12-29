// Adds a build to the published site and keeps the addresses of earlier builds.
// Usage: SITE_URL=<https URL ending in /> node scripts/publish.mjs <build directory> <site directory>
import { cp, lstat, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { compareVersions } from "./companion-release.ts";

const [build, site] = process.argv.slice(2).map((path) => resolve(path));
const base = process.env.SITE_URL;
if (!build || !site || !base?.endsWith("/")) throw new Error("Set SITE_URL and pass both directories.");

// GitHub Pages allows 1 GB. T3 copies a companion when it installs one, so old copies can go.
// It loads providers from their URL at every start, so those must stay.
const KEEP_COMPANION_BUILDS = 2;
// Decimal: a deployment of 1,056,359,028 bytes failed, and that is less than 1 GiB.
const MAX_SITE_BYTES = 1_000_000_000;
// T3 Code refuses a longer registry as a whole, so it would list no plugins. Icons are in it.
const MAX_REGISTRY_BYTES = 1024 * 1024;

const isCompanion = ({ url }) => url.endsWith("/federation-artifacts.json");
const exists = (path) => stat(path).then(() => true, () => false);
const registry = JSON.parse(await readFile(join(build, "registry.json"), "utf8"));

// Running an old workflow run again would publish its old build. Only TraceDecay comes from npm.
const listed = join(site, "registry.json");
const onSite = (await exists(listed)) ? JSON.parse(await readFile(listed, "utf8")).plugins : [];
const versionOf = ({ releaseId }) => releaseId.replace("tracedecay-v", "");
for (const plugin of registry.plugins.filter(({ archives }) => archives)) {
  const before = onSite.find(({ slug, archives }) => slug === plugin.slug && archives);
  if (before && compareVersions(versionOf(plugin), versionOf(before)) < 0)
    throw new Error(`The site already lists ${before.releaseId}, which is newer than ${plugin.releaseId}.`);
}

// T3 Code warns when a published release ID gets different files. A rebuild for a new plugin API or
// Effect version is a normal update, so only those may reuse an ID.
async function published(plugin) {
  const releases = join(site, plugin.slug, plugin.releaseId);
  if (!(await exists(releases))) return undefined;
  const records = await Promise.all(
    (await readdir(releases)).map((name) => readFile(join(releases, name, "release.json"), "utf8").then(JSON.parse)),
  );
  return records
    .filter(
      (record) =>
        record.hostApiVersion === plugin.hostApiVersion &&
        (record.effectVersion ?? plugin.effectVersion) === plugin.effectVersion &&
        record.url.split("/").at(-1) === plugin.url.split("/").at(-1),
    )
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
}

for (const [index, built] of registry.plugins.entries()) {
  const existing = await published(built);
  if (existing && existing.sha256 !== built.sha256) {
    console.log(
      `::warning::${built.slug} changed but is still ${built.releaseId}, so the published build stays. Change its releaseId to publish.`,
    );
    const { sha256, url, platforms, archives } = existing;
    registry.plugins[index] = { ...built, sha256, url, platforms, archives };
  }
  const plugin = registry.plugins[index];
  const directory = join(plugin.slug, plugin.releaseId, plugin.sha256.slice(0, 12));
  const record = join(site, directory, "release.json");
  // The same build may be on the site from before it had this entry file.
  if (!(await exists(record)) || !(await exists(join(site, plugin.url)))) {
    await cp(join(build, directory), join(site, directory), { recursive: true });
    const publishedAt = new Date().toISOString();
    await writeFile(record, JSON.stringify({ ...plugin, t3code: registry.t3code, publishedAt }, null, 2) + "\n");
  }
  if (!isCompanion(plugin)) continue;
  const current = resolve(site, directory);
  const builds = [];
  for (const releaseId of await readdir(join(site, plugin.slug)))
    for (const name of await readdir(join(site, plugin.slug, releaseId))) {
      const path = join(site, plugin.slug, releaseId, name);
      const { publishedAt } = JSON.parse(await readFile(join(path, "release.json"), "utf8"));
      if (path !== current) builds.push({ path, publishedAt });
    }
  builds.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  for (const { path } of builds.slice(KEEP_COMPANION_BUILDS - 1)) await rm(path, { recursive: true });
}

const listing = JSON.stringify(registry, null, 2) + "\n";
if (Buffer.byteLength(listing) > MAX_REGISTRY_BYTES) {
  const largest = registry.plugins.toSorted((a, b) => (b.icon?.length ?? 0) - (a.icon?.length ?? 0)).slice(0, 3);
  throw new Error(
    `registry.json is ${Buffer.byteLength(listing).toLocaleString("en")} bytes, over the ${MAX_REGISTRY_BYTES.toLocaleString("en")} bytes that T3 Code reads. ` +
      `Make icons smaller. Largest: ${largest.map(({ slug, icon }) => `${slug} ${(icon?.length ?? 0).toLocaleString("en")}`).join(", ")}.`,
  );
}

for (const { slug, url } of registry.plugins)
  if (!(await exists(join(site, url)))) throw new Error(`${slug} would be listed at a missing file: ${url}`);

const escape = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
// Commands for T3 Code versions without plugin registries.
const install = (plugin) => {
  const { kind, slug, url, sha256 } = plugin;
  if (isCompanion(plugin))
    return `t3 plugins feature enable ${base + url} --manifest-sha256 ${sha256}`;
  switch (kind) {
    case "provider":
      return `t3 plugins add ${base + url.replace("package/lock.json", "provider.json")}`;
    case "feature":
      return `curl -fsSL ${base + url.replace("package/lock.json", `${slug}.tar.gz`)} | tar -xz\nt3 plugins feature add ./${slug} --lock-sha256 ${sha256}`;
  }
};
const sections = registry.plugins.map(
  (plugin) => `<section>
<h2>${escape(plugin.title)}</h2>
<p>${escape(plugin.description)}</p>
<p><small>${escape(plugin.pluginId)} · ${escape(plugin.releaseId)} · ${plugin.platforms.join(", ")}</small></p>
<pre>${escape(install(plugin))}</pre>
</section>`,
);
await writeFile(
  join(site, "index.html"),
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>T3 Code plugins</title>
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui; max-width: 48rem; margin: 3rem auto; padding: 0 1rem; }
pre { overflow-x: auto; padding: 0.75rem; border: 1px solid #8886; border-radius: 6px; font-size: 13px; }
</style>
<h1>T3 Code plugins</h1>
<p>Built for <strong>${escape(registry.t3code.ref)}</strong>. In T3 Code, open <strong>Settings → Plugins</strong>. If your version doesn't have that page, run the commands below on the machine that runs T3 Code, then restart it. Plugins run with full access to that machine.</p>
<p>Machine-readable list: <a href="registry.json">registry.json</a></p>
${sections.join("\n")}
</html>
`,
);
await cp(join(build, "T3CODE-LICENSE.txt"), join(site, "T3CODE-LICENSE.txt"));
await writeFile(join(site, "registry.json"), listing);

// Checked before the workflow pushes, because Pages reports only "Deployment failed, try again later".
const sizes = new Map();
for (const entry of await readdir(site, { recursive: true, withFileTypes: true })) {
  const path = join(entry.parentPath, entry.name);
  const [top] = relative(site, path).split(sep);
  if (top === ".git" || entry.isDirectory()) continue;
  sizes.set(top, (sizes.get(top) ?? 0) + (await lstat(path)).size);
}
const total = [...sizes.values()].reduce((sum, size) => sum + size, 0);
const count = (bytes) => bytes.toLocaleString("en");
if (total > MAX_SITE_BYTES) {
  const largest = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 5);
  throw new Error(
    `The site is ${count(total)} bytes, over the ${count(MAX_SITE_BYTES)} bytes that GitHub Pages allows. ` +
      `Keep fewer builds or make them smaller. Largest: ${largest.map(([name, size]) => `${name} ${count(size)}`).join(", ")}.`,
  );
}
console.log(`The site is ${count(total)} of ${count(MAX_SITE_BYTES)} bytes.`);
