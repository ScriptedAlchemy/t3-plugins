import { definePlugin, browserVersions } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...browserVersions }, [
  { name: "t3_tracedecay_search_web", exposes: { "./ui": "./src/client.tsx" } },
]);
