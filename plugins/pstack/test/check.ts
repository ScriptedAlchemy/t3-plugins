import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readPack } from "../scripts/pack.ts";
import { release } from "../src/release.ts";

// Adapted from cursor/plugins at 99b609a72323b70204eab407c622f436e858e112; native personas and aliases remain valid.
// They would send an agent to a Cursor feature that T3 Code does not have.
const TERMS = [
  { key: "`Task`", re: /`Task`|\bTask (tool|subagent|call)/ },
  { key: "`AskQuestion`", re: /AskQuestion/ },
  { key: "todolist", re: /\btodo ?list\b/i },
  { key: "generalPurpose", re: /generalPurpose/ },
  { key: "`readonly: true`", re: /readonly: (true|false)|readonly\/Ask/ },
  { key: '`environment: "cloud"`', re: /environment: "(cloud|local)"/ },
  { key: "cloud_base_branch", re: /cloud_base_branch/ },
  { key: "`run_in_background: true`", re: /run_in_background/ },
  { key: "`resume`", re: /`resume`/ },
  { key: "`file_attachments`", re: /file_attachments/ },
  { key: "claude-", re: /\bclaude-[a-z]+-\d/ },
  { key: "grok-", re: /\bgrok-\d/ },
  { key: "gpt-", re: /\bgpt-\d/ },
  { key: "pstack-models.mdc", re: /pstack-models\.mdc/ },
  { key: ".cursor/skills/", re: /\.cursor\/skills/ },
  { key: "~/.cursor/plugins/", re: /\.cursor\/plugins|\.cursor-plugin/ },
  { key: ".cursor/rules/", re: /\.cursor\/rules|always-applied rule/ },
  { key: "agent-transcripts", re: /agent-transcripts|\.cursor\/projects/ },
  {
    key: "Cursor-only features",
    re: /Bugbot|Cursor [Aa]utomation|cursor\.(sh|com)\/automations|[Cc]loud [Aa]gent|built-in PR tool/,
  },
];

const T3_TERMS = [
  { key: "/loop", re: /(?<![\w./])\/loop(?![\w/-]|\.[\w./])/ },
  { key: "update_state", re: /\bupdate_state\b/ },
  { key: "watch-pr", re: /\bwatch-pr\b/ },
  { key: "bootstrap", re: /\bbootstrap\b/ },
  { key: "Custom Mode", re: /\bCustom Mode\b/ },
  { key: "create-skill", re: /\bcreate-skill\b/ },
  { key: "cursor-team-kit", re: /\bcursor-team-kit\b/ },
  { key: "harness adapter", re: /docs\/harness\// },
  { key: "fast model suffix", re: /-fast\b/ },
  // Agents name a role; T3 Code picks the model.
  { key: "copied model choice", re: /<models>|models\.md|roles\.json|resolved (role|target|seat)/i },
];

export function checkPack(packageDir: string): ReadonlyArray<string> {
  const problems: string[] = [];
  const content = join(packageDir, "content");
  const attempt = <T>(label: string, run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  const paths = (attempt("pack", () => readPack(packageDir))?.index.files ?? [])
    .map(({ path }) => path)
    .filter((path) => path !== "pack.json");
  const roleIds = new Set<string>(release.modelRoles.map(({ localId }) => `${release.pluginId}/${localId}`));
  const usedRoles = new Set<string>();
  // T3 Code finds the user's earlier choice for a role by this rule.
  for (const { localId, title } of release.modelRoles) {
    const expected = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (localId !== expected) problems.push(`Role ${localId} should be ${expected}, from its title`);
  }

  const skillTexts = paths
    .filter((path) => path.startsWith("skills/") && path.endsWith(".md"))
    .flatMap((path) => {
      const text = attempt(path, () => readFileSync(join(content, path), "utf8"));
      if (text === undefined) return [];
      const skill = path.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1];
      if (skill) {
        const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
        const name = frontmatter
          ?.match(/^name:\s*(.*)$/m)?.[1]
          ?.trim()
          .replace(/^(["'])(.*)\1$/, "$2");
        if (name !== skill)
          problems.push(
            `Frontmatter name mismatch: ${path} has ${JSON.stringify(name ?? "")}, expected ${skill}`,
          );
      }
      return [{ path, text }];
    });
  if (!skillTexts.some(({ path }) => path === "skills/setup-pstack/SKILL.md"))
    problems.push("Missing setup-pstack skill");

  for (const path of paths) {
    if (/\.(?:png|jpe?g|gif|ico|woff2?|pdf)$/.test(path)) continue;
    const text = attempt(path, () => readFileSync(join(content, path), "utf8"));
    if (text === undefined) continue;
    for (const [index, line] of text.split("\n").entries()) {
      for (const [id] of line.matchAll(/\bt3\/pstack\/[a-zA-Z0-9-]+/g)) {
        usedRoles.add(id);
        if (!roleIds.has(id)) problems.push(`Unknown role ${id}: ${path}:${index + 1}`);
      }
      for (const { key, re } of [...TERMS, ...T3_TERMS]) {
        if (!re.test(line)) continue;
        // The bundled GitHub reader retains bot protocol names and a status-only verdict helper.
        if (
          path.startsWith("skills/poteto-mode/scripts/watch-pr/") &&
          (key === "watch-pr" ||
            (key === "Cursor-only features" && !re.test(line.replaceAll("Bugbot", ""))))
        )
          continue;
        if (
          key === "watch-pr" &&
          (line.includes("--status-only") || path === "skills/poteto-mode/scripts/package.json")
        )
          continue;
        problems.push(`Non-native term ${key}: ${path}:${index + 1}`);
      }
    }
  }
  for (const id of roleIds) if (!usedRoles.has(id)) problems.push(`No skill uses the role ${id}`);
  return problems;
}
