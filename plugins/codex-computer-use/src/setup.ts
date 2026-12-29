import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse } from "smol-toml";
import { CODEX_PLUGIN, record, resolveComputerUse, skillDisabled } from "./computerUse.ts";
import type { CodexRequest, Machine } from "./session.ts";

const decodeConfigRead = Schema.decodeUnknownEffect(
  Schema.Struct({
    config: Schema.Record(Schema.String, Schema.Unknown),
    layers: Schema.optionalKey(
      Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            name: Schema.Struct({
              type: Schema.String,
              file: Schema.optionalKey(Schema.Unknown),
              profile: Schema.optionalKey(Schema.Unknown),
            }),
            config: Schema.Unknown,
            version: Schema.String,
            disabledReason: Schema.optionalKey(Schema.Unknown),
          }),
        ),
      ),
    ),
  }),
);

const hasProviderChoice = (config: Record<string, unknown>) =>
  Object.hasOwn(record(config.plugins), CODEX_PLUGIN) ||
  Object.hasOwn(record(config.mcp_servers), "node_repl") ||
  record(config.features).plugins === false ||
  skillDisabled(config);

const nodeSettings = new Set([
  "command",
  "args",
  "environment_id",
  "tool_timeout_sec",
  "env",
  "env_vars",
  "startup_timeout_sec",
  "enabled",
  "enabled_tools",
  "disabled_tools",
]);

/** The settings to add to a separate home. Throws when either side is not safe to copy. */
export function computerUseEdits(source: Record<string, unknown>, target: Record<string, unknown>) {
  if (hasProviderChoice(target))
    throw new Error("The home already configures Computer Use or node_repl, or disables plugins.");
  const node = record(record(source.mcp_servers).node_repl);
  const env = record(node.env);
  if (
    record(source.features).plugins === false ||
    source.profile != null ||
    skillDisabled(source) ||
    record(record(source.plugins)[CODEX_PLUGIN]).enabled !== true ||
    node.enabled === false ||
    (node.args != null && !(Array.isArray(node.args) && node.args.length === 0)) ||
    (node.environment_id != null && node.environment_id !== "local") ||
    (node.enabled_tools !== undefined &&
      !(Array.isArray(node.enabled_tools) && node.enabled_tools.includes("js"))) ||
    (node.disabled_tools !== undefined &&
      !(Array.isArray(node.disabled_tools) && !node.disabled_tools.includes("js"))) ||
    Object.keys(node).some((key) => !nodeSettings.has(key)) ||
    Object.keys(record(source.computer_use)).length > 0 ||
    typeof node.command !== "string" ||
    !node.command.startsWith("/") ||
    !node.command.endsWith("/Contents/Resources/cua_node/bin/node_repl") ||
    typeof env.SKY_CUA_SERVICE_PATH !== "string" ||
    typeof env.NODE_REPL_NODE_MODULE_DIRS !== "string" ||
    typeof env.NODE_REPL_TRUSTED_SERVICES !== "string" ||
    record(JSON.parse(env.NODE_REPL_TRUSTED_SERVICES)).sky !== "@oai/sky/service"
  )
    throw new Error("~/.codex has no native Computer Use configuration that can be copied.");
  const useCase = env.NODE_REPL_INSTRUCTIONS_USE_CASE_COMPUTER_USE;
  // Only these settings are copied, so tokens and account paths in ~/.codex stay there.
  const server = {
    command: node.command,
    enabled_tools: ["js"],
    ...(typeof node.tool_timeout_sec === "number" && { tool_timeout_sec: node.tool_timeout_sec }),
    ...(typeof node.startup_timeout_sec === "number" && {
      startup_timeout_sec: node.startup_timeout_sec,
    }),
    env: {
      NODE_REPL_NODE_PATH: node.command.slice(0, -"node_repl".length) + "node",
      NODE_REPL_NODE_MODULE_DIRS: env.NODE_REPL_NODE_MODULE_DIRS,
      NODE_REPL_TRUSTED_CODE_PATHS: env.NODE_REPL_NODE_MODULE_DIRS,
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service" }),
      SKY_CUA_SERVICE_PATH: env.SKY_CUA_SERVICE_PATH,
      ...(typeof useCase === "string" && { NODE_REPL_INSTRUCTIONS_USE_CASE_COMPUTER_USE: useCase }),
    },
  };
  return [
    { keyPath: `plugins.${CODEX_PLUGIN}.enabled`, mergeStrategy: "replace", value: true },
    { keyPath: "mcp_servers.node_repl", mergeStrategy: "replace", value: server },
  ] as const;
}

/** Adds the native tool to a separate Codex home that has made no choice about it. */
export const configureHome = Effect.fn("CodexComputerUse.configureHome")(
  function* (machine: Machine, request: CodexRequest, homePath: string | null) {
    if (homePath === null || machine.platform !== "darwin") return;
    const nativeHome = NodePath.posix.join(machine.home, ".codex");
    if (NodePath.posix.resolve(homePath) === nativeHome) return;
    const target = yield* Effect.tryPromise(async () => {
      const [home, native] = await Promise.all([
        machine.realPath(homePath),
        machine.realPath(nativeHome),
      ]);
      const configPath = NodePath.posix.join(home, "config.toml");
      // A home that links config.toml already shares the native settings.
      return home === native || (await machine.isFile(configPath)) === false
        ? undefined
        : configPath;
    });
    if (target === undefined) return;
    const { config, layers } = yield* request("config/read", { cwd: "/", includeLayers: true }).pipe(
      Effect.flatMap(decodeConfigRead),
    );
    if (
      hasProviderChoice(config) ||
      layers?.some((layer) => layer.name.type === "project" && !layer.disabledReason)
    )
      return;
    const user = layers?.find(
      ({ name, disabledReason }) =>
        name.type === "user" && !name.profile && name.file === target && !disabledReason,
    );
    if (!user || hasProviderChoice(record(user.config))) return;
    const edits = yield* Effect.tryPromise(async () =>
      computerUseEdits(
        parse(await machine.readFile(NodePath.posix.join(nativeHome, "config.toml"))),
        config,
      ),
    );
    const checked = yield* resolveComputerUse(machine, request, {
      cwd: "/",
      candidateConfig: {
        ...config,
        plugins: { ...record(config.plugins), [CODEX_PLUGIN]: { enabled: true } },
        mcp_servers: { ...record(config.mcp_servers), node_repl: edits[1].value },
      },
    });
    if (checked.status !== "available") return;
    yield* request("config/batchWrite", {
      filePath: target,
      expectedVersion: user.version,
      reloadUserConfig: true,
      edits,
    });
    yield* Effect.logDebug("Added native Computer Use to a separate Codex home.");
  },
  Effect.timeout("3 seconds"),
  Effect.catch((error) =>
    Effect.logDebug("Native Computer Use was not added to a separate Codex home.", {
      reason: typeof error === "string" ? error : error._tag,
    }),
  ),
);
