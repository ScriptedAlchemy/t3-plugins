import type { FeaturePluginRelease } from "t3_api/feature-release";

type Role = NonNullable<FeaturePluginRelease["modelRoles"]>[number];

const inherit = { kind: "inherit" } as const;
const auto = (effort: "high" | "xhigh") => ({ kind: "auto", effort }) as const;

// T3 Code picks each `auto` seat from the user's live models, so no default names one.
const strong = [auto("xhigh"), inherit] as const;
const varied = [auto("high"), auto("high"), inherit] as const;
const reviewers = [auto("high"), auto("high"), auto("high")] as const;

export const modelRoles = [
  {
    localId: "feature-refactoring",
    title: "feature, refactoring",
    description: "Writes new behavior and moves existing code without changing what it does.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "bug-fix",
    title: "bug-fix",
    description: "Finds the cause of a reported bug and fixes it.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "perf-issue",
    title: "perf-issue",
    description: "Fixes one measured slowdown.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "hillclimb",
    title: "hillclimb",
    description: "Improves one metric over many measured attempts.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "judgment-and-prose",
    title: "judgment and prose",
    description: "Makes judgment calls and writes or edits text for people.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "hardest-tasks",
    title: "hardest tasks",
    description: "Takes the changes that are hardest to get right.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "how-explorer",
    title: "how explorer",
    description: "Reads one part of the code or history and reports what it found.",
    kind: "pool",
    defaults: varied,
  },
  {
    localId: "how-explainer",
    title: "how explainer",
    description: "Explains how a subsystem works, using the explorers' findings.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "why-investigators",
    title: "why investigators",
    description: "Searches one source, such as pull requests or issues, for the reason behind a decision.",
    kind: "pool",
    defaults: varied,
  },
  {
    localId: "why-synthesizer",
    title: "why synthesizer",
    description: "Checks the investigators' citations and writes the answer.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "reflect-tooling",
    title: "reflect tooling",
    description: "Looks through a finished run for command, tool and verification problems.",
    kind: "pool",
    defaults: varied,
  },
  {
    localId: "reflect-judgment-divergent-synthesizer",
    title: "reflect judgment, divergent, synthesizer",
    description: "Reviews the decisions in a finished run, looks for what others missed, and combines the lessons.",
    kind: "pool",
    defaults: strong,
  },
  {
    localId: "arena-runners",
    title: "arena runners",
    description: "Each seat makes its own attempt at the same task, and the best parts are combined.",
    kind: "panel",
    defaults: reviewers,
  },
  {
    localId: "arena-cross-judge-pool",
    title: "arena cross-judge pool",
    description: "Scores the arena attempts, or checks finished work. Works best with a model from another maker.",
    kind: "pool",
    defaults: varied,
  },
  {
    localId: "swarm-workers",
    title: "swarm workers",
    description: "Runs many small checks at once, such as testing one scenario each.",
    kind: "pool",
    defaults: varied,
  },
  {
    localId: "architect-runners",
    title: "architect runners",
    description: "Each seat sketches its own design for a large or disputed change.",
    kind: "panel",
    defaults: [auto("xhigh"), auto("xhigh")],
  },
  {
    localId: "interrogate-reviewers",
    title: "interrogate reviewers",
    description: "Each seat tries to break a change by running it.",
    kind: "panel",
    defaults: reviewers,
  },
] as const satisfies readonly [Role, ...Role[]];
