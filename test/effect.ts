// The parts of @effect/vitest that plugin tests use, on Rstest.
import { afterAll, describe, it as base } from "@rstest/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";

export * from "@rstest/core";

type Test<Args extends unknown[], R> = (...args: Args) => Effect.Effect<unknown, unknown, R | Scope.Scope>;
type Options = number | { readonly timeout?: number };
type RunPromise<R> = <A, E>(effect: Effect.Effect<A, E, R>) => Promise<A>;
const testServices = Layer.mergeAll(TestConsole.layer, TestClock.layer());

function tester<R>(runPromise: RunPromise<R>) {
  const run =
    <Args extends unknown[]>(test: Test<Args, R>) =>
    async (...args: Args) => {
      await runPromise(Effect.scoped(Effect.suspend(() => test(...args))) as Effect.Effect<unknown, unknown, R>);
    };
  const timeout = (options?: Options) => (typeof options === "object" ? options.timeout : options);
  return Object.assign(
    (name: string, test: Test<[], R>, options?: Options) => base(name, () => run(test)(), timeout(options)),
    {
      each:
        <Case>(cases: ReadonlyArray<Case>) =>
        (name: string, test: Test<[Case], R>, options?: Options) =>
          base.for([...cases])(name, (value) => run(test)(value as Case), timeout(options)),
    },
  );
}

export const it = Object.assign(base.bind(undefined), base, {
  effect: tester<Layer.Success<typeof testServices>>((effect) =>
    Effect.runPromise(Effect.provide(effect, testServices)),
  ),
  live: tester<never>((effect) => Effect.runPromise(effect)),
  /** Runs a group of tests that share one instance of a layer. */
  layer:
    <R, E>(layer: Layer.Layer<R, E>) =>
    (name: string, tests: (it: { effect: ReturnType<typeof tester<R>> }) => void) =>
      describe(name, () => {
        const runtime = ManagedRuntime.make(Layer.merge(layer, testServices));
        afterAll(() => runtime.dispose());
        tests({ effect: tester<R>((effect) => runtime.runPromise(effect)) });
      }),
});
