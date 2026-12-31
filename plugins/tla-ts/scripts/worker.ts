// Builds the checker, which runs in its own process, and lists its files for the release.
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type {
  FeatureProjectWorkerDeclaration,
  FeatureProjectWorkerResource,
} from "t3_api/feature-project-workers";
import { WORKER_ID, WORKER_RESOURCE_ID } from "../src/release.ts";

const WORKER_FILE = "dist/worker.mjs";

/** The platforms the release is built for, each with its own declaration of the worker. */
export const targets = [
  { platform: "darwin", architecture: "arm64" },
  { platform: "darwin", architecture: "x64" },
  { platform: "linux", architecture: "arm64", libc: "glibc" },
  { platform: "linux", architecture: "x64", libc: "glibc" },
  { platform: "win32", architecture: "arm64" },
  { platform: "win32", architecture: "x64" },
] as const;

const tla = join(dirname(fileURLToPath(import.meta.resolve("tla"))), "..");
const typescript = createRequire(import.meta.resolve("tla")).resolve("@typescript/typescript6");

export async function buildWorker(root: string) {
  await build({
    entryPoints: ["src/worker.ts", "src/thread.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    minify: true,
    target: "node22",
    outdir: join(root, "dist"),
    outExtension: { ".js": ".mjs" },
    logLevel: "warning",
    external: ["bun:jsc"],
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url), __filename = import.meta.filename, __dirname = import.meta.dirname;',
    },
    plugins: [
      {
        // The checker requires TypeScript at run time, where the release has no node_modules. Only that
        // call is replaced, so the module keeps whatever names the checker's other files import from it.
        name: "tla-typescript",
        setup: (bundle) =>
          bundle.onLoad({ filter: /[\\/]tla[\\/]dist[\\/]_typescript\.js$/ }, async ({ path }) => {
            const source = await readFile(path, "utf8");
            const contents = source.replace(
              /[\w$]+\(import\.meta\.url\)\(([`"'])@typescript\/typescript6\1\)/,
              () => `require(${JSON.stringify(typescript)})`,
            );
            if (contents === source) throw new Error("tla no longer loads TypeScript in _typescript.js");
            return { contents, loader: "js" };
          }),
      },
    ],
  });
  await mkdir(join(root, "dist"), { recursive: true });
  for (const file of ["js-tla-runtime.json", "js-tla-runtime.streams"])
    await cp(join(tla, "dist", file), join(root, "dist", file));
  await cp(join(tla, "ecmascript"), join(root, "ecmascript"), { recursive: true });
}

/** T3 Code accepts a worker's files for one platform at a time. */
export async function declareWorker(
  root: string,
  platform: FeatureProjectWorkerResource["platforms"][number],
  architecture: FeatureProjectWorkerResource["architectures"][number],
) {
  const describe = async (path: string, localId: string) => {
    const bytes = await readFile(join(root, path));
    return {
      localId,
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      platforms: [platform] as const,
      architectures: [architecture] as const,
      maxInputBytes: 8_192,
      maxFrameBytes: 65_536,
    };
  };
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1).split(sep).join("/"))
    .filter((path) => path !== WORKER_FILE)
    .sort();
  const data = await Promise.all(
    files.map(async (path, index) => ({
      ...(await describe(path, `data-${index + 1}`)),
      kind: "data" as const,
    })),
  );
  return {
    localId: WORKER_ID,
    version: 1,
    resources: [
      { ...(await describe(WORKER_FILE, WORKER_RESOURCE_ID)), kind: "node-worker", protocol: "query-v1" },
      ...data,
    ],
  } satisfies FeatureProjectWorkerDeclaration;
}
