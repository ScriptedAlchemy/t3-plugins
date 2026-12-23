import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/peekaboo",
  releaseId: "peekaboo-v3",
  hostApiVersion: "1",
} as const;
export const preview = { localId: "window", version: "1", title: "Peekaboo" };
export const operation = { version: "1", scope: "thread", access: "read" } as const;

const tool = (localId: string, title: string, description: string) =>
  ({ localId, title, description, operationId: localId, access: "read" }) as const;
export const release = {
  format: 29,
  ...identity,
  operations: ["peekaboo_apps", "peekaboo_windows", "peekaboo_observe", "peekaboo_stop"].map(
    (localId) => ({ localId, ...operation }),
  ),
  previews: [preview],
  contributions: [],
  tools: [
    tool(
      "peekaboo_apps",
      "List Mac apps",
      "Start here for an explicit Mac app UI request using the installed Peekaboo Computer Use companion on this execution Mac. Never use it for ordinary coding or CLI work. Use the returned appId with peekaboo_windows. If unavailable, report the failure and do not switch backends.",
    ),
    tool(
      "peekaboo_windows",
      "List Mac windows",
      "List windows of the exact appId from peekaboo_apps. Choose only the requested window. Ask if ambiguous. Pass its single-use windowId to peekaboo_observe.",
    ),
    {
      ...tool(
        "peekaboo_observe",
        "Observe a Mac window",
        "Select the requested window with windowId from peekaboo_windows, or refresh with the returned handle. Use t3_feature_preview_click once with handle.sessionId, handle.incarnation and observation.mediaId. Divide image pixels by geometry.pixelScale for window-local points. Observe again to verify the effect. Never retry uncertain input. End with peekaboo_stop.",
      ),
      resultMedia: "preview-observation",
    },
    tool(
      "peekaboo_stop",
      "Stop Peekaboo",
      "End this thread's Peekaboo session and invalidate input. Pass the sessionId and incarnation from the observation handle. Do not reopen after Stop without a new request.",
    ),
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
