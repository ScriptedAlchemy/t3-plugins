// Copies the plugins into a T3 Code checkout, where their workspace dependencies resolve.
// The copies sit beside T3 Code's own packages and never replace them.
// Temporary: plugins build without a checkout once T3 Code publishes t3_api (ScriptedAlchemy/t3code#575).
import { cp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export async function stagePlugins(t3) {
  const plugins = JSON.parse(await readFile(join(root, "plugins.json"), "utf8"));
  const staged = (slug) => join(t3, "packages", `t3-plugins-${slug}`);
  await Promise.all(
    plugins
      .filter(({ copiedFrom }) => copiedFrom)
      .map(async ({ slug }) => {
        const target = staged(slug);
        await rm(target, { recursive: true, force: true });
        await cp(join(root, "plugins", slug), target, {
          recursive: true,
          filter: (path) => !/[\\/](?:node_modules|dist)$/.test(path),
        });
        const dependencies = await realpath(join(t3, "packages", `plugin-${slug}`, "node_modules"));
        await symlink(dependencies, join(target, "node_modules"), "junction");
      }),
  );
  return staged;
}
