import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { parse, stringify } from "smol-toml";
import { describe, expect, it } from "#test/effect";
import { handle } from "./server.ts";
import type { CodexRequest, Machine } from "./session.ts";
import { computerUseEdits } from "./setup.ts";

const resources = "/custom/Acme.app/Contents/Resources";
const command = `${resources}/cua_node/bin/node_repl`;
const modules = `${resources}/cua_node/lib/node_modules`;
const helper = "/custom-codex-home/computer-use/Codex Computer Use.app";
const skillPath = `${resources}/plugins/openai-bundled/plugins/computer-use/skills/computer-use/SKILL.md`;
const configured = () => ({
  features: { plugins: true } as Record<string, unknown>,
  plugins: { "computer-use@openai-bundled": { enabled: true } } as Record<string, unknown>,
  mcp_servers: {
    node_repl: {
      enabled: true,
      command,
      env: {
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service" }),
        NODE_REPL_NODE_MODULE_DIRS: modules,
        SKY_CUA_SERVICE_PATH: helper,
      },
    } as Record<string, unknown>,
  },
});
const node = (change: object) => {
  const config = configured();
  Object.assign(config.mcp_servers.node_repl, change);
  return config;
};
const env = (change: object) =>
  node({ env: { ...(configured().mcp_servers.node_repl.env as object), ...change } });

interface Options {
  readonly config?: unknown;
  readonly layers?: unknown;
  readonly requirements?: unknown;
  readonly skills?: ReadonlyArray<unknown>;
  readonly errors?: ReadonlyArray<unknown>;
  readonly missing?: string;
  readonly fail?: string;
  readonly platform?: NodeJS.Platform;
  readonly nativeConfig?: string;
  readonly linkedConfig?: boolean;
  readonly request?: CodexRequest;
}

const fixture = (options: Options = {}) => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const catalog = (cwd: string) => ({
    data: [{ cwd, skills: options.skills ?? [], errors: options.errors ?? [] }],
  });
  const request: CodexRequest = (method, params) => {
    calls.push({ method, params });
    if (options.request) return options.request(method, params);
    if (options.fail === method) return Effect.fail("CodexAppServerTransportError");
    switch (method) {
      case "config/batchWrite":
        return Effect.succeed({ status: "ok" });
      case "config/read":
        return Effect.succeed({
          config: options.config ?? configured(),
          origins: {},
          ...(options.layers === undefined ? {} : { layers: options.layers }),
        });
      case "configRequirements/read":
        return Effect.succeed(
          options.requirements === undefined ? {} : { requirements: options.requirements },
        );
      case "skills/list":
        return Effect.succeed(catalog((params as { cwds: string[] }).cwds[0]!));
      default:
        return Effect.die(`Unexpected request ${method}`);
    }
  };
  const present = async (path: string) => {
    if (path === options.missing) throw new Error("ENOENT");
  };
  const machine: Machine = {
    platform: options.platform ?? "darwin",
    home: "/mac",
    realPath: async (path) => path,
    readable: present,
    isFile: async () => (options.linkedConfig ? false : undefined),
    readFile: async (path) => {
      await present(path);
      if (path === "/mac/.codex/config.toml") return options.nativeConfig ?? "";
      return path.endsWith("package.json")
        ? JSON.stringify({ name: "@oai/sky", exports: { "./service": "./service.js" } })
        : "---\nname: computer-use\ndescription: Native Mac UI\n---\nInstalled instructions.";
    },
  };
  const call = handle(machine);
  return {
    calls,
    turn: (input: { disabledSkills?: string[]; mcpServers?: string[] } = {}) =>
      call({
        operation: "turn",
        cwd: "/project",
        disabledSkills: [],
        mcpServers: [],
        ...input,
        request,
      }).pipe(Effect.map(({ context }) => context)),
    skills: () =>
      call({ operation: "skills", cwd: "/project", catalog: catalog("/project"), request }),
    start: (homePath: string | null) => call({ operation: "start", homePath, request }),
    writes: () => calls.filter(({ method }) => method === "config/batchWrite"),
  };
};
const available = expect.stringContaining(JSON.stringify(skillPath));
const unavailable = expect.stringContaining("Computer Use is unavailable");

describe("turns", () => {
  it.effect("points Codex to the skill of the configured app", () =>
    Effect.gen(function* () {
      const f = fixture();
      expect(yield* f.turn()).toEqual(available);
      expect(f.calls).toEqual([
        { method: "config/read", params: { cwd: "/project", includeLayers: false } },
        { method: "configRequirements/read", params: {} },
        { method: "skills/list", params: { cwds: ["/project"] } },
      ]);
    }),
  );

  it.effect("says nothing away from macOS", () =>
    Effect.gen(function* () {
      const f = fixture({ platform: "linux" });
      expect(yield* f.turn()).toBeUndefined();
      expect(yield* f.skills()).toEqual({});
      expect(f.calls).toEqual([]);
    }),
  );

  it.effect("withdraws the skill when the user turns it off or replaces node_repl", () =>
    Effect.gen(function* () {
      for (const input of [
        { disabledSkills: ["computer-use"] },
        { disabledSkills: ["Computer-Use:computer-use"] },
        { mcpServers: ["node_repl"] },
      ]) {
        const f = fixture();
        expect(yield* f.turn(input)).toEqual(unavailable);
        expect(f.calls).toEqual([]);
      }
    }),
  );

  const refused: ReadonlyArray<readonly [string, Options]> = [
    ["Computer Use is off", { config: { ...configured(), plugins: { "computer-use@openai-bundled": { enabled: false } } } }],
    ["plugins are off", { config: { ...configured(), features: { plugins: false } } }],
    ["Computer Use is not installed", { config: { ...configured(), plugins: {} } }],
    ["node_repl is off", { config: node({ enabled: false }) }],
    ["the js tool is not allowed", { config: node({ enabled_tools: ["reset"] }) }],
    ["the js tool is denied", { config: node({ enabled_tools: ["js"], disabled_tools: ["js"] }) }],
    ["node_repl is another program", { config: node({ command: "node_repl" }) }],
    ["sky is not trusted", { config: env({ NODE_REPL_TRUSTED_SERVICES: '{"sky":"other/service"}' }) }],
    ["the trusted services are malformed", { config: env({ NODE_REPL_TRUSTED_SERVICES: "{" }) }],
    ["the modules belong to another app", { config: env({ NODE_REPL_NODE_MODULE_DIRS: "/other" }) }],
    ["the skill is off by name", { config: { ...configured(), skills: { config: [{ name: "computer-use", enabled: false }] } } }],
    ["the skill is off by path", { config: { ...configured(), skills: { config: [{ path: skillPath, enabled: false }] } } }],
    ["an administrator forbids it", { requirements: { allowBrowserAndComputerUse: false } }],
    ["an administrator limits apps", { requirements: { computerUse: { allowedApps: [] } } }],
    ["an administrator forbids plugins", { requirements: { featureRequirements: { plugins: false } } }],
    ["the skill has errors", { errors: [{ path: skillPath, message: "invalid" }] }],
    ...[
      command,
      `${helper}/Contents/MacOS/SkyComputerUseService`,
      skillPath,
      `${modules}/@oai/sky/package.json`,
      `${modules}/@oai/sky/service.js`,
    ].map((missing) => [`${missing} is missing`, { missing }] as const),
    ...["config/read", "configRequirements/read", "skills/list"].map(
      (fail) => [`${fail} fails`, { fail }] as const,
    ),
  ];
  for (const [name, options] of refused)
    it.effect(`reports Computer Use as unavailable when ${name}`, () =>
      Effect.gen(function* () {
        expect(yield* fixture(options).turn()).toEqual(unavailable);
      }),
    );

  it.effect("gives up after two seconds", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const f = fixture({
        request: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      });
      const fiber = yield* Effect.forkChild(f.turn());
      yield* Deferred.await(entered);
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(fiber)).toEqual(unavailable);
    }),
  );
});

describe("skills", () => {
  it.effect("lists the skill only when Codex does not", () =>
    Effect.gen(function* () {
      expect(yield* fixture().skills()).toEqual({
        skills: [{ name: "computer-use", path: skillPath }],
      });
      for (const enabled of [true, false])
        expect(
          yield* fixture({
            skills: [{ name: "computer-use:computer-use", path: skillPath, enabled }],
          }).skills(),
        ).toEqual({});
    }),
  );
});

describe("separate homes", () => {
  const file = "/providers/custom/config.toml";
  const user = { name: { type: "user", file }, config: {}, version: "original" };
  const separate = { config: {}, layers: [user], nativeConfig: stringify(configured()) };

  it.effect("get the native tool once", () =>
    Effect.gen(function* () {
      const f = fixture(separate);
      yield* f.start("/providers/custom");
      expect(f.writes().map(({ params }) => params)).toEqual([
        {
          filePath: file,
          expectedVersion: "original",
          reloadUserConfig: true,
          edits: computerUseEdits(configured(), {}),
        },
      ]);
    }),
  );

  const kept: ReadonlyArray<readonly [string, Options, string | null]> = [
    ["already has it", { config: configured() }, "/providers/custom"],
    ["turned it off", { config: { plugins: { "computer-use@openai-bundled": { enabled: false } } } }, "/providers/custom"],
    ["turned plugins off", { config: { features: { plugins: false } } }, "/providers/custom"],
    ["has its own node_repl", { config: { mcp_servers: { node_repl: { enabled: false } } } }, "/providers/custom"],
    ["links the shared config", { linkedConfig: true }, "/providers/custom"],
    ["is ~/.codex", {}, "/mac/.codex"],
    ["is Codex's default", {}, null],
    ["is under a project config", { layers: [user, { name: { type: "project" }, config: {}, version: "other" }] }, "/providers/custom"],
    ["is managed by an administrator who forbids it", { requirements: { allowBrowserAndComputerUse: false } }, "/providers/custom"],
    ["has no native setup to copy", { nativeConfig: "" }, "/providers/custom"],
    ["has a broken native config", { nativeConfig: "invalid TOML" }, "/providers/custom"],
    ["runs on Linux", { platform: "linux" }, "/providers/custom"],
  ];
  for (const [name, options, home] of kept)
    it.effect(`are left alone when the home ${name}`, () =>
      Effect.gen(function* () {
        const f = fixture({ ...separate, ...options });
        yield* f.start(home);
        expect(f.writes()).toEqual([]);
      }),
    );

  it("receive no credentials or account paths", () => {
    const source = env({
      CODEX_HOME: "/personal",
      TOKEN: "private",
      NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service", browser: "other" }),
    });
    const [plugin, server] = computerUseEdits(parse(stringify(source)), {
      model_provider: "custom",
      mcp_servers: { unrelated: {} },
    });
    expect(plugin.keyPath).toBe("plugins.computer-use@openai-bundled.enabled");
    expect(server.value).toEqual({
      command,
      enabled_tools: ["js"],
      env: {
        NODE_REPL_NODE_PATH: `${resources}/cua_node/bin/node`,
        NODE_REPL_NODE_MODULE_DIRS: modules,
        NODE_REPL_TRUSTED_CODE_PATHS: modules,
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service" }),
        SKY_CUA_SERVICE_PATH: helper,
      },
    });
  });
});
