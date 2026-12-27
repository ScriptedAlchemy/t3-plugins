import { parseLegacyModels } from "../src/legacyModels.ts";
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
    writeFileSync(join(copy, "content/skills/how/SKILL.md"), "---\nname: other\n---\nUse AskQuestion.\nUse `t3/pstack/how-explorers`.\n");
    const problems = checkPack(copy).join("\n");
    expect(problems).toContain("Frontmatter name mismatch: skills/how/SKILL.md");
    expect(problems).toContain("Non-native term `AskQuestion`: skills/how/SKILL.md:4");
    expect(problems).toContain("Unknown role t3/pstack/how-explorers: skills/how/SKILL.md:5");
    expect(problems).toContain("No skill uses the role t3/pstack/how-explainer");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

it("imports the last declared role choices and keeps user rules without the template", () => {
  const roles = new Set(["architect-runners", "feature-refactoring"]);
  expect(parseLegacyModels([
    "# pstack model choices for this T3 environment.",
    "# Pools pick one model per task. Panels run every listed seat.",
    "# Keep my budget",
    "unknown: broken",
    "feature, refactoring: auto",
    "feature, refactoring:",
    "Architect runners: pool_codex/openai/gpt-6 fastMode=false effort=high, auto, inherit-parent # local",
  ].join("\r\n"), roles)).toEqual({
    preferences: "Keep my budget\nlocal",
    choices: {
      "architect-runners": [
        { kind: "model", selection: { instanceId: "pool_codex", model: "openai/gpt-6", options: [
          { id: "fastMode", value: false }, { id: "effort", value: "high" },
        ] } },
        { kind: "inherit" }, { kind: "inherit" },
      ],
    },
  });
  expect(parseLegacyModels("# notes\narchitect runners: auto, codex/gpt-6 effort=", roles)).toEqual({ invalidLine: 2 });
});
