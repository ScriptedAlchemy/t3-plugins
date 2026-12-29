import { definePlugin, featureVersions } from "../../rslib.shared.ts";
import { buildLauncher } from "./scripts/launcher.ts";
import { release } from "./src/release.ts";

// A format 29 feature needs platform entries, even when the program is pure JavaScript.
const variants = ["arm64", "x64"].flatMap((architecture) =>
  [{ platform: "darwin" }, { platform: "linux", libc: "glibc" }, { platform: "win32" }].map(
    (target) => ({ ...target, architecture, files: "files", release: { ...release, ...featureVersions } }),
  ),
);

export default definePlugin("feature.json", { variants }, [
  {
    name: "t3_managed_gh_node",
    target: "node",
    output: "dist/files/node",
    exposes: { "./feature": "./src/server.ts" },
    lib: { source: { define: { __GH_LAUNCHER__: JSON.stringify(await buildLauncher()) } } },
  },
]);
