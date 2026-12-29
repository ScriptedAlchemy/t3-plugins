import { join } from "node:path";
import { build } from "esbuild";

/** The launcher runs in its own process, outside the plugin, so it carries everything it needs. */
export async function buildLauncher() {
  const { outputFiles } = await build({
    entryPoints: [join(import.meta.dirname, "../src/launcher.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    minify: true,
    target: "node22",
    write: false,
    logLevel: "warning",
  });
  return outputFiles[0]!.text;
}
