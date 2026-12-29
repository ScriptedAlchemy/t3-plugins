import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ServerFeaturePlugin } from "t3_api/feature-server";
import {
  defineFeatureService,
  FeatureServiceError,
  FeatureServiceInvocation,
  implementFeatureService,
} from "t3_api/feature-services";
import {
  instructions,
  isComputerUseSkill,
  listsComputerUse,
  resolveComputerUse,
  SKILL,
} from "./computerUse.ts";
import { identity, service } from "./release.ts";
import { Input, type Machine, Output, thisMachine } from "./session.ts";
import { configureHome } from "./setup.ts";

export const handle = (machine: Machine) =>
  Effect.fn("CodexComputerUse.session")(function* (input: Input): Effect.fn.Return<Output> {
    switch (input.operation) {
      case "start":
        yield* configureHome(machine, input.request, input.homePath);
        return {};
      case "skills": {
        if (yield* listsComputerUse(input.catalog)) return {};
        const found = yield* resolveComputerUse(machine, input.request, input);
        return found.status === "available"
          ? { skills: [{ name: SKILL, path: found.skillPath }] }
          : {};
      }
      case "turn": {
        if (machine.platform !== "darwin") return {};
        // Turned off in Agent Tools, or replaced by the user's own node_repl server.
        const replaced =
          input.disabledSkills.some(isComputerUseSkill) || input.mcpServers.includes("node_repl");
        return {
          context: instructions(
            replaced
              ? { status: "unavailable" }
              : yield* resolveComputerUse(machine, input.request, {
                  cwd: input.cwd ?? process.cwd(),
                }),
          ),
        };
      }
    }
  });

const definition = defineFeatureService({
  ...service.token,
  input: Input,
  output: Output,
  error: Schema.Never,
});

export const featurePlugin = {
  ...identity,
  target: "node",
  activate: Effect.succeed([]),
  providedServices: [
    implementFeatureService({
      localId: service.localId,
      definition,
      acquire: Effect.succeed(
        Effect.fn("CodexComputerUse.invoke")(function* (input: Input) {
          const caller = yield* FeatureServiceInvocation;
          if (caller.consumerPluginId !== "@host")
            return yield* new FeatureServiceError({ reason: "unavailable" });
          return yield* handle(thisMachine)(input);
        }),
      ),
    }),
  ],
} satisfies ServerFeaturePlugin;
