import type { FeaturePluginRelease } from "t3_api/feature-release";

import { prLensIdentity } from "./identity.ts";
import { TASK_MS } from "./writerRules.ts";

/** Answers the stored map of a pull request's head, or how its writing stands. Starts nothing. */
export const readMap = {
  localId: "written-map",
  version: "1",
  scope: "project",
  access: "read",
} as const;
/** Asks for a map to be written. A thread command, because only a thread's domain can queue a task. */
export const writeMap = { localId: "write", version: "1" } as const;

/** Where the user chooses the model. T3 draws it under Settings → Plugins → PR Lens. */
export const writerScreen = {
  localId: "writer",
  title: "Written map",
  description: "Choose the model that writes the map of a pull request in this project.",
  operationId: "writer-screen",
} as const;
export const readWriterScreen = {
  localId: writerScreen.operationId,
  version: "1",
  scope: "project",
} as const;
export const saveWriter = { localId: "save-writer", version: "1", scope: "project" } as const;

/**
 * The one place a model is called. T3 gives a task one model request, so a repair
 * is a second job. Its resource class is what makes T3 show "Background model calls" for PR Lens.
 */
export const writeTask = {
  localId: "write-map",
  // T3 keeps a task's declaration under its version and refuses a different one with the same
  // number. Raise this with any change below. 2: the time went from 30 seconds to `TASK_MS`.
  version: 2,
  lane: "maintenance",
  resourceClass: "generation",
  cancellation: "thread",
  recovery: "replay-safe",
  maxAttempts: 2,
  // More than T3 allows any other task. See `TASK_MS` for why this much.
  timeoutMs: TASK_MS,
  retryDelayMs: 1_000,
} as const;

export const mapDomain = {
  localId: "map",
  stateVersion: 1,
  commands: [writeMap, saveWriter],
  events: [],
  tasks: [writeTask],
} as const;

/** The chosen model, and one record for each head of each pull request a map was asked for. */
export const mapCollection = {
  localId: "maps",
  schemaVersion: 1,
  minimumReaderVersion: 1,
  migrations: [],
} as const;

export const release = {
  format: 29,
  ...prLensIdentity,
  domains: [mapDomain],
  operations: [readMap, { ...readWriterScreen, access: "read" }],
  screens: [writerScreen],
  projectStorage: [mapCollection],
  contributions: [
    { localId: "diagrams", kind: "pull-request.code-view", label: "PR Lens", order: 10 },
  ],
  artifacts: {
    node: { entry: "node/mf-manifest.json", expose: "./feature" },
    web: { entry: "web/mf-manifest.json", expose: "./ui" },
  },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
