import { browserVersions, definePlugin } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...browserVersions }, [
  { name: "t3_saved_drafts_web", exposes: { "./ui": "./src/client.tsx" } },
]);
