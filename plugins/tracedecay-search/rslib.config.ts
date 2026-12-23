import { copyFile } from "node:fs/promises";
import { definePlugin, featureVersions } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...featureVersions }, [
  { name: "t3_tracedecay_search_web", exposes: { "./ui": "./src/client.tsx" } },
  {
    name: "t3_tracedecay_search_node",
    target: "node",
    exposes: { "./feature": "./src/server.ts" },
    plugins: [{
      name: "trace-companion",
      setup: (api) => api.onAfterBuild(() => copyFile("t3-companion.json", "dist/node/t3-companion.json")),
    }],
  },
]);
