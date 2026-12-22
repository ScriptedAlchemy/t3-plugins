import { join, resolve } from "node:path";
import { federation } from "@module-federation/rstest";
import { defineConfig } from "@rstest/core";

const url = process.env.T3_API_URL;
if (!url) throw new Error("Run `pnpm test`, or set T3_API_URL to the mf-manifest.json of a Node t3_api build.");
const response = await fetch(url);
if (!response.ok) throw new Error(`${url} returned ${response.status}.`);
const api: { shared: { name: string; version: string; requiredVersion?: string }[] } = await response.json();

// scripts/test.mjs copies the plugins here, where their dependencies resolve.
const packages = join(resolve(process.env.T3_ROOT ?? "t3code"), "packages");

export default defineConfig({
  root: packages,
  include: ["t3-plugins-*/src/**/*.test.ts"],
  testTimeout: 30_000,
  resolve: {
    alias: { "#test/effect": join(import.meta.dirname, "test/effect.ts") },
  },
  // Rstest leaves node_modules out of Node tests, which loads the federation runtime too late for static imports.
  // Remove that entry when module-federation/core#5434 is released.
  // Effect and its Node platform must be inside too, so that every import gets the Effect that T3 supplies.
  output: { bundleDependencies: [/@module-federation[\\/+]/, /^effect(\/|$)/, /@effect[\\/+]platform-node/] },
  plugins: [
    federation({
      name: "plugin_tests",
      remotes: { t3_api: "t3_api@t3:plugin-api" },
      runtimePlugins: [[join(import.meta.dirname, "test/t3-route.ts"), { url }]],
      // T3 supplies these. The @t3tools names go away once plugins import t3_api.
      shared: Object.fromEntries(
        api.shared.map(({ name, version, requiredVersion }) => [
          name,
          {
            import: false,
            singleton: true,
            strictVersion: true,
            requiredVersion: version === "0.0.0" ? false : (requiredVersion ?? version),
          },
        ]),
      ),
    }),
  ],
});
