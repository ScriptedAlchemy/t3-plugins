import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "@rstest/core";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
let host: string;
let reader: string;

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

// A disposable T3 Code checkout with the plugin's own reader in the bundled location.
beforeEach(async () => {
  host = await mkdtemp(join(tmpdir(), "t3-parity-host-"));
  reader = join(host, "packages/usage-source-cliproxy/src/server.ts");
  await mkdir(resolve(reader, ".."), { recursive: true });
  await cp(join(root, "plugins/cpa/src/usage.ts"), reader);
  await run("git", ["init", "-q"], { cwd: host });
});
afterEach(() => rm(host, { recursive: true, force: true }));

test("ignores imports and formatting", async () => {
  await edit(reader, (text) =>
    `// Bundled reader\n${text.replaceAll("t3_api/", "@t3tools/").replaceAll("\n  ", "\n      ").replaceAll(",\n", "\n,\n")}`,
  );
  const { ok, output } = await parity();
  expect(output).toContain("matches HEAD");
  expect(ok).toBe(true);
});

test("names the changed reader code", async () => {
  await edit(reader, (text) => text.replace("disabled: Schema.optional(Schema.Boolean)", "disabled: Schema.Boolean"));
  const { ok, output } = await parity();
  expect(ok).toBe(false);
  expect(output).toMatch(/server\.ts: .*disabled : Schema \. Boolean/);
});
