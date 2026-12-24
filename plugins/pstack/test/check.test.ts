import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@rstest/core";
import { checkPack } from "./check.ts";

const root = join(import.meta.dirname, "..");

it("ships a pack that T3 Code can read, without instructions for Cursor", () => {
  expect(checkPack(root)).toEqual([]);
});

it("reports a skill that would fail or mislead an agent in T3 Code", () => {
  const copy = mkdtempSync(join(tmpdir(), "pstack-check-"));
  try {
    for (const name of ["content", "pack.json"]) cpSync(join(root, name), join(copy, name), { recursive: true });
    writeFileSync(join(copy, "content/skills/how/SKILL.md"), "---\nname: other\n---\nUse AskQuestion.\n");
    writeFileSync(join(copy, "content/roles.json"), "{}");
    const problems = checkPack(copy).join("\n");
    expect(problems).toContain("roles.json:");
    expect(problems).toContain("Frontmatter name mismatch: skills/how/SKILL.md");
    expect(problems).toContain("Non-native term `AskQuestion`: skills/how/SKILL.md:4");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
