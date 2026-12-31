import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "@rstest/core";
import { fetchCompanionVariants, type NpmCompanion } from "./companion.ts";
import { checkSurfaceParity, findDeskOnlyCode, loadSurfaceParity, releasesIn } from "./parity.ts";

const root = resolve(import.meta.dirname, "..");
const catalog: { slug: string; npm?: NpmCompanion }[] = JSON.parse(
  await readFile(join(root, "plugins.json"), "utf8"),
);
const fromSource = catalog.filter((plugin) => !plugin.npm);
const fromNpm = catalog.flatMap(({ slug, npm }) => (npm ? [{ slug, npm }] : []));

interface WorkerBuild {
  readonly directory: string;
  readonly variants: { platform: string; architecture: string; declaration: unknown }[];
}

/**
 * Builds TLA-ts's worker and declares it for each platform with the build's own code, in a separate
 * Node process because the build resolves its files from the plugin's folder.
 */
async function buildTlaWorker(): Promise<WorkerBuild> {
  const directory = await mkdtemp(join(tmpdir(), "tla-worker-"));
  const script = `
    import { buildWorker, declareWorker, targets } from "./scripts/worker.ts";
    const directory = process.argv[1];
    await buildWorker(directory);
    const variants = [];
    for (const { platform, architecture } of targets)
      variants.push({ platform, architecture, declaration: await declareWorker(directory, platform, architecture) });
    process.stdout.write(JSON.stringify(variants));
  `;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, directory], {
      cwd: join(root, "plugins/tla-ts"),
      maxBuffer: 1 << 26,
    });
    return { directory, variants: JSON.parse(stdout) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

let tlaWorker: Promise<WorkerBuild> | undefined;
afterAll(async () => {
  const build = await tlaWorker?.catch(() => undefined);
  if (build) await rm(build.directory, { recursive: true, force: true });
});

/** The release a plugin publishes, from its source. TLA-ts declares the worker it builds for each platform. */
async function sourceRelease(slug: string) {
  const module = await import(`../plugins/${slug}/src/release.ts`);
  if (module.release) return module.release;
  if (module.tlaRelease) {
    const { variants } = await (tlaWorker ??= buildTlaWorker());
    return {
      variants: variants.map(({ platform, architecture, declaration }) => ({
        platform,
        architecture,
        release: module.tlaRelease(declaration),
      })),
    };
  }
  throw new Error(`plugins/${slug}/src/release.ts exports no release.`);
}

describe("every catalog plugin is the same on desktop and mobile", () => {
  test("plugins.json lists every plugin in plugins/, and each source plugin has a folder", async () => {
    const entries = await readdir(join(root, "plugins"), { withFileTypes: true });
    const folders: string[] = [];
    for (const entry of entries)
      if (entry.isDirectory() && (await readFile(join(root, "plugins", entry.name, "package.json")).catch(() => undefined)))
        folders.push(entry.name);
    expect(folders.toSorted()).toEqual(fromSource.map(({ slug }) => slug).toSorted());
    expect(fromNpm.filter(({ slug }) => folders.includes(slug))).toEqual([]);
  });

  test.each(fromSource.map(({ slug }) => slug))(
    "%s",
    async (slug) => {
      const assert = await loadSurfaceParity();
      checkSurfaceParity(slug, await sourceRelease(slug), assert);
    },
    300_000,
  );

  // The same pinned release the build downloads and publishes.
  test.each(fromNpm.map((plugin) => [plugin.slug, plugin] as const))(
    "%s, as its publisher built it",
    async (slug, { npm }) => {
      const assert = await loadSurfaceParity();
      const temp = await mkdtemp(join(tmpdir(), "companion-"));
      try {
        checkSurfaceParity(slug, { variants: await fetchCompanionVariants(npm, temp) }, assert);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    300_000,
  );
});

describe("plugin browser code works with touch at a phone's width", () => {
  test.each(fromSource.map(({ slug }) => slug))("%s", async (slug) => {
    expect(await findDeskOnlyCode(root, slug)).toEqual([]);
  });
});

describe("the check", () => {
  test("checks each platform's release and names the plugin", () => {
    const seen: unknown[] = [];
    const file = { variants: [{ release: { releaseId: "a" } }, { release: { releaseId: "b" } }] };
    checkSurfaceParity("demo", file, (release) => seen.push(release));
    expect(seen).toEqual([{ releaseId: "a" }, { releaseId: "b" }]);
    expect(releasesIn({ releaseId: "c" })).toEqual([{ releaseId: "c" }]);
    expect(() =>
      checkSurfaceParity("demo", file, () => {
        throw new Error("toolbar has no ios host");
      }),
    ).toThrow("demo is not the same on desktop and mobile: toolbar has no ios host");
  });

  test("finds desk-only code", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "parity-"));
    try {
      await mkdir(join(fixture, "plugins/demo/src"), { recursive: true });
      await writeFile(
        join(fixture, "plugins/demo/src/client.tsx"),
        'export const a = () => window.open("x");\nexport const b = <a target="_blank" onMouseEnter={f} />;\n',
      );
      await writeFile(join(fixture, "plugins/demo/src/a.css"), ".b { cursor: pointer; }\n");
      await writeFile(join(fixture, "plugins/demo/src/b.scss"), ".b { cursor: pointer; }\n");
      await writeFile(join(fixture, "plugins/demo/src/c.jsx"), "export const c = <div onDoubleClick={f} />;\n");
      await writeFile(
        join(fixture, "plugins/demo/src/ok.css"),
        ".b { cursor: pointer; }\n@media (pointer: coarse) { .b { min-height: 2.75rem; } }\n",
      );
      expect(await findDeskOnlyCode(fixture, "demo")).toEqual([
        { file: "plugins/demo/src/a.css", line: 1, reason: "controls without a 44 px size for (pointer: coarse)" },
        { file: "plugins/demo/src/b.scss", line: 1, reason: "controls without a 44 px size for (pointer: coarse)" },
        { file: "plugins/demo/src/c.jsx", line: 1, reason: "a double click has no touch equivalent" },
        { file: "plugins/demo/src/client.tsx", line: 1, reason: "window.open opens a desktop window" },
        { file: "plugins/demo/src/client.tsx", line: 2, reason: "a new-window link leaves the host" },
        { file: "plugins/demo/src/client.tsx", line: 2, reason: "a mouse-only handler; use pointer events" },
      ]);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("refuses a phone-less surface in every release file the build writes", async () => {
    const assert = await loadSurfaceParity();
    const deskOnly = { localId: "x", kind: "desk.only-surface", order: 0 };
    // A feature built for each platform, as federation-artifacts.json holds it.
    const feature = (releasesIn(await sourceRelease("tla-ts")) as object[])[0]!;
    const variants = (release: object) => ({
      variants: ["linux", "darwin"].map((platform) => ({ platform, architecture: "x64", release })),
    });
    expect(() => checkSurfaceParity("tla-ts", variants(feature), assert)).not.toThrow();
    expect(() =>
      checkSurfaceParity("tla-ts", variants({ ...feature, contributions: [deskOnly] }), assert),
    ).toThrow("tla-ts is not the same on desktop and mobile");
    // A provider, as provider.json holds it.
    const provider = await sourceRelease("cpa");
    expect(() => checkSurfaceParity("cpa", provider, assert)).not.toThrow();
    expect(() =>
      checkSurfaceParity("cpa", { ...provider, deskOnlyPanel: { entry: "web/panel.js" } }, assert),
    ).toThrow("cpa is not the same on desktop and mobile");
  }, 300_000);

  test(
    "checks the worker TLA-ts builds, declared for each platform",
    async () => {
      const { directory, variants } = await (tlaWorker ??= buildTlaWorker());
      const releases = releasesIn(await sourceRelease("tla-ts")) as {
        projectWorkers: { resources: { kind: string; path: string; sha256: string; platforms: string[] }[] }[];
      }[];
      expect(releases).toHaveLength(variants.length);
      expect(variants.map(({ platform }) => platform)).toEqual(expect.arrayContaining(["darwin", "linux", "win32"]));
      for (const [index, release] of releases.entries()) {
        const [worker] = release.projectWorkers;
        expect(worker).toEqual(variants[index]!.declaration);
        expect(worker!.resources.filter(({ kind }) => kind === "node-worker")).toHaveLength(1);
        for (const resource of worker!.resources) {
          expect(resource.platforms).toEqual([variants[index]!.platform]);
          const bytes = await readFile(join(directory, resource.path));
          expect(createHash("sha256").update(bytes).digest("hex")).toBe(resource.sha256);
        }
      }
    },
    300_000,
  );

  test("T3 Code refuses a surface that no phone can show", async () => {
    const assert = await loadSurfaceParity();
    expect(() =>
      assert({
        format: 1,
        pluginId: "demo/unknown",
        releaseId: "unknown-v1",
        hostApiVersion: "1",
        contributions: [{ localId: "x", kind: "desk.only-surface", order: 0 }],
        artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
      }),
    ).toThrow();
  });
});
