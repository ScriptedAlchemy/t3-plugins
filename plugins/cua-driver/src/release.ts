import type { FeatureContextDeclaration } from "t3_api/feature-context";
import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/cua-driver",
  releaseId: "cua-driver-v2",
  hostApiVersion: "1",
} as const;
export const preview = { localId: "window", version: "1", title: "Cua Driver" };
export const operation = { version: "1", scope: "thread", access: "read" } as const;
// T3 Code names no plugin's tools, so the plugin tells the agent which ones are its own.
export const instructions = {
  localId: "instructions",
  version: 1,
  order: 0,
  policy: "optional",
  maxTokens: 256,
  phases: ["start"],
} as const satisfies FeatureContextDeclaration;

const tool = (localId: string, title: string, description: string) =>
  ({ localId, title, description, operationId: localId, access: "read" }) as const;
export const release = {
  format: 29,
  ...identity,
  operations: ["cua_apps", "cua_windows", "cua_observe", "cua_stop"].map(
    (localId) => ({ localId, ...operation }),
  ),
  previews: [preview],
  // T3 Code keeps the user's access switch for a plugin that clicks native windows, and lets
  // the named operation end a session whatever that access is. A message the user sends into a
  // turn that is already running counts as their request too.
  nativeInput: { preview: preview.localId, stop: "cua_stop", continues: ["steer"] },
  contexts: [instructions],
  contributions: [],
  tools: [
    tool(
      "cua_apps",
      "List Mac apps",
      "Start here for an explicit Mac app UI request using the installed Cua Driver Computer Use companion on this execution Mac. Never use it for ordinary coding or CLI work. Use the returned appId with cua_windows. If unavailable, report the failure and do not switch backends.",
    ),
    tool(
      "cua_windows",
      "List Mac windows",
      "List windows of the exact appId from cua_apps. Choose only the requested window. Ask if ambiguous. Pass its single-use windowId to cua_observe.",
    ),
    {
      ...tool(
        "cua_observe",
        "Observe a Mac window",
        "Select the requested window with windowId from cua_windows, or refresh with the returned handle. Use t3_feature_preview_click once with handle.sessionId, handle.incarnation and observation.mediaId. Divide image pixels by geometry.pixelScale for window-local points. Observe again to verify the effect. Never retry uncertain input. End with cua_stop.",
      ),
      resultMedia: "preview-observation",
    },
    tool(
      "cua_stop",
      "Stop Cua Driver",
      "End this thread's Cua Driver session and invalidate input. Pass the sessionId and incarnation from the observation handle. Do not reopen after Stop without a new request.",
    ),
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
