import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "@rstest/core";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
let host: string;
let reader: string;
let content: string;

async function parity() {
  const git = (...args: string[]) => run("git", ["-c", "core.autocrlf=false", ...args], { cwd: host });
  await git("add", "--all", "--force");
  await git("-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "host");
  const { GITHUB_ACTIONS: _, ...env } = process.env;
  return run(process.execPath, [join(root, "scripts/host-parity.ts")], { env: { ...env, T3_SOURCE: host } }).then(
    ({ stdout }) => ({ ok: true, output: stdout }),
    ({ stdout, stderr }) => ({ ok: false, output: `${stdout}${stderr}` }),
  );
}
async function edit(path: string, change: (text: string) => string) {
  const before = await readFile(path, "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  await writeFile(path, after);
}

// A disposable T3 Code checkout with the plugins' own files in the bundled locations.
beforeEach(async () => {
  host = await mkdtemp(join(tmpdir(), "t3-parity-host-"));
  content = join(host, "packages/pstack/content");
  reader = join(host, "packages/usage-source-cliproxy/src/server.ts");
  await mkdir(resolve(reader, ".."), { recursive: true });
  await cp(join(root, "plugins/pstack/content"), content, { recursive: true });
  await cp(join(root, "plugins/pstack/pack.json"), join(host, "packages/pstack/pack.json"));
  await cp(join(root, "plugins/cpa/src/usage.ts"), reader);
  await run("git", ["init", "-q"], { cwd: host });
});
afterEach(() => rm(host, { recursive: true, force: true }));

test("ignores test files, imports and formatting", async () => {
  await mkdir(join(content, "skills/statechart/scripts/test"), { recursive: true });
  await writeFile(join(content, "skills/statechart/scripts/test/chart.test.ts"), "");
  await writeFile(join(content, ".gitignore"), "*.log\n");
  await edit(reader, (text) =>
    `// Bundled reader\n${text.replaceAll("t3_api/", "@t3tools/").replaceAll("\n  ", "\n      ").replaceAll(",\n", "\n,\n")}`,
  );
  const { ok, output } = await parity();
  expect(output.match(/ matches HEAD/g)).toHaveLength(2);
  expect(ok).toBe(true);
});

test("names dropped, changed and extra pack files and the changed reader code", async () => {
  await writeFile(join(content, "skills/how/dropped.md"), "Only in T3 Code");
  await appendFile(join(content, "roles.json"), "\n");
  await rm(join(content, "LICENSE"));
  await edit(reader, (text) => text.replace("disabled: Schema.optional(Schema.Boolean)", "disabled: Schema.Boolean"));
  const { ok, output } = await parity();
  expect(ok).toBe(false);
  expect(output).toContain("missing  skills/how/dropped.md");
  expect(output).toContain("changed  roles.json");
  expect(output).toContain("extra    LICENSE");
  expect(output).toMatch(/server\.ts: .*disabled : Schema \. Boolean/);
});

test("allows a different pstack version", async () => {
  await edit(join(host, "packages/pstack/pack.json"), (text) => text.replace(/"version": ".*?"/, '"version": "9.0.0"'));
  await appendFile(join(content, "roles.json"), "\n");
  const { ok, output } = await parity();
  expect(output).toContain("different release from 9.0.0");
  expect(ok).toBe(true);
});

test("still checks CPA when the host no longer bundles pstack", async () => {
  await rm(join(host, "packages/pstack"), { recursive: true });
  const result = await parity();
  expect(result.ok).toBe(true);
  expect(result.output).toContain("does not bundle pstack");
  expect(result.output).toContain("matches HEAD");

  await edit(reader, (text) => text.replace("disabled: Schema.optional(Schema.Boolean)", "disabled: Schema.Boolean"));
  const changed = await parity();
  expect(changed.ok).toBe(false);
  expect(changed.output).toContain("The usage reader");
});
