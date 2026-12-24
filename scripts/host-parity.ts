// Checks that the pstack pack and the CPA usage reader still match the copies bundled with T3 Code.
// Usage: node scripts/host-parity.ts
// Compares with the T3 Code release that T3_API_URL names, or with HEAD of the checkout at T3_SOURCE.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { identity as cpa } from "../plugins/cpa/src/metadata.ts";
import { readPack } from "../plugins/pstack/scripts/pack.ts";

/** CPA releases whose usage reader differs from T3 Code's on purpose. */
const independentReaders: string[] = [];

const hostPack = "packages/pstack/";
const hostReader = "packages/usage-source-cliproxy/src/server.ts";
const root = resolve(import.meta.dirname, "..");
const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd, maxBuffer: 1 << 26 })).stdout;

async function cloneRelease(directory: string) {
  const { loadApi } = await import("../t3-api.ts");
  const { version } = (await loadApi("build")).release;
  const url = "https://github.com/ScriptedAlchemy/t3code.git";
  // The tree has the hash of every file, so this leaves out the contents.
  await git(directory, "clone", "--quiet", "--bare", "--depth=1", "--filter=blob:none", `--branch=v${version}`, url, ".")
    .catch((cause) => {
      throw new Error(`Cannot fetch T3 Code v${version}. For an unreleased build, set T3_SOURCE to its checkout.`, { cause });
    });
  return `v${version}`;
}

/** Paths and git blob hashes of the files T3 Code ships. It leaves out .gitignore and the statechart tests. */
async function hostFiles(host: string) {
  const tree = await git(host, "ls-tree", "-rz", "HEAD", hostPack);
  // Newer hosts install pstack exclusively from this repository.
  if (!tree) return undefined;
  const files = new Map<string, string>();
  for (const entry of tree.split("\0")) {
    const [, hash, path] = /^\d+ blob ([a-f0-9]+)\t(.+)$/s.exec(entry) ?? [];
    const name = path?.slice(hostPack.length);
    if (!hash || !name || (name !== "pack.json" && !name.startsWith("content/"))) continue;
    if (name.endsWith("/.gitignore") || name.startsWith("content/skills/statechart/scripts/test/")) continue;
    files.set(name.replace(/^content\//, ""), hash);
  }
  if (!files.has("pack.json")) throw new Error(`T3 Code has no ${hostPack}pack.json. Update this check.`);
  return files;
}

function pluginFiles() {
  const { index, data } = readPack(join(root, "plugins/pstack"));
  const bytes = Buffer.from(data, "base64");
  let offset = 0;
  const files = new Map(
    index.files.map(({ path, size }) => {
      const content = bytes.subarray(offset, (offset += size));
      return [path, createHash("sha1").update(`blob ${size}\0`).update(content).digest("hex")];
    }),
  );
  return { version: index.version, files };
}

/** The tokens that run, without types, comments, formatting or imports. */
function behavior(name: string, source: string) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true },
  });
  const file = ts.createSourceFile("reader.js", outputText, ts.ScriptTarget.ESNext, true);
  const tokens: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      if (ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith("."))
        throw new Error(`${name} imports ${node.moduleSpecifier.text}, which this check does not compare. Extend it.`);
      return;
    }
    const children = node.getChildren(file);
    if (children.length) children.forEach(visit);
    else if (node.getText(file)) tokens.push(node.getText(file));
  };
  visit(file);
  return tokens.filter((token, index) => token !== "," || !/^[)\]}]$/.test(tokens[index + 1] ?? ""));
}

const warn = (message: string) => console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : "Warning: "}${message}`);
const fail = (message: string) => {
  console.error(message);
  process.exitCode = 1;
};

async function checkPack(host: string, ref: string) {
  const theirs = await hostFiles(host);
  if (!theirs) return console.log(`${ref} does not bundle pstack. Skipping the pack comparison.`);
  const { version, files: ours } = pluginFiles();
  const changes = [
    ...[...theirs].flatMap(([path, hash]) =>
      !ours.has(path) ? [`  missing  ${path}`] : ours.get(path) !== hash ? [`  changed  ${path}`] : [],
    ),
    ...[...ours.keys()].filter((path) => !theirs.has(path)).map((path) => `  extra    ${path}`),
  ];
  if (!changes.length) return console.log(`pstack ${version} matches ${ref} (${ours.size} files).`);
  const bundled: { version: string } = JSON.parse(await git(host, "show", `HEAD:${hostPack}pack.json`));
  if (bundled.version !== version)
    return warn(`pstack ${version} is a different release from ${bundled.version} in ${ref}. ${changes.length} files differ.`);
  fail(`pstack ${version} differs from the same version in ${ref}:\n${changes.join("\n")}`);
}

async function checkReader(host: string, ref: string) {
  const path = "plugins/cpa/src/usage.ts";
  const ours = behavior(path, await readFile(join(root, path), "utf8"));
  const theirs = behavior(hostReader, await git(host, "show", `HEAD:${hostReader}`));
  const at = Array.from({ length: Math.max(ours.length, theirs.length) }).findIndex((_, i) => ours[i] !== theirs[i]);
  if (at < 0) return console.log(`The usage reader in ${cpa.releaseId} matches ${ref}.`);
  if (independentReaders.includes(cpa.releaseId))
    return warn(`The usage reader in ${cpa.releaseId} differs from ${ref} on purpose.`);
  const near = (tokens: string[]) => tokens.slice(Math.max(0, at - 8), at + 8).join(" ");
  fail(
    `The usage reader in ${cpa.releaseId} differs from ${ref}. The first difference:\n` +
      `  ${path}: ${near(ours)}\n  ${hostReader}: ${near(theirs)}`,
  );
}

const temp = await mkdtemp(join(tmpdir(), "t3-parity-"));
try {
  const source = process.env.T3_SOURCE;
  const ref = source ? `HEAD of ${source}` : await cloneRelease(temp);
  const host = source ? resolve(source) : temp;
  await checkPack(host, ref);
  await checkReader(host, ref);
} finally {
  await rm(temp, { recursive: true, force: true });
}
