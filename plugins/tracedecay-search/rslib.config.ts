import { definePlugin, featureVersions } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...featureVersions }, [
  { name: "t3_tracedecay_search_web", exposes: { "./ui": "./src/client.tsx" } },
  { name: "t3_tracedecay_search_node", target: "node", exposes: { "./feature": "./src/server.ts" } },
]);
