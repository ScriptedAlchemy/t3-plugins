import { browserVersions, definePlugin } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...browserVersions }, [
  { name: "t3_composer_layout_web", exposes: { "./ui": "./src/client.tsx" } },
]);
