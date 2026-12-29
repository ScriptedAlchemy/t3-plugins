import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type CodexRequest = (method: string, params: unknown) => Effect.Effect<unknown, string>;
const request = Schema.declare((value): value is CodexRequest => typeof value === "function");

/** The host declares the same shapes in `apps/server/src/plugins/CodexSessionPlugins.ts`. */
export const Input = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("start"),
    homePath: Schema.NullOr(Schema.String),
    request,
  }),
  Schema.Struct({
    operation: Schema.Literal("skills"),
    cwd: Schema.String,
    catalog: Schema.Unknown,
    request,
  }),
  Schema.Struct({
    operation: Schema.Literal("turn"),
    cwd: Schema.NullOr(Schema.String),
    disabledSkills: Schema.Array(Schema.String),
    mcpServers: Schema.Array(Schema.String),
    request,
  }),
]);
export type Input = typeof Input.Type;

export const Output = Schema.Struct({
  context: Schema.optionalKey(Schema.String),
  skills: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String })),
  ),
});
export type Output = typeof Output.Type;

/** What the plugin uses of the Mac, so that tests need neither one nor its files. */
export interface Machine {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly readFile: (path: string) => Promise<string>;
  readonly readable: (path: string) => Promise<void>;
  readonly realPath: (path: string) => Promise<string>;
  /** Undefined when nothing is there. */
  readonly isFile: (path: string) => Promise<boolean | undefined>;
}

export const thisMachine: Machine = {
  platform: process.platform,
  home: NodeOS.homedir(),
  readFile: (path) => NodeFSP.readFile(path, "utf8"),
  readable: (path) => NodeFSP.access(path, NodeFSP.constants.R_OK),
  realPath: (path) => NodeFSP.realpath(path),
  isFile: (path) =>
    NodeFSP.lstat(path).then(
      (info) => info.isFile(),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    ),
};
