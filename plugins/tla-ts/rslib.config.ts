import { cp } from "node:fs/promises";
import { definePlugin, featureVersions, loadApi } from "../../rslib.shared.ts";
import { buildWorker, declareWorker } from "./scripts/worker.ts";
import { identity, tlaRelease } from "./src/release.ts";

const targets = [
  { platform: "darwin", architecture: "arm64" },
  { platform: "darwin", architecture: "x64" },
  { platform: "linux", architecture: "arm64", libc: "glibc" },
  { platform: "linux", architecture: "x64", libc: "glibc" },
  { platform: "win32", architecture: "arm64" },
  { platform: "win32", architecture: "x64" },
] as const;

const worker = "node_modules/.cache/worker";
await buildWorker(worker);
const { featureResourceDirectory } = await loadApi("feature-resources");
const resources = featureResourceDirectory(identity.pluginId, identity.releaseId);

// The host compares the worker that the release declares with the one in the plugin's code.
const builds = await Promise.all(
  targets.map(async (target) => {
    const files = `${target.platform}-${target.architecture}`;
    await cp(worker, `dist/${files}/resources/${resources}`, { recursive: true });
    const declaration = await declareWorker(worker, target.platform, target.architecture);
    return {
      variant: { ...target, files, release: { ...tlaRelease(declaration), ...featureVersions } },
      remote: {
        name: "t3_tla_ts_node",
        target: "node" as const,
        output: `dist/${files}/node`,
        exposes: { "./feature": "./src/server.ts" },
        lib: { source: { define: { __TLA_TS_PROJECT_WORKER__: JSON.stringify(declaration) } } },
      },
    };
  }),
);

export default definePlugin(
  "feature.json",
  { variants: builds.map(({ variant }) => variant) },
  builds.map(({ remote }) => remote),
);
