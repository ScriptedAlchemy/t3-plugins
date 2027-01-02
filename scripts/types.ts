// Downloads the types of t3_api to @mf-types.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { apiUrl } from "../t3-api.ts";

const root = join(import.meta.dirname, "..");
const types = join(root, "@mf-types");
for (let attempt = 0; ; attempt++) {
  await rm(types, { recursive: true, force: true });
  const mf = spawn(join(root, "node_modules/.bin/mf"), ["dts", "--generate", "false"], {
    cwd: root,
    env: { ...process.env, T3_API_URL: apiUrl },
    shell: process.platform === "win32",
    stdio: "inherit",
  });
  // This process may serve the API, so it must not block.
  const [status, signal] = await once(mf, "close");
  if (status !== 0) throw new Error(`mf dts failed (${signal ?? status})`);

  // mf dts can report success after a partial download. Never mix files from different attempts.
  try {
    await stat(join(types, "index.d.ts"));
    await stat(join(types, "t3_api_node/apis.d.ts"));
    await stat(join(types, "t3_api_node/feature.d.ts"));
    await stat(join(types, "t3_api_web/ui.d.ts"));
    break;
  } catch (cause) {
    if (attempt >= 2 || !(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
    console.warn("Incomplete T3 API types. Retrying download.");
    await setTimeout(2000 * 2 ** attempt);
  }
}
