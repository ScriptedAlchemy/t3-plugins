import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "@rstest/core";
import { fetchCompanionVariants, type NpmCompanion } from "./companion.ts";
import { checkSurfaceParity, findDeskOnlyCode, loadSurfaceParity, releasesIn } from "./parity.ts";

const root = resolve(import.meta.dirname, "..");
const catalog: { slug: string; npm?: NpmCompanion }[] = JSON.parse(
  await readFile(join(root, "plugins.json"), "utf8"),
);
const fromSource = catalog.filter((plugin) => !plugin.npm);
const fromNpm = catalog.flatMap(({ slug, npm }) => (npm ? [{ slug, npm }] : []));

/** The release a plugin publishes, from its source. TLA-ts declares its worker during the build. */
async function sourceRelease(slug: string) {
  const module = await import(`../plugins/${slug}/src/release.ts`);
  if (module.release) return module.release;
  if (slug === "tla-ts")
    return module.tlaRelease({
      localId: module.WORKER_ID,
      kind: "node-worker",
      resourceId: module.WORKER_RESOURCE_ID,
    });
  throw new Error(`plugins/${slug}/src/release.ts exports no release.`);
}

describe("every catalog plugin is the same on desktop and mobile", () => {
  test.each(fromSource.map(({ slug }) => slug))("%s", async (slug) => {
    const assert = await loadSurfaceParity();
    checkSurfaceParity(slug, await sourceRelease(slug), assert);
  });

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
    const feature = await sourceRelease("tla-ts");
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
  });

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
