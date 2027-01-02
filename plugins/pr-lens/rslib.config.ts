import { definePlugin, featureVersions } from "../../rslib.shared.ts";
import { pluginThirdPartyLicenses } from "./scripts/third-party-licenses.ts";
import { release } from "./src/release.ts";

// A format 29 feature needs platform entries, even when the program is pure JavaScript.
const variants = ["arm64", "x64"].flatMap((architecture) =>
  [{ platform: "darwin" }, { platform: "linux", libc: "glibc" }, { platform: "win32" }].map(
    (target) => ({
      ...target,
      architecture,
      files: "files",
      release: { ...release, ...featureVersions },
    }),
  ),
);

// Both parts bundle the PR Lens schema, so both carry its notice.
const lib = {
  banner: {
    js: "/*! @t3tools/plugin-pr-lens — third-party notices: THIRD-PARTY-LICENSES.txt (same directory). */",
  },
};

export default definePlugin("feature.json", { variants }, [
  {
    name: "community_pr_lens_node",
    target: "node",
    output: "dist/files/node",
    exposes: { "./feature": "./src/server.ts" },
    lib,
    plugins: [pluginThirdPartyLicenses()],
  },
  {
    name: "community_pr_lens_web",
    output: "dist/files/web",
    exposes: { "./ui": "./src/client.tsx" },
    lib,
    plugins: [pluginThirdPartyLicenses()],
  },
]);
