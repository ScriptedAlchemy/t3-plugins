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
for (const name of ["16", "16-selected", "48", "16-ready", "16-done"])
  for (const touch of [false, true]) {
    // The page has no screen of its own, so a share of the screen becomes a share of the usual phone.
    const html = page
      .replace("<html", `<html lang="en" data-case="${name}"`)
      .replace("</head>", "<style>body{margin:0}</style></head>")
      .replace(/([\d.]+)dvh/g, (_, share) => `${Number(share) * 8.44}px`);
    await writeFile(
      join(out, `${name}${touch ? "-touch" : ""}.html`),
      touch ? html.replace(/\(pointer: ?coarse\)/g, "(min-width: 1px)") : html,
    );
  }
await rm(work, { recursive: true });
