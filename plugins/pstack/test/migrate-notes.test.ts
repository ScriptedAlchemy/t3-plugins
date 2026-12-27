import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "@rstest/core";

const script = "skills/setup-pstack/scripts/migrate-notes.mjs";
let state: string;
const at = (path: string) => join(state, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const read = (path: string) => readFileSync(at(path), "utf8");
const migrate = () => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [at(`plugin-skill-packs/pstack/pack-v4/${script}`)],
    { encoding: "utf8" },
  );
  return { status, output: stdout + stderr };
};

beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "pstack-notes-"));
  cpSync(join(import.meta.dirname, "../content", script), at(`plugin-skill-packs/pstack/pack-v4/${script}`));
});
afterEach(() => rmSync(state, { recursive: true, force: true }));

const notes = "plugin-skill-packs/pstack/orch";
const incoming = "plugin-skill-packs/pstack/.orch-incoming";

it("copies older notes once, beside newer ones, and keeps the originals", () => {
  write("secret/key", "secret");
  write("pstack/orch/alpha/log.tsv", "alpha");
  write("pstack/orch/beta/log.tsv", "old beta");
  write("pstack/orch/loose.md", "old loose");
  write("pstack/orch/plan.md", "plan");
  symlinkSync("log.tsv", at("pstack/orch/alpha/inside"));
  symlinkSync("../../../secret", at("pstack/orch/alpha/outside"));
  symlinkSync("../alpha/log.tsv", at("pstack/orch/beta/sibling"));
  write(`${notes}/beta/log.tsv`, "new beta");
  write(`${notes}/loose.md`, "new loose");
  const originals = readdirSync(at("pstack/orch"), { recursive: true }).sort();

  const first = migrate();
  expect(first.status).toBe(1);
  expect(first.output).toContain(`Kept ${at(`${notes}/loose.md`)}`);
  expect(read(`${notes}/alpha/log.tsv`)).toBe("alpha");
  expect(read(`${notes}/plan.md`)).toBe("plan");
  expect(readlinkSync(at(`${notes}/alpha/inside`))).toBe("log.tsv");
  expect(readlinkSync(at(`${notes}/alpha/outside`))).toBe(at("secret"));
  expect(read(`${notes}/beta/log.tsv`)).toBe("new beta");
  expect(read(`${notes}/beta/previous-notes/log.tsv`)).toBe("old beta");
  expect(read(`${notes}/beta/previous-notes/sibling`)).toBe("alpha");
  expect(read(`${notes}/loose.md`)).toBe("new loose");
  expect(read(`${incoming}/loose.md`)).toBe("old loose");
  expect(readdirSync(at("pstack/orch"), { recursive: true }).sort()).toEqual(originals);
  expect(read("pstack/orch/beta/log.tsv")).toBe("old beta");

  // A cleared name lets the held note in. A note deleted since the copy does not return.
  renameSync(at(`${notes}/loose.md`), at(`${notes}/mine.md`));
  rmSync(at(`${notes}/alpha`), { recursive: true });
  expect(migrate().status).toBe(0);
  expect(read(`${notes}/loose.md`)).toBe("old loose");
  expect(existsSync(at(`${notes}/alpha`))).toBe(false);
  expect(migrate()).toEqual({ status: 0, output: "The older notes were already copied.\n" });
});

it("continues after a run that stopped", () => {
  write("pstack/orch/alpha/log.tsv", "alpha");
  write("pstack/orch/beta/log.tsv", "beta");
  const { pid } = spawnSync(process.execPath, ["--version"]);
  write(`plugin-skill-packs/pstack/.orch-tmp-${pid}-stopped/alpha/log.tsv`, "part");
  expect(migrate().status).toBe(0);
  expect(readdirSync(at("plugin-skill-packs/pstack")).sort()).toEqual([".orch-incoming", "orch", "pack-v4"]);

  renameSync(at(`${notes}/beta`), at(`${incoming}/beta`));
  expect(migrate().status).toBe(0);
  expect(read(`${notes}/alpha/log.tsv`)).toBe("alpha");
  expect(read(`${notes}/beta/log.tsv`)).toBe("beta");
});

it.each(["pstack", "pstack/orch", notes, incoming])("copies nothing through a linked %s folder", (linked) => {
  write("outside/orch/alpha/log.tsv", "outside");
  if (linked.startsWith("plugin")) write("pstack/orch/beta/log.tsv", "beta");
  mkdirSync(dirname(at(linked)), { recursive: true });
  symlinkSync(at("outside"), at(linked), "dir");
  const { status, output } = migrate();
  expect(status).toBe(1);
  expect(output).toContain(`not a folder: ${at(linked)}`);
  expect(readdirSync(at("outside"), { recursive: true }).sort()).toEqual(["orch", "orch/alpha", "orch/alpha/log.tsv"]);
  expect(readdirSync(at("plugin-skill-packs/pstack")).filter((name) => name.startsWith(".orch-tmp"))).toEqual([]);
});
