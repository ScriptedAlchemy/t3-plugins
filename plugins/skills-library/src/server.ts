import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ServerFeaturePlugin } from "t3_api/feature-server";
import {
  defineFeatureService,
  FeatureServiceInvocation,
  implementFeatureService,
  FeatureServiceError,
} from "t3_api/feature-services";
import { identity, service } from "./release.ts";
import { make, Request, SkillsLibraryError, SkillsLibraryStatus } from "./library.ts";

const definition = defineFeatureService({
  ...service.token,
  input: Request,
  output: Schema.NullOr(SkillsLibraryStatus),
  error: SkillsLibraryError,
});

export const featurePlugin = {
  ...identity,
  target: "node",
  activate: Effect.succeed([]),
  providedServices: [
    implementFeatureService({
      localId: service.localId,
      definition,
      acquire: Effect.gen(function* () {
        const lock = yield* Semaphore.make(1);
        return Effect.fn("SkillsLibrary.invoke")(function* (input: typeof Request.Type) {
          const caller = yield* FeatureServiceInvocation;
          if (caller.consumerPluginId !== "@host")
            return yield* new FeatureServiceError({ reason: "unavailable" });
          const library = make(input);
          const operation = input.operation;
          return yield* (
            operation === "status" || operation === "refresh"
              ? library[operation]
              : library[operation].pipe(Effect.as(null))
          ).pipe(lock.withPermits(1));
        });
      }),
    }),
  ],
} satisfies ServerFeaturePlugin;
