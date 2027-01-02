/**
 * What a pull request is, worked out from the review the host already loaded: which files belong
 * together, which to read first, which names the change adds and where each is used, which files
 * repeat another, and where no test changed. Nothing here needs a code index or a connection.
 *
 * `buildDigest` takes the changed files and whatever of their text has been read so far. With no
 * text it still groups and orders by path; each file read adds names, imports and excerpts.
 */

export interface DigestInputFile {
  readonly path: string;
  readonly pathSide?: "left" | "right" | undefined;
  readonly changedRanges?:
    | ReadonlyArray<{
        readonly side: "left" | "right";
        readonly startLine: number;
        readonly endLine: number;
      }>
    | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly unresolvedThreads: number;
}

export type Role = "source" | "test" | "docs" | "config";

export interface AddedLine {
  readonly line: number;
  readonly text: string;
}

export interface DigestFile {
  readonly path: string;
  readonly name: string;
  readonly area: string;
  readonly role: Role;
  readonly additions: number;
  readonly deletions: number;
  readonly unresolvedThreads: number;
  readonly deleted: boolean;
  /** Every line is new: the change created the file. Known only once its text was read. */
  readonly created: boolean;
  /** False until the file's text was read, so its names and excerpt are unknown, not absent. */
  readonly read: boolean;
  /** Names this file is the first to carry, in the order it declares them. */
  readonly adds: ReadonlyArray<string>;
  /** Names another changed file adds that this file's added lines mention. */
  readonly uses: ReadonlyArray<string>;
  /** Existing top-level declarations whose bodies changed, when the file adds and uses nothing. */
  readonly edits: ReadonlyArray<string>;
  /** The largest run of added lines. */
  readonly excerpt: ReadonlyArray<AddedLine>;
  /** How many separate runs of added lines the file has. */
  readonly changes: number;
  /** The first added line, for opening the diff there. */
  readonly firstLine: number | null;
}

export interface DigestRow {
  readonly file: DigestFile;
  /**
   * The same file in a sibling area, with how many added lines the two share. Merged when the two
   * areas are read as one step, so this row stands for both files.
   */
  readonly twin?: {
    readonly file: DigestFile;
    readonly same: number;
    readonly differ: number;
    readonly merged: boolean;
  };
  /** Changed tests that exercise this file. */
  readonly tests: ReadonlyArray<DigestFile>;
}

export interface DigestStep {
  readonly kind: "code" | "tests" | "docs" | "config";
  /** One area, or two that carry the same change. */
  readonly areas: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<DigestRow>;
  /** Indexes of earlier steps this one imports from. */
  readonly uses: ReadonlyArray<number>;
  /** How many later steps import from this one. */
  readonly usedBy: number;
  /** A code step with additions and no changed test that exercises it. */
  readonly untested: boolean;
  readonly additions: number;
  readonly deletions: number;
}

export interface DigestName {
  readonly name: string;
  /** Declared at the top level of a file, rather than as a field of something. */
  readonly declared: boolean;
  /** The files that introduce it. More than one when each declares its own. */
  readonly origins: ReadonlyArray<string>;
  /** Every changed file whose added lines mention it: its origins, then the rest in reading order. */
  readonly files: ReadonlyArray<string>;
}

export interface Digest {
  readonly steps: ReadonlyArray<DigestStep>;
  readonly names: ReadonlyArray<DigestName>;
  readonly files: number;
  readonly areas: number;
  readonly additions: number;
  readonly deletions: number;
  /** Files whose text has not been read, out of those that could be. */
  readonly unread: number;
  readonly readable: number;
}

// The words every screen and document of this plugin counts, lists and shortens with.
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const listed = (items: ReadonlyArray<string>) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
export const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
export const areaLabel = (area: string) => (area === "" ? "Repository root" : area);

/** What a step of the reading order is called. */
export function stepTitle(step: DigestStep): string {
  if (step.kind === "tests") return "Other tests";
  if (step.kind === "docs") return "Docs";
  if (step.kind === "config") return "Settings and data";
  return step.areas.map(areaLabel).join(" and ");
}

const CODE_ROOTS = new Set([
  "apps",
  "packages",
  "plugins",
  "libs",
  "lib",
  "crates",
  "services",
  "modules",
  "cmd",
  "internal",
  "pkg",
  "tools",
  "examples",
  "src",
]);
const JS = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "astro"]);
const HASH_COMMENTS = new Set(["py", "rb", "sh", "bash", "zsh", "yaml", "yml", "toml", "ex", "exs"]);
const DOCS = new Set(["md", "mdx", "rst", "txt", "adoc"]);
const CONFIG = new Set([
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "lock",
  "ini",
  "env",
  "xml",
  "plist",
  "gradle",
  "properties",
  "snap",
]);
const MAX_EXCERPT = 14;
const MAX_TEXT = 600_000;

// Words a brand-new file would otherwise offer as names.
const KEYWORDS = new Set(
  (
    "abstract any as async await boolean break case catch class const constructor continue declare " +
    "default delete do else enum export extends false final finally for from function get if " +
    "implements import in instanceof interface is keyof let module namespace never new null number " +
    "object of package private protected public readonly require return satisfies set static string " +
    "super switch symbol this throw true try type typeof undefined unique unknown var void while " +
    "with yield def elif except lambda None pass raise self True False and not or func chan defer " +
    "fallthrough go goto map range select struct fn impl loop match mod mut pub ref trait use where " +
    "crate dyn unsafe move val fun override init nil guard protocol extension"
  ).split(" "),
);

// Field names too common to say how a change hangs together.
const GENERIC = new Set(
  (
    "args body children code config content context count data default description detail details " +
    "enabled error event file files flag handler index info input item items key kind label length " +
    "level limit line list message meta method mode name node offset options order output params " +
    "parent path payload props query reason request response result results role scope signal size " +
    "source state status style tag target text time title token total type url user value values"
  ).split(" "),
);

const extension = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const directory = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const withoutExtension = (path: string): string => {
  const ext = extension(path);
  return ext ? path.slice(0, -(ext.length + 1)) : path;
};

/** The part of a test's file name that names what it tests. */
function testStem(path: string): string | null {
  const name = withoutExtension(baseName(path));
  const stem = name
    .replace(/[._-](test|spec|tests|e2e|integration)$/i, "")
    .replace(/^(test|spec)[._-]/i, "")
    .replace(/Tests?$/, "");
  const inTestFolder = /(^|\/)(__tests__|tests?|spec|specs|e2e)\//i.test(path);
  return stem !== name || inTestFolder ? stem : null;
}

export function fileRole(path: string): Role {
  const ext = extension(path);
  const name = baseName(path);
  if (DOCS.has(ext) || /(^|\/)docs?\//i.test(path)) return "docs";
  if (testStem(path) !== null && !CONFIG.has(ext)) return "test";
  if (
    CONFIG.has(ext) ||
    name.startsWith(".") ||
    /\.config\.[a-z]+$/i.test(name) ||
    /^(Dockerfile|Makefile|LICENSE|CODEOWNERS)/.test(name)
  )
    return "config";
  return "source";
}

/** The package or top folder a path belongs to. A root file has none. */
export function fileArea(path: string): string {
  const parts = path.split("/");
  if (parts.length === 1) return "";
  if (CODE_ROOTS.has(parts[0]!) && parts.length > 2) return `${parts[0]}/${parts[1]}`;
  return parts[0]!;
}

/**
 * Areas for a set of paths. One that holds most of a large change is split a folder deeper, so a
 * repository without packages still reads in parts.
 */
function assignAreas(paths: ReadonlyArray<string>): Map<string, string> {
  const areas = new Map(paths.map((path) => [path, fileArea(path)]));
  for (let pass = 0; pass < 3; pass++) {
    const sizes = new Map<string, number>();
    for (const area of areas.values()) sizes.set(area, (sizes.get(area) ?? 0) + 1);
    const crowded = [...sizes].find(
      ([area, size]) => area !== "" && size > 8 && size > paths.length * 0.6,
    )?.[0];
    if (crowded === undefined) break;
    const depth = crowded.split("/").length;
    let split = false;
    for (const path of paths) {
      if (areas.get(path) !== crowded) continue;
      const parts = path.split("/");
      if (parts.length > depth + 1) {
        areas.set(path, parts.slice(0, depth + 1).join("/"));
        split = true;
      }
    }
    if (!split) break;
  }
  return areas;
}

/** Code with comments blanked and string contents removed. Dotted strings survive as names. */
function scanCode(
  lines: ReadonlyArray<string>,
  ext: string,
): { readonly code: string[]; readonly dotted: Array<Set<string>> } {
  const hash = HASH_COMMENTS.has(ext);
  const code: string[] = [];
  const dotted: Array<Set<string>> = [];
  let block = false;
  for (const line of lines) {
    let out = "";
    const found = new Set<string>();
    let index = 0;
    while (index < line.length) {
      const char = line[index]!;
      const next = line[index + 1];
      if (block) {
        if (char === "*" && next === "/") {
          block = false;
          index += 2;
        } else index++;
        continue;
      }
      if (!hash && char === "/" && next === "*") {
        block = true;
        index += 2;
        continue;
      }
      if ((!hash && char === "/" && next === "/") || (hash && char === "#")) break;
      if (char === '"' || char === "'" || char === "`") {
        let end = index + 1;
        while (end < line.length && line[end] !== char) end += line[end] === "\\" ? 2 : 1;
        const text = line.slice(index + 1, end);
        if (/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/.test(text)) found.add(text);
        // A quoted key keeps its place, so a declaration can be recognised at the line's start.
        out += `${char}${found.has(text) ? text : ""}${char}`;
        index = end + 1;
        continue;
      }
      out += char;
      index++;
    }
    code.push(out);
    dotted.push(found);
  }
  return { code, dotted };
}

const identifiers = (text: string): string[] => text.match(/[A-Za-z_$][\w$]*/g) ?? [];

const TOP_LEVEL: ReadonlyArray<RegExp> = [
  // TypeScript and JavaScript
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
  // Python, Ruby, Elixir
  /^(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^(?:defmodule|module)\s+([A-Za-z_][\w.]*)/,
  // Go
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  // Rust
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
  /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union|mod|static|const)\s+(?:mut\s+)?([A-Za-z_]\w*)/,
  // Swift, Kotlin, Java, C#
  /^(?:(?:public|private|internal|open|final|abstract|sealed|data|static)\s+)*(?:class|struct|protocol|interface|object|record|enum|extension)\s+([A-Za-z_]\w*)/,
  /^(?:(?:public|private|internal|open|final|override|static|suspend)\s+)*(?:func|fun)\s+([A-Za-z_]\w*)/,
];
const MEMBER =
  /^\s+(?:(?:public|private|protected|static|readonly|override|async)\s+)*(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\??\s*(?::|\(.*\)\s*(?::[^{]*)?\{\s*$)/;
const LOCAL = /^\s+(?:const|let|var)\s+(?:([A-Za-z_$][\w$]*)|[{[]([^=]*)[}\]])/;

function topLevelName(code: string): string | null {
  for (const pattern of TOP_LEVEL) {
    const name = pattern.exec(code)?.[1];
    if (name) return name;
  }
  return null;
}

interface Scanned {
  readonly file: DigestInputFile;
  readonly ext: string;
  readonly role: Role;
  readonly added: ReadonlyArray<AddedLine>;
  /** Added lines as code, in step with `added`. */
  readonly addedCode: ReadonlyArray<string>;
  readonly addedNames: ReadonlySet<string>;
  readonly oldNames: ReadonlySet<string>;
  /** Names declared on added lines at the top level, in order. */
  readonly declared: ReadonlyArray<string>;
  /** Names declared on added lines as a member or a dotted key, in order. */
  readonly members: ReadonlyArray<string>;
  readonly locals: ReadonlySet<string>;
  readonly imports: ReadonlyArray<string>;
  readonly edits: ReadonlyArray<string>;
  readonly runs: ReadonlyArray<ReadonlyArray<AddedLine>>;
  readonly created: boolean;
}

function scanFile(file: DigestInputFile, text: string | undefined): Scanned | null {
  if (text === undefined || text.length > MAX_TEXT || file.pathSide === "left") return null;
  const ranges = (file.changedRanges ?? []).filter((range) => range.side === "right");
  const ext = extension(file.path);
  const role = fileRole(file.path);
  const lines = text.split(/\r\n|\r|\n/);
  const isAdded = new Uint8Array(lines.length + 2);
  for (const range of ranges)
    for (let line = range.startLine; line <= Math.min(range.endLine, lines.length); line++)
      isAdded[line] = 1;
  const scanned = scanCode(lines, ext);
  const added: AddedLine[] = [];
  const addedCode: string[] = [];
  const addedNames = new Set<string>();
  const oldNames = new Set<string>();
  const declared: string[] = [];
  const members: string[] = [];
  const locals = new Set<string>();
  const edits: string[] = [];
  const runs: AddedLine[][] = [];
  const declares = role === "source" || role === "test";
  let enclosing: string | null = null;
  let previousAdded = false;
  // Open brackets, so a `name:` line is read as a field only inside braces, not among parameters.
  const open: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    const code = scanned.code[index]!;
    const inBraces = open.at(-1) === "{";
    for (const char of code) {
      if (char === "(" || char === "[" || char === "{") open.push(char);
      else if (char === ")" || char === "]" || char === "}") open.pop();
    }
    const names = [...identifiers(code), ...scanned.dotted[index]!];
    const top = topLevelName(code);
    if (isAdded[line] !== 1) {
      for (const name of names) oldNames.add(name);
      if (top) enclosing = top;
      previousAdded = false;
      continue;
    }
    const entry = { line, text: lines[index]! };
    added.push(entry);
    addedCode.push(code);
    if (previousAdded) runs.at(-1)!.push(entry);
    else runs.push([entry]);
    previousAdded = true;
    for (const name of names) addedNames.add(name);
    if (top) {
      // Prose and settings declare nothing, whatever a line happens to look like.
      if (declares) declared.push(top);
      enclosing = top;
      continue;
    }
    // A comment belongs to what follows it, which this line cannot know.
    if (!declares || code.trim() === "") continue;
    if (enclosing && !edits.includes(enclosing)) edits.push(enclosing);
    const local = LOCAL.exec(code);
    if (local) {
      for (const name of identifiers(local[1] ?? local[2] ?? "")) locals.add(name);
      continue;
    }
    const member = inBraces ? MEMBER.exec(code) : null;
    const memberName = member?.[1] ?? member?.[2] ?? member?.[3];
    if (memberName && !KEYWORDS.has(memberName) && !GENERIC.has(memberName))
      members.push(memberName);
  }
  // A declaration that only moved or changed its first line is an edit, not a new name.
  const fresh = (name: string) => !oldNames.has(name);
  return {
    file,
    ext,
    role,
    added,
    addedCode,
    addedNames,
    oldNames,
    declared: [...new Set(declared.filter(fresh))],
    members: [...new Set(members.filter(fresh))],
    locals,
    imports: role === "docs" || role === "config" ? [] : importSpecifiers(text, ext),
    edits: [...edits, ...declared.filter((name) => !fresh(name))].filter(
      (name, index, all) => all.indexOf(name) === index,
    ),
    runs,
    created:
      added.length > 0 && lines.every((content, index) => isAdded[index + 1] === 1 || content === ""),
  };
}

function importSpecifiers(text: string, ext: string): string[] {
  const found: string[] = [];
  if (JS.has(ext)) {
    for (const match of text.matchAll(
      /(?:^|\n)\s*(?:import|export)\s[^;'"`]{0,1200}?from\s*["']([^"']+)["']/g,
    ))
      found.push(match[1]!);
    for (const match of text.matchAll(/(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g))
      found.push(match[1]!);
    for (const match of text.matchAll(/(?:^|\n)\s*import\s*["']([^"']+)["']/g))
      found.push(match[1]!);
  } else if (ext === "py") {
    for (const match of text.matchAll(/(?:^|\n)\s*from\s+([.\w]+)\s+import\s/g))
      found.push(`py:${match[1]!}`);
    for (const match of text.matchAll(/(?:^|\n)\s*import\s+([\w.]+)/g)) found.push(`py:${match[1]!}`);
  }
  return found;
}

/** The changed file an import names, when exactly one fits. */
function resolveImport(
  from: string,
  specifier: string,
  byStem: ReadonlyMap<string, ReadonlyArray<string>>,
  stems: ReadonlyArray<readonly [stem: string, path: string]>,
): string | null {
  const one = (paths: ReadonlyArray<string> | undefined) =>
    paths?.length === 1 && paths[0] !== from ? paths[0]! : null;
  if (specifier.startsWith("py:")) {
    const module = specifier.slice(3);
    const dots = /^\.*/.exec(module)![0].length;
    const tail = module.slice(dots).split(".").filter(Boolean).join("/");
    if (tail === "") return null;
    if (dots > 0) {
      const parts = directory(from).split("/");
      const base = parts.slice(0, parts.length - (dots - 1)).join("/");
      return one(byStem.get(base ? `${base}/${tail}` : tail));
    }
    return one(stems.filter(([stem]) => stem === tail || stem.endsWith(`/${tail}`)).map(([, path]) => path));
  }
  if (specifier.startsWith(".")) {
    const parts = directory(from).split("/").filter(Boolean);
    for (const part of specifier.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== "." && part !== "") parts.push(part);
    }
    const target = parts.join("/");
    return (
      one(byStem.get(target)) ??
      one(byStem.get(withoutExtension(target))) ??
      one(byStem.get(`${target}/index`))
    );
  }
  // A package import: its name has to be a folder of the file, and the rest has to end its path.
  const parts = specifier.split("/");
  const scoped = specifier.startsWith("@");
  const packageName = scoped ? parts[1] : parts[0];
  const rest = parts.slice(scoped ? 2 : 1).map((part, index, all) =>
    index === all.length - 1 ? withoutExtension(part) || part : part,
  );
  if (!packageName) return null;
  const inPackage = stems.filter(([stem]) => `/${stem}/`.includes(`/${packageName}/`));
  const matches = inPackage.filter(([stem]) => {
    const tail = stem.slice(`/${stem}`.lastIndexOf(`/${packageName}/`) + packageName.length + 1);
    const inner = tail.replace(/^(src|lib|dist)\//, "");
    if (rest.length === 0) return inner === "index" || inner === "main";
    const wanted = rest.join("/");
    return inner === wanted || inner === `${wanted}/index` || inner.endsWith(`/${wanted}`);
  });
  return one(matches.map(([, path]) => path));
}

/**
 * Items in an order where each comes after what it depends on. Of those ready, the one the most
 * others depend on goes first, then the given order. A cycle has no first item, so it opens at the
 * item with the fewest unmet needs.
 */
export function dependencyOrder<T>(
  items: ReadonlyArray<T>,
  dependsOn: (item: T) => Iterable<T>,
): T[] {
  const position = new Map(items.map((item, index) => [item, index]));
  const waiting = new Map(
    items.map((item) => [
      item,
      new Set([...dependsOn(item)].filter((other) => other !== item && position.has(other))),
    ]),
  );
  // Of the items that are ready, the one most others build on comes first.
  const dependents = new Map<T, number>(items.map((item) => [item, 0]));
  for (const needs of waiting.values())
    for (const other of needs) dependents.set(other, dependents.get(other)! + 1);
  const ordered: T[] = [];
  while (waiting.size > 0) {
    let next: T | undefined;
    let fewest = Infinity;
    for (const [item, needs] of waiting) {
      if (
        needs.size < fewest ||
        (needs.size === fewest && dependents.get(item)! > dependents.get(next as T)!)
      ) {
        fewest = needs.size;
        next = item;
      }
    }
    const chosen = next as T;
    ordered.push(chosen);
    waiting.delete(chosen);
    for (const needs of waiting.values()) needs.delete(chosen);
  }
  return ordered;
}

/** The changed source file a test exercises: one it imports, else one it is named after. */
function testSubject(
  test: string,
  imported: ReadonlyArray<string>,
  sources: ReadonlyArray<string>,
): string | null {
  const stem = testStem(test);
  const named = (paths: ReadonlyArray<string>) =>
    stem === null ? [] : paths.filter((path) => withoutExtension(baseName(path)) === stem);
  const importedNamed = named(imported);
  if (importedNamed.length === 1) return importedNamed[0]!;
  if (imported.length === 1) return imported[0]!;
  const sameFolder = named(sources).filter(
    (path) => directory(path) === directory(test).replace(/\/(__tests__|tests?|spec)$/i, ""),
  );
  if (sameFolder.length === 1) return sameFolder[0]!;
  const anywhere = named(sources);
  return anywhere.length === 1 ? anywhere[0]! : null;
}

function excerptOf(runs: ReadonlyArray<ReadonlyArray<AddedLine>>): AddedLine[] {
  let largest: ReadonlyArray<AddedLine> = [];
  for (const run of runs) if (run.length > largest.length) largest = run;
  const lines = largest.slice(0, MAX_EXCERPT);
  const indent = Math.min(
    ...lines.filter((entry) => entry.text.trim() !== "").map((entry) => /^\s*/.exec(entry.text)![0].length),
  );
  return lines.map((entry) => ({
    line: entry.line,
    text: Number.isFinite(indent) ? entry.text.slice(indent) : entry.text,
  }));
}

export function buildDigest(
  input: ReadonlyArray<DigestInputFile>,
  texts: ReadonlyMap<string, string>,
): Digest {
  const paths = input.map((file) => file.path);
  const areaOf = assignAreas(paths);
  const roleOf = new Map(paths.map((path) => [path, fileRole(path)]));
  const scans = new Map<string, Scanned>();
  for (const file of input) {
    const scanned = scanFile(file, texts.get(file.path));
    if (scanned) scans.set(file.path, scanned);
  }

  // Imports between changed files.
  const byStem = new Map<string, string[]>();
  for (const path of paths) {
    const stem = withoutExtension(path);
    byStem.set(stem, [...(byStem.get(stem) ?? []), path]);
  }
  const stems = paths.map((path) => [withoutExtension(path), path] as const);
  const importsOf = new Map<string, string[]>();
  for (const [path, scanned] of scans) {
    const targets = new Set<string>();
    for (const specifier of scanned.imports) {
      const target = resolveImport(path, specifier, byStem, stems);
      if (target) targets.add(target);
    }
    importsOf.set(path, [...targets]);
  }

  const isCode = (path: string) => roleOf.get(path) === "source";
  const sources = paths.filter(isCode);
  const tests = paths.filter((path) => roleOf.get(path) === "test");
  const subjectOf = new Map<string, string>();
  for (const test of tests) {
    const subject = testSubject(test, (importsOf.get(test) ?? []).filter(isCode), sources);
    if (subject) subjectOf.set(test, subject);
  }
  const testedByImport = new Set(tests.flatMap((test) => (importsOf.get(test) ?? []).filter(isCode)));
  for (const subject of subjectOf.values()) testedByImport.add(subject);

  // Files that repeat another: the same path under a different area, with mostly the same lines.
  const innerPath = (path: string) => {
    const area = areaOf.get(path)!;
    return area === "" ? path : path.slice(area.length + 1);
  };
  const twinOf = new Map<string, { readonly path: string; readonly same: number; readonly differ: number }>();
  const byInner = new Map<string, string[]>();
  for (const path of sources) byInner.set(innerPath(path), [...(byInner.get(innerPath(path)) ?? []), path]);
  for (const group of byInner.values()) {
    if (group.length !== 2) continue;
    const [first, second] = group as [string, string];
    const left = scans.get(first);
    const right = scans.get(second);
    if (!left || !right || areaOf.get(first) === areaOf.get(second)) continue;
    const counts = new Map<string, number>();
    for (const entry of left.added) {
      const key = entry.text.trim();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let same = 0;
    let rightTotal = 0;
    for (const entry of right.added) {
      const key = entry.text.trim();
      if (!key) continue;
      rightTotal++;
      const remaining = counts.get(key) ?? 0;
      if (remaining > 0) {
        same++;
        counts.set(key, remaining - 1);
      }
    }
    const leftTotal = left.added.filter((entry) => entry.text.trim()).length;
    const larger = Math.max(leftTotal, rightTotal);
    if (larger === 0 || same * 2 < larger) continue;
    twinOf.set(first, { path: second, same, differ: larger - same });
    twinOf.set(second, { path: first, same, differ: larger - same });
  }

  // Areas whose code files all repeat another area's are read as one step.
  const codeAreas = [...new Set(sources.map((path) => areaOf.get(path)!))];
  const mergedInto = new Map<string, string>();
  for (const area of codeAreas) {
    if (mergedInto.has(area)) continue;
    const own = sources.filter((path) => areaOf.get(path) === area);
    const partners = new Set(own.map((path) => twinOf.get(path)?.path).map((path) => path && areaOf.get(path)));
    const partner = partners.size === 1 ? [...partners][0] : undefined;
    if (!partner || mergedInto.has(partner) || [...mergedInto.values()].includes(partner)) continue;
    const theirs = sources.filter((path) => areaOf.get(path) === partner);
    if (theirs.length === own.length && theirs.every((path) => twinOf.has(path)))
      mergedInto.set(partner, area);
  }
  const groupOf = (path: string) => {
    const area = areaOf.get(path)!;
    return mergedInto.get(area) ?? area;
  };
  const groups = [...new Set(sources.map(groupOf))];
  const groupImports = new Map<string, Set<string>>(groups.map((group) => [group, new Set()]));
  for (const path of sources)
    for (const target of importsOf.get(path) ?? [])
      if (isCode(target) && groupOf(target) !== groupOf(path))
        groupImports.get(groupOf(path))!.add(groupOf(target));
  const orderedGroups = dependencyOrder(groups, (group) => groupImports.get(group)!);

  const orderedSources: string[] = [];
  for (const group of orderedGroups) {
    const own = sources.filter((path) => groupOf(path) === group && !mergedInto.has(areaOf.get(path)!));
    orderedSources.push(
      ...dependencyOrder(own, (path) => (importsOf.get(path) ?? []).filter((target) => own.includes(target))),
    );
  }
  const shadowed = sources.filter((path) => mergedInto.has(areaOf.get(path)!));
  const attached = (subject: string) => tests.filter((test) => subjectOf.get(test) === subject);
  const loose = tests.filter((test) => !subjectOf.has(test));
  const reading = [
    ...orderedSources.flatMap((path) => {
      const twin = twinOf.get(path)?.path;
      return [path, ...(twin && shadowed.includes(twin) ? [twin] : []), ...attached(path)];
    }),
    ...shadowed.filter((path) => !twinOf.has(path)),
    ...shadowed.flatMap(attached),
    ...loose,
    ...paths.filter((path) => roleOf.get(path) === "docs"),
    ...paths.filter((path) => roleOf.get(path) === "config"),
  ];
  const place = new Map(reading.map((path, index) => [path, index]));

  // Names: what the change declares. A top-level name belongs to the files that declare it; a
  // field belongs to the first file in reading order to declare it.
  const scannedInOrder = reading.flatMap((path) => (scans.has(path) ? [scans.get(path)!] : []));
  const originsOf = new Map<string, string[]>();
  for (const scanned of scannedInOrder)
    for (const name of scanned.declared)
      originsOf.set(name, [...(originsOf.get(name) ?? []), scanned.file.path]);
  const topLevel = new Set(originsOf.keys());
  const mentions = new Map<string, string[]>();
  for (const scanned of scannedInOrder) {
    const path = scanned.file.path;
    for (const name of scanned.addedNames) {
      if (name.length < 3 || KEYWORDS.has(name) || scanned.locals.has(name)) continue;
      const origins = originsOf.get(name);
      if (!topLevel.has(name)) {
        // A field counts where it is new to the file, from the file that declares it onward.
        if (scanned.oldNames.has(name) || GENERIC.has(name)) continue;
        if (!origins && !scanned.members.includes(name)) continue;
        if (!origins) originsOf.set(name, [path]);
      } else if (
        origins!.length > 1 &&
        !origins!.includes(path) &&
        // Several files declare it: a use counts only from a file that imports one of them.
        !(importsOf.get(path) ?? []).some((target) => origins!.includes(target))
      )
        continue;
      mentions.set(name, [...(mentions.get(name) ?? []), path]);
    }
  }
  const names: DigestName[] = [];
  const addsOf = new Map<string, string[]>();
  const usesOf = new Map<string, string[]>();
  for (const [name, mentioned] of mentions) {
    const origins = originsOf.get(name)!;
    const others = mentioned.filter((path) => !origins.includes(path));
    // A field nobody else mentions says nothing about how the change hangs together.
    if (!topLevel.has(name) && others.length === 0) continue;
    names.push({ name, declared: topLevel.has(name), origins, files: [...origins, ...others] });
    for (const path of origins) addsOf.set(path, [...(addsOf.get(path) ?? []), name]);
    for (const path of others) usesOf.set(path, [...(usesOf.get(path) ?? []), name]);
  }
  names.sort(
    (left, right) =>
      right.files.length - left.files.length ||
      place.get(left.origins[0]!)! - place.get(right.origins[0]!)! ||
      left.name.localeCompare(right.name),
  );
  const spread = new Map(names.map((entry) => [entry.name, entry.files.length]));

  const files = new Map<string, DigestFile>();
  for (const file of input) {
    const scanned = scans.get(file.path);
    const declaredOrder = scanned ? [...scanned.declared, ...scanned.members] : [];
    const adds = (addsOf.get(file.path) ?? []).sort(
      (left, right) => declaredOrder.indexOf(left) - declaredOrder.indexOf(right),
    );
    const uses = (usesOf.get(file.path) ?? []).sort(
      (left, right) =>
        Number(topLevel.has(right)) - Number(topLevel.has(left)) ||
        spread.get(right)! - spread.get(left)!,
    );
    files.set(file.path, {
      path: file.path,
      name: baseName(file.path),
      area: areaOf.get(file.path)!,
      role: roleOf.get(file.path)!,
      additions: file.additions,
      deletions: file.deletions,
      unresolvedThreads: file.unresolvedThreads,
      deleted: file.pathSide === "left",
      created: scanned?.created ?? false,
      read: scanned !== undefined,
      adds,
      uses,
      edits: adds.length + uses.length === 0 ? (scanned?.edits.slice(0, 3) ?? []) : [],
      excerpt: scanned ? excerptOf(scanned.runs) : [],
      changes: scanned?.runs.length ?? 0,
      firstLine: scanned?.added[0]?.line ?? null,
    });
  }

  const steps: DigestStep[] = [];
  const stepOfGroup = new Map<string, number>();
  const total = (rows: ReadonlyArray<DigestRow>, key: "additions" | "deletions") =>
    rows.reduce(
      (sum, row) =>
        sum +
        row.file[key] +
        (row.twin?.merged ? row.twin.file[key] : 0) +
        row.tests.reduce((t, test) => t + test[key], 0),
      0,
    );
  for (const group of orderedGroups) {
    const own = orderedSources.filter((path) => groupOf(path) === group);
    const partnerArea = [...mergedInto].find(([, into]) => into === group)?.[0];
    const rows: DigestRow[] = own.map((path) => {
      const twin = twinOf.get(path);
      const merged = twin !== undefined && shadowed.includes(twin.path);
      // Unmerged, the later of the two says which earlier file it repeats.
      const shown = twin && (merged || place.get(twin.path)! < place.get(path)!) ? twin : undefined;
      return {
        file: files.get(path)!,
        ...(shown && {
          twin: { file: files.get(shown.path)!, same: shown.same, differ: shown.differ, merged },
        }),
        tests: [...attached(path), ...(merged ? attached(twin.path) : [])].map(
          (test) => files.get(test)!,
        ),
      };
    });
    const covered = rows.some(
      (row) =>
        row.tests.length > 0 ||
        testedByImport.has(row.file.path) ||
        (row.twin?.merged === true && testedByImport.has(row.twin.file.path)),
    );
    stepOfGroup.set(group, steps.length);
    steps.push({
      kind: "code",
      areas: partnerArea ? [group, partnerArea] : [group],
      rows,
      uses: [...groupImports.get(group)!]
        .map((other) => stepOfGroup.get(other))
        .filter((index): index is number => index !== undefined)
        .sort((a, b) => a - b),
      usedBy: 0,
      untested: !covered && rows.some((row) => row.file.additions > 0),
      additions: total(rows, "additions"),
      deletions: total(rows, "deletions"),
    });
  }
  for (const [index, step] of steps.entries()) {
    const usedBy = steps.filter((other) => other.uses.includes(index)).length;
    steps[index] = { ...step, usedBy };
  }
  const plain = (kind: DigestStep["kind"], group: ReadonlyArray<string>) => {
    if (group.length === 0) return;
    const rows = group.map((path) => ({ file: files.get(path)!, tests: [] }));
    steps.push({
      kind,
      areas: [...new Set(group.map((path) => areaOf.get(path)!))],
      rows,
      uses: [],
      usedBy: 0,
      untested: false,
      additions: total(rows, "additions"),
      deletions: total(rows, "deletions"),
    });
  };
  plain("tests", loose);
  plain("docs", paths.filter((path) => roleOf.get(path) === "docs"));
  plain("config", paths.filter((path) => roleOf.get(path) === "config"));

  const readable = input.filter((file) => file.pathSide !== "left").length;
  return {
    steps,
    names,
    files: input.length,
    areas: new Set(paths.map((path) => areaOf.get(path)!)).size,
    additions: input.reduce((sum, file) => sum + file.additions, 0),
    deletions: input.reduce((sum, file) => sum + file.deletions, 0),
    unread: readable - input.filter((file) => scans.has(file.path)).length,
    readable,
  };
}

/** Where a name appears in a file's added lines, first match first. */
export function nameMentions(
  name: string,
  file: Pick<DigestInputFile, "path" | "changedRanges" | "pathSide">,
  text: string | undefined,
): AddedLine[] {
  if (text === undefined || file.pathSide === "left") return [];
  const lines = text.split(/\r\n|\r|\n/);
  const wordLike = /^[A-Za-z_$][\w$]*$/.test(name);
  const found: AddedLine[] = [];
  for (const range of (file.changedRanges ?? []).filter((entry) => entry.side === "right"))
    for (let line = range.startLine; line <= Math.min(range.endLine, lines.length); line++) {
      const content = lines[line - 1]!;
      if (wordLike ? identifiers(content).includes(name) : content.includes(name))
        found.push({ line, text: content.trim() });
    }
  return found;
}
