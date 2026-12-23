// Downloads the types of t3_api to @mf-types.
import { spawnSync } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { apiUrl } from "../t3-api.ts";

const root = join(import.meta.dirname, "..");
await rm(join(root, "@mf-types"), { recursive: true, force: true });
const { error } = spawnSync(join(root, "node_modules/.bin/mf"), ["dts", "--generate", "false"], {
  cwd: root,
  env: { ...process.env, T3_API_URL: apiUrl },
  shell: process.platform === "win32",
  stdio: "inherit",
});
if (error) throw error;
// `mf dts` can succeed without the files.
for (const file of ["t3_api_node/feature.d.ts", "t3_api_web/ui.d.ts"]) await stat(join(root, "@mf-types", file));
