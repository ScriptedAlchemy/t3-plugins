// Checks that the CPA usage reader still matches the copy bundled with T3 Code.
// Usage: node scripts/host-parity.ts
// Compares with the T3 Code release that T3_API_URL names, or with HEAD of the checkout at T3_SOURCE.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { identity as cpa } from "../plugins/cpa/src/metadata.ts";

/** CPA releases whose usage reader differs from T3 Code's on purpose. */
const independentReaders: string[] = [];

const hostReader = "packages/usage-source-cliproxy/src/server.ts";
const root = resolve(import.meta.dirname, "..");
const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd, maxBuffer: 1 << 26 })).stdout;

async function cloneRelease(directory: string) {
  const { loadApi } = await import("../t3-api.ts");
  const { version } = (await loadApi("build")).release;
  const url = "https://github.com/ScriptedAlchemy/t3code.git";
  // Git fetches the one file this reads when it is needed.
  await git(directory, "clone", "--quiet", "--bare", "--depth=1", "--filter=blob:none", `--branch=v${version}`, url, ".")
    .catch((cause) => {
      throw new Error(`Cannot fetch T3 Code v${version}. For an unreleased build, set T3_SOURCE to its checkout.`, { cause });
    });
  return `v${version}`;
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

async function checkReader(host: string, ref: string) {
  if (!(await git(host, "ls-tree", "--name-only", "HEAD", "--", hostReader)).trim()) {
    console.log(`${ref} has no bundled CPA reader to compare.`);
    return;
  }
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
  await checkReader(host, ref);
} finally {
  await rm(temp, { recursive: true, force: true });
}
