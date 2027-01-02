/**
 * T3's feature client for a component that asks for a written map. It is apart from `written.ts`
 * because the server loads that file too, and the server has no React and no feature client.
 */
import { useFeatureClient } from "t3_api/feature-client";

import type { MapClient } from "./written.ts";

/**
 * What `requestWrittenMap` takes as `client`. Null where the host mounts the view without a
 * feature client, as a phone does before its update: a stored map is still read there.
 */
export function useMapClient(): MapClient | null {
  try {
    // The hook reads a context every time and only then throws, so catching it keeps the order of hooks.
    return useFeatureClient();
  } catch {
    return null;
  }
}
