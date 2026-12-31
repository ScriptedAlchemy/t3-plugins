// Every plugin works the same on desktop and on phones. T3 Code decides where each surface can be
// shown. A plugin's browser code must also work at a phone's width and with touch.
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { loadApi } from "../t3-api.ts";

type Assert = (release: unknown) => void;

/** The releases in a built release file: itself, or one for each platform. */
export function releasesIn(file: unknown): unknown[] {
  if (typeof file === "object" && file !== null && "variants" in file && Array.isArray(file.variants))
    return file.variants.map((variant: { release?: unknown }) => variant.release);
  return [file];
}

/**
 * Throws unless T3 Code shows every surface of the release on web, desktop, iOS and Android, in
 * compact and expanded layouts. T3 Code owns that list, so a new surface kind needs no change here.
 */
export async function loadSurfaceParity(): Promise<Assert> {
  const { assertPluginSurfaceParity } = await loadApi("surface-parity").catch((cause) => {
    throw new Error(
      "This T3 API has no surface-parity module, so plugin parity cannot be checked. Use a T3 Code release that has it.",
      { cause },
    );
  });
  return assertPluginSurfaceParity;
}

export function checkSurfaceParity(name: string, file: unknown, assert: Assert): void {
  for (const release of releasesIn(file)) {
    try {
      assert(release);
    } catch (error) {
      throw new Error(`${name} is not the same on desktop and mobile: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
}

/** Browser code that works only at a desk. Navigate through T3 Code's own actions instead. */
const deskOnly: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwindow\.open\s*\(/, "window.open opens a desktop window"],
  [/["']_blank["']/, "a new-window link leaves the host"],
  [/\bopen (?:it |this )?(?:on|in) (?:the |your )?desktop\b/i, "an open-on-desktop substitute"],
  [/\bonMouse(?:Enter|Over|Leave|Move)\b/, "a mouse-only handler; use pointer events"],
  [/\bonDoubleClick\b/, "a double click has no touch equivalent"],
];

/** Every `:hover` in a stylesheet with controls must come with a touch size. */
const touchSize = /@media\s*\(\s*pointer\s*:\s*coarse\s*\)[^{]*\{[^]*?min-height:\s*(?:2\.75rem|44px)/;

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

const scripts = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const styles = [".css", ".scss", ".sass", ".less"];

async function sources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && [...scripts, ...styles].includes(extname(entry.name)))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !/\.(test|d)\.[cm]?[jt]sx?$/.test(file))
    .sort();
}

/**
 * Finds code in a plugin's src that would work only with a mouse or only on a desktop. A companion
 * built elsewhere ships minified bundles, so its publisher runs this kind of check on its source.
 */
export async function findDeskOnlyCode(root: string, slug: string): Promise<Finding[]> {
  const directory = join(root, "plugins", slug, "src");
  const findings: Finding[] = [];
  for (const file of await sources(directory)) {
    const text = await readFile(file, "utf8");
    const name = relative(root, file);
    if (styles.includes(extname(file))) {
      if (/cursor:\s*pointer/.test(text) && !touchSize.test(text))
        findings.push({ file: name, line: 1, reason: "controls without a 44 px size for (pointer: coarse)" });
      continue;
    }
    for (const [index, line] of text.split("\n").entries())
      for (const [pattern, reason] of deskOnly)
        if (pattern.test(line)) findings.push({ file: name, line: index + 1, reason });
  }
  return findings;
}
