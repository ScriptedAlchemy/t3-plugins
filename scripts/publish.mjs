// Adds a build to the published site and keeps the addresses of earlier builds.
// Usage: SITE_URL=<https URL ending in /> node scripts/publish.mjs <build directory> <site directory>
import { cp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const [build, site] = process.argv.slice(2).map((path) => resolve(path));
const base = process.env.SITE_URL;
if (!build || !site || !base?.endsWith("/")) throw new Error("Set SITE_URL and pass both directories.");

// GitHub Pages allows 1 GB. T3 copies a companion when it installs one, so old copies can go.
// It loads providers from their URL at every start, so those must stay.
const KEEP_COMPANION_BUILDS = 3;

const exists = (path) => stat(path).then(() => true, () => false);
const registry = JSON.parse(await readFile(join(build, "registry.json"), "utf8"));

for (const plugin of registry.plugins) {
  const releases = join(plugin.slug, plugin.releaseId);
  const directory = join(releases, plugin.sha256.slice(0, 12));
  const record = join(site, directory, "release.json");
  if (!(await exists(record))) {
    await cp(join(build, directory), join(site, directory), { recursive: true });
    const publishedAt = new Date().toISOString();
    await writeFile(record, JSON.stringify({ ...plugin, t3code: registry.t3code, publishedAt }, null, 2) + "\n");
  }
  if (plugin.kind !== "companion") continue;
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

// Release tags never move, so their t3_api address is permanent. Other refs are only for trying a build.
const { ref } = registry.t3code;
if (/^v\d[\w.-]*$/.test(ref)) {
  const api = join("t3-api", ref);
  if (!(await exists(join(site, api)))) await cp(join(build, "t3-api"), join(site, api), { recursive: true });
  await writeFile(join(site, "t3-api/latest.json"), JSON.stringify(registry.t3code, null, 2) + "\n");
}

const escape = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const install = ({ kind, slug, url, sha256 }) => {
  const address = base + url;
  switch (kind) {
    case "provider":
      return `t3 plugins add ${address}`;
    case "companion":
      return `t3 plugins feature enable ${address} --manifest-sha256 ${sha256}`;
    case "feature":
      return `curl -fsSL ${address} | tar -xz\nt3 plugins feature add ./${slug} --lock-sha256 ${sha256}`;
    case "memory-planner":
      return `mkdir -p ~/.t3/${slug}\ncurl -fsSL ${address.replace(/[^/]+$/, `${slug}.tar.gz`)} | tar -xz -C ~/.t3/${slug}\nexport T3CODE_PROJECT_MEMORY_PLAN="$HOME/.t3/${slug}/remoteEntry.cjs"`;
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
<p>Built for <strong>${escape(registry.t3code.ref)}</strong>. Run the commands on the machine that runs T3 Code, then restart it. Plugins run with full access to that machine.</p>
<p>Machine-readable list: <a href="registry.json">registry.json</a></p>
${sections.join("\n")}
</html>
`,
);
await cp(join(build, "T3CODE-LICENSE.txt"), join(site, "T3CODE-LICENSE.txt"));
await cp(join(build, "registry.json"), join(site, "registry.json"));
