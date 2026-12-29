import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { CodexRequest, Machine } from "./session.ts";

export type Availability =
  | { readonly status: "available"; readonly skillPath: string }
  | { readonly status: "unavailable" };

const unavailable = { status: "unavailable" } as const;
export const CODEX_PLUGIN = "computer-use@openai-bundled";
export const SKILL = "computer-use";
const skillNames = new Set([SKILL, "computer-use:computer-use"]);
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
export const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const decodeConfig = Schema.decodeUnknownEffect(
  Schema.Struct({ config: Schema.Record(Schema.String, Schema.Unknown) }),
);
const decodeRequirements = Schema.decodeUnknownEffect(
  Schema.Struct({
    requirements: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  }),
);
const SkillCatalog = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      cwd: Schema.String,
      errors: Schema.Array(Schema.Struct({ path: Schema.String })),
      skills: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          path: Schema.String,
          enabled: Schema.Boolean,
          pluginId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
});
const decodeSkills = Schema.decodeUnknownEffect(SkillCatalog);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const isComputerUseSkill = (name: string) => skillNames.has(name.toLowerCase());

const isRelevant = (value: { name?: unknown; path?: unknown }) =>
  (typeof value.name === "string" && isComputerUseSkill(value.name)) ||
  (typeof value.path === "string" && /(?:^|[/\\])computer-use[/\\]SKILL\.md$/.test(value.path));

/** Codex already offers the skill itself, turned on or off. */
export const listsComputerUse = (catalog: unknown) =>
  decodeSkills(catalog).pipe(
    Effect.map(({ data }) =>
      data.some(({ skills }) => skills.some(({ name }) => isComputerUseSkill(name))),
    ),
    Effect.orElseSucceed(() => false),
  );

export function skillDisabled(config: Record<string, unknown>) {
  const rules = record(config.skills).config;
  return (
    Array.isArray(rules) &&
    rules.some((rule) => record(rule).enabled === false && isRelevant(record(rule)))
  );
}

/** Whether Codex can run native Computer Use in `cwd`, and where its instructions are. */
export const resolveComputerUse = Effect.fn("CodexComputerUse.resolve")(function* (
  machine: Machine,
  request: CodexRequest,
  input: {
    readonly cwd: string;
    readonly candidateConfig?: Readonly<Record<string, unknown>>;
    readonly catalog?: unknown;
  },
): Effect.fn.Return<Availability> {
  if (machine.platform !== "darwin") return unavailable;
  const { cwd } = input;
  return yield* Effect.gen(function* () {
    const config =
      input.candidateConfig ??
      (yield* request("config/read", { cwd, includeLayers: false }).pipe(
        Effect.flatMap(decodeConfig),
      )).config;
    if (
      record(config.features).plugins === false ||
      record(record(config.plugins)[CODEX_PLUGIN]).enabled !== true
    )
      return unavailable;
    const { requirements } = yield* request("configRequirements/read", {}).pipe(
      Effect.flatMap(decodeRequirements),
    );
    if (
      requirements &&
      (requirements.allowBrowserAndComputerUse === false ||
        (requirements.computerUse != null &&
          (!isRecord(requirements.computerUse) ||
            Object.keys(requirements.computerUse).length > 0)) ||
        record(requirements.featureRequirements).plugins === false)
    )
      return unavailable;

    const node = record(record(config.mcp_servers).node_repl);
    const env = record(node.env);
    if (
      node.enabled === false ||
      (Array.isArray(node.enabled_tools) && !node.enabled_tools.includes("js")) ||
      (Array.isArray(node.disabled_tools) && node.disabled_tools.includes("js")) ||
      typeof node.command !== "string" ||
      !NodePath.posix.isAbsolute(node.command)
    )
      return unavailable;
    const command = NodePath.posix.normalize(node.command);
    if (!command.endsWith("/Contents/Resources/cua_node/bin/node_repl")) return unavailable;
    const resources = NodePath.posix.resolve(NodePath.posix.dirname(command), "../..");
    const modules = NodePath.posix.join(resources, "cua_node/lib/node_modules");
    if (
      env.NODE_REPL_NODE_MODULE_DIRS !== modules ||
      typeof env.NODE_REPL_TRUSTED_SERVICES !== "string"
    )
      return unavailable;
    const services = record(yield* decodeJson(env.NODE_REPL_TRUSTED_SERVICES));
    if (
      services.sky !== "@oai/sky/service" ||
      typeof env.SKY_CUA_SERVICE_PATH !== "string" ||
      !NodePath.posix.isAbsolute(env.SKY_CUA_SERVICE_PATH) ||
      !env.SKY_CUA_SERVICE_PATH.endsWith(".app")
    )
      return unavailable;
    if (skillDisabled(config)) return unavailable;

    const catalog = yield* input.catalog === undefined
      ? request("skills/list", { cwds: [cwd] }).pipe(Effect.flatMap(decodeSkills))
      : decodeSkills(input.catalog);
    const rows = catalog.data.filter((row) => row.cwd === cwd);
    if (rows.length !== 1 || rows.some((row) => row.errors.some(isRelevant))) return unavailable;
    const skills = rows.flatMap((row) => row.skills).filter(isRelevant);
    if (skills.some((skill) => !skill.enabled)) return unavailable;
    const discovered = skills.find(
      (skill) => skillNames.has(skill.name) && skill.pluginId === CODEX_PLUGIN,
    );
    const skillPath =
      discovered?.path ??
      NodePath.posix.join(
        resources,
        "plugins/openai-bundled/plugins/computer-use/skills/computer-use/SKILL.md",
      );
    if (
      !NodePath.posix.isAbsolute(skillPath) ||
      NodePath.posix.basename(skillPath) !== "SKILL.md" ||
      Buffer.byteLength(JSON.stringify(skillPath), "utf8") > 3_000
    )
      return unavailable;

    const servicePath = env.SKY_CUA_SERVICE_PATH;
    const skyRoot = NodePath.posix.join(modules, "@oai/sky");
    return yield* Effect.tryPromise({
      try: async (): Promise<Availability> => {
        await machine.readable(command);
        await machine.readable(
          NodePath.posix.join(servicePath, "Contents/MacOS/SkyComputerUseService"),
        );
        const pkg = record(
          JSON.parse(await machine.readFile(NodePath.posix.join(skyRoot, "package.json"))),
        );
        const serviceExport = record(pkg.exports)["./service"];
        if (
          pkg.name !== "@oai/sky" ||
          typeof serviceExport !== "string" ||
          !serviceExport.startsWith("./")
        )
          return unavailable;
        const entry = NodePath.posix.resolve(skyRoot, serviceExport);
        if (!entry.startsWith(`${skyRoot}/`)) return unavailable;
        await machine.readable(entry);
        const skill = await machine.readFile(skillPath);
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(skill)?.[1];
        return frontmatter !== undefined &&
          /^name:\s*["']?(?:computer-use|computer-use:computer-use)["']?\s*$/m.test(frontmatter)
          ? { status: "available", skillPath }
          : unavailable;
      },
      catch: () => "unreadable" as const,
    });
  }).pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => unavailable),
  );
});

/** Sent with each turn, because an earlier turn's instructions stay in the conversation. */
export function instructions(availability: Availability): string {
  if (availability.status === "unavailable")
    return "T3 has not verified native Computer Use for this turn. This supersedes any earlier T3 locator. Do not use native Computer Use or the node_repl sky service this turn, even if its instructions remain in the conversation. For Mac-app UI requests, report that Computer Use is unavailable. Do not install or reconfigure Computer Use unless the user explicitly asks.";
  return `Native Codex Computer Use is configured on the server environment's Mac, including when your client is remote. For Mac-app UI work, first read the entire installed skill at ${JSON.stringify(availability.skillPath)} and follow it, including its confirmation policy. Use its node_repl workflow. Normal coding does not need Computer Use. Configuration does not guarantee usability. If native Computer Use fails, report it. Do not install or reconfigure Computer Use unless the user explicitly asks.`;
}
