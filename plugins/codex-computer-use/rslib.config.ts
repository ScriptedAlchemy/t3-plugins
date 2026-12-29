import { definePlugin, featureVersions } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

// Codex controls Mac apps only, so other platforms report that the plugin cannot run there.
const variants = ["arm64", "x64"].map((architecture) => ({
  platform: "darwin",
  architecture,
  files: "darwin",
  release: { ...release, ...featureVersions },
}));

export default definePlugin("feature.json", { variants }, [
  {
    name: "t3_codex_computer_use_node",
    target: "node",
    output: "dist/darwin/node",
    exposes: { "./feature": "./src/server.ts" },
  },
]);
