// oxlint-disable-next-line effecttsgo/node-builtin-import -- The fake driver must write bytes to the path the adapter names.
import * as NodeFSP from "node:fs/promises";
import { expect, it } from "#test/effect";
import { EnvironmentId, ProjectId, ThreadId } from "t3_api/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { PNG } from "pngjs";
import { makeCua } from "./cua.ts";
import { type CuaHost, isOlder, recovering } from "./driver.ts";

const scope = {
  environmentId: EnvironmentId.make("mac"),
  projectId: ProjectId.make("project"),
  threadId: ThreadId.make("thread"),
};
const target = {
  executionHostId: scope.environmentId,
  sourceSessionId: "37:com.apple.Notes",
  targetId: "45",
  title: "Notes: Test",
};
const refused = (code: string, effect = "refused") =>
  Object.defineProperty(Object.assign(new Error("private"), { code: 1 }), "stdout", {
    value: JSON.stringify({ code, effect, status: effect === "refused" ? "refused" : "failed" }),
  });
const png = (width: number, height: number, shade: number) => {
  const image = new PNG({ width, height });
  image.data.fill(shade);
  return PNG.sync.write(image);
};

const fixture = (scale = 1) => {
  const state = {
    scale,
    bounds: { x: -50.5, y: 72, width: 64, height: 48 },
    granted: { accessibility: true, screen_recording: true },
    calls: [] as Array<{ tool: string; input: Record<string, unknown> }>,
    fail: {} as Record<string, unknown>,
    click: { effect: "confirmed", route: "accessibility" } as Record<string, unknown>,
    /** The window looks different once a click has been sent. */
    changes: true,
    captures: 0,
  };
  const host: CuaHost = {
    platform: "darwin",
    prepare: async () => {},
    stop: async () => {},
    call: async (tool, input, options) => {
      state.calls.push({ tool, input: input as Record<string, unknown> });
      if (state.fail[tool]) throw state.fail[tool];
      switch (tool) {
        case "check_permissions":
          return JSON.stringify({ ...state.granted, input_monitoring: true });
        case "list_apps":
          return JSON.stringify({
            apps: [
              { name: "Notes", pid: 37, running: true, bundle_id: "com.apple.Notes" },
              { name: "Mail", pid: 0, running: false, bundle_id: "com.apple.mail" },
              { name: "Helper", pid: 51, running: true, bundle_id: null },
            ],
          });
        case "list_windows":
          return JSON.stringify({
            windows: [
              { window_id: 45, pid: 37, layer: 0, title: "Test", bounds: state.bounds },
              { window_id: 46, pid: 37, layer: 8, title: "Menu", bounds: state.bounds },
              { window_id: 47, pid: 37, layer: 0, title: "", bounds: { width: 0, height: 0 } },
              {
                window_id: 48,
                pid: 37,
                layer: 0,
                title: "Popup",
                kind: "passive_popup",
                bounds: state.bounds,
              },
            ],
          });
        case "get_window_state": {
          const width = Math.round(state.bounds.width * state.scale);
          const height = Math.round(state.bounds.height * state.scale);
          const clicked = state.calls.some((call) => call.tool === "click");
          await NodeFSP.writeFile(
            options.screenshot!,
            png(width, height, clicked && state.changes ? 200 : 100),
          );
          return JSON.stringify({
            pid: 37,
            window_id: 45,
            screenshot_width: width,
            screenshot_height: height,
            screenshot_mime_type: "image/png",
            screenshot_frame_valid: true,
            window_bounds: state.bounds,
            ...(input as { display_only?: boolean }).display_only
              ? {}
              : { capture_id: "capture_" + ++state.captures },
          });
        }
        case "click":
          return JSON.stringify(state.click);
        default:
          throw new Error("Unexpected tool " + tool);
      }
    },
  };
  const cua = makeCua(host);
  const capture = (purpose: "agent" | "viewer" = "agent") =>
    cua.implementation
      .capture({ scope, target, purpose, authorize: Effect.void })
      .pipe(Effect.scoped);
  const click = (receipt: string, x = 23, y = 12) =>
    cua.implementation.click!({ target, receipt, x, y, authorize: Effect.void }).pipe(
      Effect.scoped,
    );
  return { state, cua, capture, click };
};

it.effect("lists running apps and the normal windows of the chosen one", () =>
  Effect.gen(function* () {
    const { cua } = fixture();
    expect(yield* cua.apps).toEqual([
      { appId: "37:com.apple.Notes", name: "Notes", pid: 37 },
      { appId: "51:Helper", name: "Helper", pid: 51 },
    ]);
    expect(yield* cua.windows("37:com.apple.Notes")).toEqual([{ id: "45", title: "Notes: Test" }]);
    // The pid now belongs to another app.
    expect(yield* Effect.flip(cua.windows("37:com.apple.Mail"))).toBe("window-lost");
  }),
);

it.effect.each([1, 2])("captures a whole window at %sx for an agent", (scale) =>
  Effect.gen(function* () {
    const { capture, state } = fixture(scale);
    const frame = yield* capture();
    expect(frame).toMatchObject({
      width: 64 * scale,
      height: 48 * scale,
      contentType: "image/png",
      geometry: {
        coordinateSystem: "window",
        origin: { x: -50.5, y: 72 },
        logicalSize: { width: 64, height: 48 },
        pixelScale: scale,
      },
    });
    expect(frame.receipt).toBeTypeOf("string");
    expect(state.calls.at(-1)).toEqual({
      tool: "get_window_state",
      input: { session: "t3-37-45", pid: 37, window_id: 45, include_accessibility_tree: false },
    });
  }),
);

it.effect("gives a viewer an image that cannot click", () =>
  Effect.gen(function* () {
    const { capture, state } = fixture();
    const frame = yield* capture("viewer");
    expect(frame.receipt).toBeUndefined();
    expect(state.calls.at(-1)?.input).toMatchObject({ display_only: true });
  }),
);

it.effect("clicks the image pixel under a window point, once per capture", () =>
  Effect.gen(function* () {
    const { capture, click, state } = fixture(2);
    const frame = yield* capture();
    yield* click(frame.receipt!);
    expect(state.calls.at(-1)).toEqual({
      tool: "click",
      input: {
        session: "t3-37-45",
        target: { kind: "window", pid: 37, window_id: 45 },
        x: 46,
        y: 24,
        capture_id: "capture_1",
        delivery_mode: "background",
      },
    });
  }),
);

// These wait for the window to change, in real time.
it.live("counts a click the driver could not verify as done when the window changed", () =>
  Effect.gen(function* () {
    const { capture, click, state } = fixture();
    state.click = { effect: "unverifiable", route: "accessibility" };
    const frame = yield* capture();
    yield* click(frame.receipt!);
    // The check must not spend or replace the capture of the next click.
    expect(state.calls.at(-1)?.input).toMatchObject({ display_only: true });
  }),
);

it.live.each([
  ["unverifiable", "input-dispatched-unverified"],
  ["suspected_noop", "input-unconfirmed"],
] as const)("reports a %s click that changed nothing as uncertain", ([effect, reason]) =>
  Effect.gen(function* () {
    const { capture, click, state } = fixture();
    state.click = { effect, route: "synthetic_events" };
    state.changes = false;
    const frame = yield* capture();
    expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({
      code: "input-uncertain",
      reason,
    });
  }),
);

it.effect.each([
  ["capture_not_found", "stale-observation"],
  ["target_occluded", "background-click-refused"],
  ["window_not_found", "window-lost"],
] as const)("reports a click refused with %s as not sent", ([code, reason]) =>
  Effect.gen(function* () {
    const { capture, click, state } = fixture();
    const frame = yield* capture();
    state.fail.click = refused(code);
    const error = yield* Effect.flip(click(frame.receipt!));
    expect(error).toMatchObject({ code: "unavailable", reason });
  }),
);

it.effect.each([
  [Object.assign(new Error("Command timed out."), { code: "ETIMEDOUT" }), "input-timeout"],
  // The driver says the input went out and may have done its work.
  [refused("window_not_found", "unknown"), "input-unconfirmed"],
  [refused("operation_failed", "none"), "input-unconfirmed"],
] as const)("reports a click that failed without a refusal as possibly sent", ([error, reason]) =>
  Effect.gen(function* () {
    const { capture, click, state } = fixture();
    const frame = yield* capture();
    state.fail.click = error;
    expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({
      code: "input-uncertain",
      reason,
    });
  }),
);

it.effect("refuses a point outside the window, another window and an old frame", () =>
  Effect.gen(function* () {
    const { capture, cua, click, state } = fixture();
    const frame = yield* capture();
    expect(yield* Effect.flip(click(frame.receipt!, 64, 12))).toMatchObject({
      reason: "invalid-point",
    });
    const other = cua.implementation.click!({
      target: { ...target, targetId: "46" },
      receipt: frame.receipt!,
      x: 1,
      y: 1,
      authorize: Effect.void,
    }).pipe(Effect.scoped);
    expect(yield* Effect.flip(other)).toMatchObject({ reason: "window-lost" });
    yield* TestClock.adjust(10_001);
    expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({
      reason: "stale-observation",
    });
    expect(state.calls.some((call) => call.tool === "click")).toBe(false);
  }),
);

it.effect("names the missing macOS grant", () =>
  Effect.gen(function* () {
    const { capture, cua, state } = fixture();
    state.granted.screen_recording = false;
    expect(yield* cua.implementation.readiness!).toEqual([
      { permission: "screen-recording", granted: false },
      { permission: "accessibility", granted: true },
      { permission: "event-synthesizing", granted: true },
    ]);
    expect(yield* Effect.flip(cua.apps)).toBe("screen-recording-denied");
    // The driver reports a capture without the grant only as a failed capture.
    state.fail.get_window_state = refused("capture_unavailable");
    expect(yield* Effect.flip(capture())).toMatchObject({ reason: "screen-recording-denied" });
  }),
);

it.effect.each([
  ["list_windows", refused("window_not_found"), "window-lost"],
  ["get_window_state", refused("screen_locked"), "screen-locked"],
  ["get_window_state", refused("capture_unavailable"), "capture-failed"],
  ["list_windows", Object.assign(new Error(), { code: "not-installed" }), "driver-not-installed"],
  ["list_windows", Object.assign(new Error(), { code: "incompatible" }), "driver-incompatible"],
  ["list_windows", Object.assign(new Error(), { code: "unavailable" }), "driver-unavailable"],
  ["get_window_state", Object.assign(new Error(), { code: "ETIMEDOUT" }), "driver-unavailable"],
] as const)("reports a failed %s as its cause", ([tool, error, reason]) =>
  Effect.gen(function* () {
    const { capture, state } = fixture();
    state.fail[tool] = error;
    expect(yield* Effect.flip(capture())).toMatchObject({ code: "capture", reason });
  }),
);

it("compares driver versions by their numbers", () => {
  expect(isOlder("0.91.0", "0.91.1")).toBe(true);
  expect(isOlder("0.9.9", "0.91.1")).toBe(true);
  expect(isOlder("0.91.1", "0.91.1")).toBe(false);
  expect(isOlder("0.91.2-nightly.20270101", "0.91.1")).toBe(false);
  expect(isOlder("1.0", "0.91.1")).toBe(false);
});

const options = { signal: new AbortController().signal, timeoutMs: 1000 };
const notRunning = () =>
  Object.defineProperty(Object.assign(new Error("exit"), { code: 1 }), "stdout", {
    value: "Cua Driver daemon is not running",
  });

it("restarts a daemon that stopped answering and asks again", async () => {
  const log: string[] = [];
  let failures = [notRunning()];
  const call = recovering(
    async (tool) => {
      log.push(tool);
      const failure = failures.shift();
      if (failure) throw failure;
      return "{}";
    },
    async () => void log.push("restart"),
  );
  await expect(call("list_apps", {}, options)).resolves.toBe("{}");
  expect(log).toEqual(["list_apps", "restart", "list_apps"]);

  // A refusal is an answer, so the daemon is left alone.
  log.length = 0;
  failures = [refused("window_not_found")];
  await expect(call("list_windows", {}, options)).rejects.toMatchObject({ code: 1 });
  expect(log).toEqual(["list_windows"]);
});

it("never sends a click again", async () => {
  const log: string[] = [];
  const call = recovering(
    async (tool) => {
      log.push(tool);
      throw Object.assign(new Error("Command timed out."), { code: "ETIMEDOUT" });
    },
    async () => void log.push("restart"),
  );
  await expect(call("click", {}, options)).rejects.toMatchObject({ code: "ETIMEDOUT" });
  expect(log).toEqual(["click"]);
});
