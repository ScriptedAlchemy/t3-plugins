// Writes one self-contained page for each case, to look at the map without T3. Nothing here ships.
// Usage: node plugins/foreman/preview/build.ts <output directory>
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRsbuild } from "@rsbuild/core";

const [output] = process.argv.slice(2);
if (!output) throw new Error("Usage: build.ts <output directory>");
const out = resolve(output);
const work = join(out, "build");
const rsbuild = await createRsbuild({
  cwd: import.meta.dirname,
  rsbuildConfig: {
    mode: "production",
    source: { entry: { page: "./page.tsx" } },
    html: { mountId: "root", inject: "body", title: "Foreman", meta: { viewport: "width=device-width, initial-scale=1" } },
    output: {
      distPath: { root: work },
      cleanDistPath: true,
      inlineScripts: true,
      inlineStyles: true,
      legalComments: "none",
    },
    splitChunks: false,
    tools: { swc: { jsc: { transform: { react: { runtime: "automatic" } } } } },
  },
});
await rsbuild.build();
const page = await readFile(join(work, "page.html"), "utf8");
await mkdir(out, { recursive: true });
/** The plugin's own width on a phone is the page's. In T3 it is 1,180 px on a 1440 screen, 1,660 on a 1920 one. */
const widths = ["touch", "900", "1180", "1440", "1660"];
for (const name of ["16", "16-selected", "48", "16-ready", "16-done", "16-empty", "16-elsewhere", "16-elsewhere-selected"])
  for (const width of widths) {
    const touch = width === "touch";
    // The page has no screen of its own, so a share of the screen becomes a share of the page's height.
    const html = page
      .replace("<html", `<html lang="en" data-case="${name}"${touch ? "" : ` data-width="${width}"`}`)
      .replace("</head>", "<style>body{margin:0}</style></head>")
      .replace(/([\d.]+)dvh/g, (_, share) => `${(Number(share) * (touch ? 844 : 900)) / 100}px`);
    await writeFile(
      join(out, `${name}-${width}.html`),
      touch ? html.replace(/\(pointer: ?coarse\)/g, "(min-width: 1px)") : html,
    );
  }
await rm(work, { recursive: true });
