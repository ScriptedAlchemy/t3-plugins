// oxlint-disable effecttsgo/node-builtin-import -- Federated adapters run without host filesystem or process services.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type NativePreviewFailure,
  PLUGIN_PREVIEW_MAX_FRAME_BYTES,
  PluginPreviewError,
  type PluginPreviewTarget,
} from "t3_api/contracts";
import type { FeaturePreviewImplementation } from "t3_api/feature-preview";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PNG } from "pngjs";
import type { CuaHost } from "./driver.ts";
import { preview } from "./release.ts";

type Failure = typeof NativePreviewFailure.Type;
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const dimension = Schema.Finite.check(Schema.isGreaterThan(0));
const text = Schema.optionalKey(Schema.NullOr(Schema.String));
const appList = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({ name: Schema.String, pid: Schema.Int, running: Schema.Boolean, bundle_id: text }),
  ),
});
const windowList = Schema.Struct({
  windows: Schema.Array(
    Schema.Struct({
      window_id: positive,
      pid: positive,
      layer: Schema.Int,
      title: text,
      kind: text,
      bounds: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
    }),
  ),
});
const permissions = Schema.Struct({
  accessibility: Schema.Boolean,
  screen_recording: Schema.Boolean,
});
const windowState = Schema.Struct({
  pid: positive,
  window_id: positive,
  screenshot_width: positive,
  screenshot_height: positive,
  screenshot_mime_type: Schema.Literal("image/png"),
  screenshot_frame_valid: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  capture_id: text,
  window_bounds: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    width: dimension,
    height: dimension,
  }),
});
// Only a read-back or a window change lets the driver call a click confirmed.
const actionResult = Schema.Struct({
  effect: Schema.Literals(["confirmed", "partial", "unverifiable", "suspected_noop", "refused"]),
  route: Schema.String,
  error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ code: Schema.String }))),
});
const refusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, effect: text })),
);
const receipt = Schema.fromJsonString(
  Schema.Struct({
    appId: Schema.String,
    windowId: Schema.String,
    capture: Schema.String,
    width: dimension,
    height: dimension,
    pixels: Schema.Struct({ width: positive, height: positive }),
    image: Schema.String,
    captured: Schema.Finite,
  }),
);

// The driver's codes are stable. Its messages can name windows, so none is forwarded.
const readFailure = (code: string, fallback: Failure): Failure => {
  switch (code) {
    case "window_not_found":
    case "window_pid_mismatch":
    case "window_minimized":
    case "ambiguous_window_target":
      return "window-lost";
    case "screen_locked":
    case "display_asleep":
      return "screen-locked";
    case "capture_unavailable":
      return "capture-failed";
    case "permission_denied":
      return "accessibility-denied";
    default:
      return fallback;
  }
};
const hostFailure = (error: unknown, fallback: Failure): Failure => {
  if (!(error instanceof Error && "code" in error)) return fallback;
  switch (error.code) {
    case "not-installed":
    case "ENOENT":
      return "driver-not-installed";
    case "incompatible":
      return "driver-incompatible";
    case "unavailable":
    case "ETIMEDOUT":
      return "driver-unavailable";
    case 1: {
      const refused = refusal("stdout" in error ? error.stdout : undefined);
      return refused._tag === "Some" ? readFailure(refused.value.code, fallback) : fallback;
    }
    default:
      return fallback;
  }
};
const clickFailure = (reason: Failure, sent = true) =>
  new PluginPreviewError({ code: sent ? "input-uncertain" : "unavailable", reason });

const failed = (reason: Failure) => Effect.fail(reason);
const unrecognized = () => "driver-incompatible" as const;
const nativeError = (reason: Failure | PluginPreviewError) =>
  typeof reason === "string" ? new PluginPreviewError({ code: "capture", reason }) : reason;
// The app's name pins the process, so a pid that another app reuses is a lost window.
const appKey = (app: { readonly pid: number; readonly name: string; readonly bundle_id?: string | null }) =>
  (app.pid + ":" + (app.bundle_id ?? app.name)).trim().slice(0, 128);
// The driver keeps a capture for the session that took it, so the click names the same one.
const ids = (target: PluginPreviewTarget) => {
  const pid = Number.parseInt(target.sourceSessionId, 10);
  const window_id = Number(target.targetId);
  return { session: `t3-${pid}-${window_id}`, pid, window_id };
};
const digest = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const readPng = async (file: string, width: number, height: number) => {
  if (width > 8192 || height > 8192 || width * height > 33_554_432)
    throw new Error("Invalid frame size");
  const handle = await NodeFSP.open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size < 33 || size > PLUGIN_PREVIEW_MAX_FRAME_BYTES) throw new Error("Invalid PNG length");
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes);
    if (
      bytesRead !== size ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.readUInt32BE(12) !== 0x49484452 ||
      bytes.readUInt32BE(16) !== width ||
      bytes.readUInt32BE(20) !== height
    )
      throw new Error("Invalid PNG header");
    await new Promise<void>((resolve, reject) => {
      new PNG({ checkCRC: true }).parse(bytes, (error) => (error ? reject(error) : resolve()));
    });
    return new Uint8Array(bytes);
  } finally {
    await handle.close();
  }
};

export function makeCua(host: CuaHost) {
  const call = (tool: string, input: object, timeoutMs: number, screenshot?: string) =>
    Effect.tryPromise({
      try: (signal) => host.call(tool, input, { signal, timeoutMs, screenshot }),
      catch: (error) => error,
    });
  const read = <A>(
    tool: string,
    input: object,
    schema: Schema.Codec<A, unknown>,
    failure: Failure = "driver-incompatible",
    screenshot?: string,
  ) =>
    call(tool, input, screenshot ? 9000 : 5000, screenshot).pipe(
      Effect.mapError((error) => hostFailure(error, failure)),
      Effect.flatMap((output) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(output).pipe(
          Effect.mapError(unrecognized),
        ),
      ),
    );
  // A status read. The daemon starts with its prompts off, so this never asks for a grant.
  const grants = Effect.gen(function* () {
    if (host.platform !== "darwin") return yield* failed("unsupported-host");
    const status = yield* read("check_permissions", {}, permissions, "driver-unavailable");
    // The driver posts events under its Accessibility grant.
    return [
      { permission: "screen-recording" as const, granted: status.screen_recording },
      { permission: "accessibility" as const, granted: status.accessibility },
      { permission: "event-synthesizing" as const, granted: status.accessibility },
    ];
  });
  const ready = Effect.gen(function* () {
    const missing = (yield* grants).find((grant) => !grant.granted);
    if (missing) return yield* failed(`${missing.permission}-denied`);
  });
  const apps = Effect.gen(function* () {
    yield* ready;
    const { apps } = yield* read("list_apps", {}, appList);
    return apps.flatMap((app) =>
      app.running && app.pid > 0
        ? [{ appId: appKey(app), name: app.name.slice(0, 128), pid: app.pid }]
        : [],
    );
  });
  const listWindows = (pid: number) =>
    read("list_windows", { pid }, windowList, "window-lost").pipe(
      Effect.map(({ windows }) =>
        // A pid lists every layer. Only a normal window with a size can be observed.
        windows.filter(
          (w) =>
            w.pid === pid &&
            w.layer === 0 &&
            w.kind == null &&
            w.bounds.width > 0 &&
            w.bounds.height > 0,
        ),
      ),
    );
  const windows = Effect.fn("Cua.windows")(function* (appId: string) {
    const app = (yield* apps).find((a) => a.appId === appId);
    if (!app) return yield* failed("window-lost");
    return (yield* listWindows(app.pid)).map((w) => ({
      id: String(w.window_id),
      title: (app.name + ": " + (w.title ?? "")).slice(0, 256),
    }));
  });
  // Takes the window's image. Only an agent's image can ground a click: a display-only one
  // leaves the driver's capture for the agent's click untouched.
  const image = Effect.fn("Cua.image")(function* (target: PluginPreviewTarget, display: boolean) {
    const selected = ids(target);
    const directory = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cua-")),
        catch: unrecognized,
      }),
      (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
    );
    const file = NodePath.join(directory, "window.png");
    const state = yield* read(
      "get_window_state",
      { ...selected, include_accessibility_tree: false, ...(display && { display_only: true }) },
      windowState,
      "capture-failed",
      file,
    );
    if (state.pid !== selected.pid || state.window_id !== selected.window_id)
      return yield* failed("window-lost");
    if (state.screenshot_frame_valid === false) return yield* failed("invalid-image");
    const pixels = { width: state.screenshot_width, height: state.screenshot_height };
    const bytes = yield* Effect.tryPromise({
      try: () => readPng(file, pixels.width, pixels.height),
      catch: () => "invalid-image" as const,
    });
    return { pixels, bytes, bounds: state.window_bounds, capture: state.capture_id };
  });
  const capture = Effect.fn("Cua.capture")(function* ({
    target,
    purpose,
    authorize,
  }: Parameters<FeaturePreviewImplementation["capture"]>[0]) {
    const { pid, window_id } = ids(target);
    if (!(yield* listWindows(pid)).some((w) => w.window_id === window_id))
      return yield* failed("window-lost");
    yield* authorize;
    const captured = yield* Clock.currentTimeMillis;
    const { pixels, bytes, bounds, capture } = yield* image(target, purpose === "viewer").pipe(
      // The driver reports a missing grant as a failed capture. Name the grant instead.
      Effect.catch((reason) =>
        reason === "capture-failed" || reason === "accessibility-denied"
          ? ready.pipe(Effect.andThen(failed(reason)))
          : failed(reason),
      ),
    );
    const { x, y, width, height } = bounds;
    const scale = pixels.width / width;
    // The image is the whole window, so both axes scale alike to within a rounded pixel.
    if (Math.abs(height * scale - pixels.height) > 1) return yield* failed("invalid-image");
    if (purpose === "agent" && !capture) return yield* failed("driver-incompatible");
    return {
      ...pixels,
      bytes,
      contentType: "image/png" as const,
      capturedAt: DateTime.formatIso(DateTime.makeUnsafe(captured)),
      geometry: {
        coordinateSystem: "window" as const,
        origin: { x, y },
        logicalSize: { width, height },
        pixelScale: scale,
        rotation: 0 as const,
      },
      ...(purpose === "agent" &&
        capture && {
          receipt: yield* Schema.encodeEffect(receipt)({
            appId: target.sourceSessionId,
            windowId: target.targetId,
            capture,
            width,
            height,
            pixels,
            image: digest(bytes),
            captured,
          }).pipe(Effect.mapError(unrecognized)),
        }),
    };
  }, Effect.mapError(nativeError));
  // The driver confirms a click only when it can read a value back, which a press rarely
  // offers. A window that looks different afterwards is the evidence an agent would seek.
  const changed = Effect.fn("Cua.changed")(function* (target: PluginPreviewTarget, before: string) {
    for (const wait of [150, 250, 400]) {
      yield* Effect.sleep(wait);
      const after = yield* image(target, true).pipe(Effect.scoped, Effect.option);
      if (after._tag === "Some" && digest(after.value.bytes) !== before) return true;
    }
    return false;
  });
  const click = Effect.fn("Cua.click")(function* ({
    target,
    receipt: token,
    x,
    y,
    authorize,
  }: Parameters<NonNullable<FeaturePreviewImplementation["click"]>>[0]) {
    const frame = yield* Schema.decodeEffect(receipt)(token).pipe(
      Effect.mapError(() => "stale-observation" as const),
    );
    if (frame.appId !== target.sourceSessionId || frame.windowId !== target.targetId)
      return yield* failed("window-lost");
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      y < 0 ||
      x >= frame.width ||
      y >= frame.height
    )
      return yield* failed("invalid-point");
    yield* authorize;
    const age = (yield* Clock.currentTimeMillis) - frame.captured;
    if (age < 0 || age > 10_000) return yield* failed("stale-observation");
    const { session, ...window } = ids(target);
    const output = yield* call(
      "click",
      {
        session,
        target: { kind: "window", ...window },
        // The driver takes pixels of the image it captured. It spends the capture with the
        // click, so the same frame cannot click twice.
        x: (x * frame.pixels.width) / frame.width,
        y: (y * frame.pixels.height) / frame.height,
        capture_id: frame.capture,
        delivery_mode: "background",
      },
      8000,
    ).pipe(
      Effect.mapError((error) => {
        if (!(error instanceof Error && "code" in error)) return clickFailure("input-unconfirmed");
        if (error.code === "ETIMEDOUT") return clickFailure("input-timeout");
        if (error.code === 1) {
          const refused = refusal("stdout" in error ? error.stdout : undefined);
          // Only a refusal sent nothing, so the agent may observe and try again. Any other
          // failed call may have reached the app.
          return refused._tag === "Some" && refused.value.effect === "refused"
            ? clickFailure(
                refused.value.code.startsWith("capture_")
                  ? "stale-observation"
                  : readFailure(refused.value.code, "background-click-refused"),
                false,
              )
            : clickFailure("input-unconfirmed");
        }
        // The driver was not there to take the click.
        const reason = hostFailure(error, "input-unconfirmed");
        return clickFailure(reason, reason === "input-unconfirmed");
      }),
    );
    const result = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(actionResult))(
      output,
    ).pipe(Effect.mapError(() => clickFailure("input-unconfirmed")));
    if (result.effect === "confirmed") return;
    if (result.effect === "refused")
      return yield* clickFailure(
        readFailure(result.error?.code ?? "", "background-click-refused"),
        false,
      );
    if (yield* changed(target, frame.image)) return;
    return yield* clickFailure(
      result.effect === "unverifiable" ? "input-dispatched-unverified" : "input-unconfirmed",
    );
  }, Effect.mapError(nativeError));
  return {
    apps,
    windows,
    implementation: {
      declaration: preview,
      capture,
      click,
      readiness: grants.pipe(Effect.mapError(nativeError)),
    },
  };
}
