import type { FeaturePluginRelease } from "t3_api/feature-release";
import en from "./messages/en.json" with { type: "json" };

export const identity = {
  pluginId: "t3/external-history",
  releaseId: "history-v6",
  hostApiVersion: "1",
} as const;

export const readHistory = {
  localId: "read-history",
  version: "1",
  scope: "environment",
} as const;

export const screens = { search: "search", results: "results", evidence: "evidence" } as const;

export const release = {
  format: 29,
  ...identity,
  operations: [{ ...readHistory, access: "read" }],
  contributions: [],
  historySearch: "1",
  screens: [
    {
      localId: screens.search,
      title: en.searchTitle,
      description: en.searchDescription,
      operationId: readHistory.localId,
    },
    {
      localId: screens.results,
      title: en.resultsTitle,
      operationId: readHistory.localId,
      linkOnly: true,
    },
    {
      localId: screens.evidence,
      title: en.evidenceTitle,
      operationId: readHistory.localId,
      linkOnly: true,
    },
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
