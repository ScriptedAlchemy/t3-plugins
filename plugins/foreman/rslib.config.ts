import { definePlugin, featureVersions, loadApi } from "../../rslib.shared.ts";
import { release as base } from "./src/release.ts";

const { defineFeatureSkillPack } = await loadApi("feature-skill-pack");
const pack = defineFeatureSkillPack({ prefix: "foreman" });
const release = {
  ...base,
  ...featureVersions,
  skillPack: pack.skillPack,
  operations: [...base.operations, pack.operation],
};

const variants = ["arm64", "x64"].flatMap((architecture) =>
  [{ platform: "darwin" }, { platform: "linux", libc: "glibc" }, { platform: "win32" }].map(
    (target) => ({
      ...target,
      architecture,
      files: "files",
      release,
    }),
  ),
);

export default definePlugin("feature.json", { variants }, [
  {
    name: "t3_foreman_node",
    target: "node",
    output: "dist/files/node",
    exposes: { "./feature": "./src/server.ts" },
  },
  { name: "t3_foreman_web", output: "dist/files/web", exposes: { "./ui": "./src/client.tsx" } },
]);
