import {
  PluginPreviewHandle,
  PluginPreviewObservation,
  NativePreviewFailure,
} from "t3_api/contracts";
import { defineFeatureOperation } from "t3_api/feature";
import * as Schema from "effect/Schema";

import { operation } from "./release.ts";

const read = { ...operation, error: NativePreviewFailure } as const;
const choice = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128));
export const apps = defineFeatureOperation({
  ...read,
  localId: "peekaboo_apps",
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ appId: choice, name: Schema.String })),
});
export const windows = defineFeatureOperation({
  ...read,
  localId: "peekaboo_windows",
  input: Schema.Struct({ appId: choice }),
  output: Schema.Array(Schema.Struct({ windowId: choice, title: Schema.String })),
});
export const observe = defineFeatureOperation({
  ...read,
  localId: "peekaboo_observe",
  input: Schema.Union([
    Schema.Struct({ windowId: choice, handle: Schema.optionalKey(Schema.Never) }),
    Schema.Struct({ handle: PluginPreviewHandle, windowId: Schema.optionalKey(Schema.Never) }),
  ]),
  output: Schema.Struct({ handle: PluginPreviewHandle, observation: PluginPreviewObservation }),
});
export const stop = defineFeatureOperation({
  ...read,
  localId: "peekaboo_stop",
  input: PluginPreviewHandle,
  output: Schema.Struct({ stopped: Schema.Boolean }),
});
