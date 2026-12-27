import * as NodeWorkerThreads from "node:worker_threads";

import { check, compile, parseConfig } from "tla";

import { MAX_MODEL_BYTES, MAX_STEPS, STEP, type ModelResult, type Source } from "./model.ts";

const LABEL = /^[A-Za-z_$][\w$.]{0,63}$/;
const label = (value: string | undefined, fallback: string) =>
  value !== undefined && LABEL.test(value) ? value : fallback;
const decoder = new TextDecoder();
/**
 * tla-ts limits how many states it explores for an exported class that grows. It adds this constraint to the
 * generated spec and can finish with success at the limit instead of throwing. Its name is made free, so match
 * the definition rather than `ClassLimit`.
 */
const CLASS_LIMIT = /^([A-Za-z_$][\w$]*) == TLCGet\("level"\) <= 2 \\\/ TLCGet\("distinct"\) <= (\d+) \\\//;

/** The state limit of tla-ts's generated class constraint in this spec, if it added one. */
function classLimit(config: string, modules: ReadonlyArray<{ readonly text: string }>): number | undefined {
  const { constraints } = parseConfig(config);
  for (const { text } of modules) {
    for (const line of text.split("\n")) {
      const match = CLASS_LIMIT.exec(line);
      if (match && constraints.includes(match[1]!)) return Number(match[2]);
    }
  }
  return undefined;
}

async function verify({ name, revision, bytes }: Source): Promise<ModelResult> {
  if (bytes.length > MAX_MODEL_BYTES) {
    return { name, revision, status: "invalid", reason: "too-large" };
  }
  const stopped = (states: number, depth: number) =>
    ({ name, revision, status: "inconclusive", reason: "error", states, depth }) as const;
  let compiled;
  try {
    compiled = await compile({
      source: decoder.decode(bytes),
      fileName: name,
      files: new Map(),
    });
  } catch (cause) {
    // Only a position in the model shows that the model is at fault rather than the host.
    const position = new RegExp(`^${name.replaceAll(".", "\\.")}:(\\d+):`).exec(
      cause instanceof Error ? cause.message : "",
    );
    return position
      ? { name, revision, status: "invalid", reason: "compile", line: Number(position[1]) }
      : stopped(0, 0);
  }
  const { config } = compiled;
  const result = await check({
    ...compiled,
    workers: 1,
    maxSetSize: 5000,
    maxStoredValues: 100_000,
    maxHeapObjects: 10_000,
    onPrint: () => {},
  }).catch(() => undefined);
  if (!result) return stopped(0, 0);
  const { status, violation, distinctStates: states, depth } = result;
  if (status === "success") {
    // tla 0.0.26+ can finish with success at the class limit instead of throwing as 0.0.25 did.
    const limit = classLimit(config, compiled.preparedModules);
    if (limit !== undefined && states > limit) return stopped(states, depth);
    const { invariants, properties, postconditions, checkDeadlock } = parseConfig(config);
    const checks = invariants.length + properties.length + postconditions.length;
    const reason = states === 0 ? "no-states" : checks === 0 && !checkDeadlock && "no-properties";
    return reason
      ? { name, revision, status: "inconclusive", reason, states, depth }
      : { name, revision, status: "checked", states, depth };
  }
  if (status === "error" || (violation === undefined && status !== "deadlock")) {
    return stopped(states, depth);
  }
  // The first trace step is the initial state, which no action produced.
  const steps = (violation?.trace ?? []).slice(1).map((step) => {
    const withArguments = step.label?.replace(/ line \d+, col \d+ .*$/s, "");
    return withArguments !== undefined && STEP.test(withArguments)
      ? withArguments
      : label(step.action, "step");
  });
  return {
    name,
    revision,
    status: "violation",
    kind: status,
    property: label(violation?.name, status),
    steps: steps.slice(0, MAX_STEPS),
    omittedSteps: Math.max(0, steps.length - MAX_STEPS),
    states,
    depth,
  };
}

const port = NodeWorkerThreads.parentPort;
port?.on("message", async (source: Source) => port.postMessage(await verify(source)));
