// The build that every plugin shares. `t3 plugins pack` can package the dist directory it writes.
import { mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pluginModuleFederation } from "@module-federation/rsbuild-plugin";
import { defineConfig, type LibConfig, type RsbuildPlugin } from "@rslib/core";
import type { PluginOptions } from "t3_api/build";
import { loadApi } from "./t3-api.ts";

export { loadApi };
const { federation, release: t3 } = await loadApi("build");

type Remote = PluginOptions & {
  /** Where to write the build. Defaults to dist/web or dist/node. */
  readonly output?: string;
  readonly lib?: Omit<LibConfig, "format" | "output" | "plugins">;
  readonly plugins?: RsbuildPlugin[];
};

const { resolve } = createRequire(join(process.cwd(), "package.json"));

function remote({ output, lib, plugins = [], ...options }: Remote): LibConfig {
  const { target = "web" } = options;
  const node = target === "node";
  const root = output ?? `dist/${target}`;
  const id = root.replaceAll("/", "_");
  return {
    ...lib,
    id,
    format: "mf",
    dts: false,
    output: { target, minify: true, assetPrefix: "auto", autoExternal: false, distPath: { root } },
    tools: {
      rspack: {
        // The default IDs depend on the path of this repo.
        optimization: { moduleIds: "natural", chunkIds: "natural" },
        ...(node ? { externalsType: "commonjs" } : {}),
      },
      swc: { jsc: { transform: { react: { runtime: "automatic" } } } },
    },
    plugins: [
      pluginModuleFederation(
        federation({ resolve, ...options }),
        { environment: id, ...(node ? { target } : {}) },
      ),
      {
        name: "remove-stats",
        setup: (api) => api.onAfterBuild(() => rm(join(root, "mf-stats.json"), { force: true })),
      },
      ...plugins,
    ],
  };
}

/** The versions that each kind of release must name. `t3 plugins pack` rejects any others. */
const { hostApiVersion, effectVersion, reactVersion } = t3;
export const providerVersions = { hostApiVersion, effectVersion };
export const featureVersions = { hostApiVersion, effectVersion, reactVersion };
/** For a feature without server code. */
export const browserVersions = { hostApiVersion, reactVersion };

/** Builds the remotes and writes the release file beside them. */
export function definePlugin(
  file: "feature.json" | "provider.json",
  release: object,
  remotes: Remote[],
) {
  mkdirSync("dist", { recursive: true });
  writeFileSync(join("dist", file), JSON.stringify(release, null, 2) + "\n");
  return defineConfig({ source: { entry: {} }, lib: remotes.map(remote) });
}
