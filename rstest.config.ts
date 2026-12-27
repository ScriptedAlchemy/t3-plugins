import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { federation } from "@module-federation/rstest";
import { defineConfig } from "@rstest/core";
import { apiUrl } from "./t3-api.ts";
import { localApi } from "./test/local-api.ts";

const testApi = await localApi(apiUrl);
const nodeManifest = `${testApi}/node/mf-manifest.json`;
const api: { shared: { name: string; version: string }[] } = await (await fetch(nodeManifest)).json();

const limitRequests = pathToFileURL(join(import.meta.dirname, "test/limit-requests.ts")).href;
// Test workers inherit this.
process.env.T3_API_URL = testApi;

export default defineConfig({
  include: ["plugins/*/{src,test}/**/*.test.ts", "scripts/**/*.test.ts"],
  testTimeout: 30_000,
  pool: { execArgv: ["--import", limitRequests] },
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
      remotes: { t3_api: `t3_api@${nodeManifest}` },
      // The remote supplies Effect. Tests use more of it than `federation` from t3_api/build shares.
      shared: Object.fromEntries(
        api.shared
          .filter(({ name }) => !name.startsWith("@t3tools/"))
          .map(({ name, version }) => [
            name,
            { import: false, singleton: true, strictVersion: true, requiredVersion: version },
          ]),
      ),
    }),
  ],
});
