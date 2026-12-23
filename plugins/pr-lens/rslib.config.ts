import { browserVersions, definePlugin } from "../../rslib.shared.ts";
import { pluginThirdPartyLicenses } from "./scripts/third-party-licenses.ts";
import { release } from "./src/release.ts";

export default definePlugin("feature.json", { ...release, ...browserVersions }, [
  {
    name: "community_pr_lens_web",
    exposes: { "./ui": "./src/client.tsx" },
    lib: {
      banner: {
        js: "/*! @t3tools/plugin-pr-lens — third-party notices: THIRD-PARTY-LICENSES.txt (same directory). */",
      },
    },
    plugins: [pluginThirdPartyLicenses()],
  },
]);
