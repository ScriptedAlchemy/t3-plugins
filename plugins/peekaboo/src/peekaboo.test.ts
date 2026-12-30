// oxlint-disable-next-line effecttsgo/node-builtin-import -- The fake CLI must write bytes to the same temporary path as Peekaboo.
import * as NodeFSP from "node:fs/promises";
import { expect, it } from "#test/effect";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  NativePreviewFailure,
  PluginPreviewError,
} from "t3_api/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { PNG } from "pngjs";
import { makePeekaboo, type PeekabooHost } from "./peekaboo.ts";

const diagnostic = (reason: string) =>
  Schema.is(NativePreviewFailure)(reason) ? reason : "input-unconfirmed";
const scope = {
  environmentId: EnvironmentId.make("mac"),
  projectId: ProjectId.make("project"),
  threadId: ThreadId.make("thread"),
};
const target = {
  executionHostId: scope.environmentId,
  sourceSessionId: "37.9007199254740993",
  targetId: "45",
  title: "Notes",
};
const snapshot = "ps1_" + "a".repeat(32);
const identity = { pid: 37, window_id: 45, process_start_identity_decimal: "9007199254740993" };
const targetReceipt = {
  ...identity,
  process_start_identity: JSON.rawJSON(identity.process_start_identity_decimal),
};
const confirmed = {
  state: "confirmed_change",
  effect: "confirmed",
  route: "bridge",
  delivery_mechanism: "accessibility_action",
  delivery_mode: "background",
  dispatched_unit_count: 1,
  evidence: "verified_change",
  dispatch_state: "dispatched",
  retry_safety: "not_applicable",
  escalation: "none",
  mutation_dispatched: true,
  retry_safe: false,
  requires_fresh_observation: false,
};
const fixture = (scale: number, fraction = 0, width = 64 + fraction, height = 48) => {
  const origin = { x: -50 - fraction, y: 72 + fraction };
  const input = { x: 23, y: 12 };
  const resolved = { x: origin.x + input.x, y: origin.y + input.y };
  const coordinate = {
    coordinateSpace: "window_relative",
    input,
    resolved,
    targetWindow: { windowID: 45, title: "Test", bounds: { ...origin, width, height } },
    targetPID: 37,
    targetApp: "Notes",
  };
  const clickResult = {
    targetWindowId: 45,
    targetWindowTitle: "Test",
    targetApp: "Notes",
    waitTime: 0,
    executionTime: 0.05,
    deliveryMode: "background",
    clickType: "single",
    coordinateSpace: "window_relative",
    inputCoordinates: input,
    screenCoordinates: resolved,
    clickLocation: resolved,
    targetPoint: { source: "coordinates", original: input, resolved, coordinate },
  };
  const response = {
    success: true,
    effect: "confirmed",
    outcome: confirmed,
    target_identity: { kind: "window", ...identity },
    target_receipt: targetReceipt,
    data: clickResult,
  };
  const logicalBounds = [
    [origin.x, origin.y],
    [width, height],
  ];
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
  const state = {
    generation: identity.process_start_identity_decimal,
    width,
    x: origin.x,
    duplicate: false,
    id: 45,
    selected: 45,
    denied: "",
    timeoutAt: "",
    readFailure: undefined as { command: string; stdout: string } | undefined,
    exitCode: 0,
    preflights: 0,
    captures: 0,
    clicks: 0,
    corrupt: false,
    response: response as Record<string, unknown>,
    observed: {
      requested_kind: "pid",
      resolved_kind: "window-id",
      source: "window-id",
      hints: [],
      open_if_needed: false,
      window_id: 45,
      bounds: logicalBounds,
    },
    captureEvidence: {} as Record<string, unknown>,
    size,
    scale,
  };
  const host: PeekabooHost = {
    platform: "darwin",
    execute: async (args) => {
      if (args[0] === state.timeoutAt)
        throw Object.assign(new Error("Command timed out."), { code: "ETIMEDOUT" });
      if (state.readFailure && args[0] === state.readFailure.command)
        throw Object.assign(new Error("private"), { code: 1, stdout: state.readFailure.stdout });
      const flag = (name: string) => args[args.indexOf(name) + 1];
      const data = (value: unknown) => JSON.stringify({ success: true, data: value });
      switch (args[0]) {
        case "permissions":
          return data({
            source: "bridge",
            permissions: ["Screen Recording", "Accessibility", "Event Synthesizing"].map(
              (name) => ({ name, isGranted: name !== state.denied }),
            ),
          });
        case "app":
          return data({
            apps: [{ name: "Notes", pid: 37, process_start_identity_decimal: state.generation }],
          });
        case "window":
          state.preflights++;
          expect(flag("--pid")).toBe("37");
          return data({
            target_application_info: { pid: 37 },
            windows: Array.from({ length: state.duplicate ? 2 : 1 }, () => ({
              window_id: state.id,
              window_title: "Test",
              bounds: { x: Math.trunc(state.x), y: 72, width: Math.trunc(state.width), height },
            })),
          });
        case "see": {
          state.captures++;
          expect(flag("--window-id")).toBe("45");
          expect(flag("--pid")).toBe("37");
          expect(args).toContain("--no-elements");
          expect(flag("--format")).toBe("png");
          const file = flag("--path")!;
          const image = new PNG(size);
          image.data.fill(0);
          image.data[4 * (Math.round(12 * scale) * size.width + Math.round(23 * scale))] = 255;
          const bytes = PNG.sync.write(image);
          if (state.corrupt) bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
          await NodeFSP.writeFile(file, bytes);
          return JSON.stringify({
            success: true,
            target_receipt: targetReceipt,
            ...state.captureEvidence,
            data: {
              files: [{ window_id: state.selected, path: file, mime_type: "image/png" }],
              snapshot_id: snapshot,
              observations: [
                {
                  target: state.observed,
                  coordinates: {
                    coordinate_space: "global_display_points",
                    logical_bounds: logicalBounds,
                    scale_factor: state.scale,
                    image_size_pixels: size,
                  },
                },
              ],
            },
          });
        }
        case "click":
          state.clicks++;
          expect(args).toEqual([
            "click",
            "--pid",
            "37",
            "--window-id",
            "45",
            "--snapshot",
            snapshot,
            "--at",
            "23,12",
          ]);
          if (state.exitCode)
            throw Object.assign(new Error("private"), {
              code: state.exitCode,
              stdout: JSON.stringify(state.response),
            });
          return JSON.stringify(state.response);
        default:
          throw new Error("Unexpected command");
      }
    },
  };
  const { implementation } = makePeekaboo(host);
  const capture = (
    purpose: "agent" | "viewer" = "agent",
    authorize: Effect.Effect<void, PluginPreviewError> = Effect.void,
  ) => Effect.scoped(implementation.capture({ scope, target, purpose, authorize }));
  const click = (
    token: string,
    x = 23,
    y = 12,
    authorize: Effect.Effect<void, PluginPreviewError> = Effect.void,
  ) => Effect.scoped(implementation.click({ target, receipt: token, x, y, authorize }));
  return { state, capture, click, host, response };
};

it.effect("does not spend the click window repeating discovery after the snapshot", () =>
  Effect.gen(function* () {
    const { state, capture, click } = fixture(1);
    const frame = yield* capture();
    expect(state.preflights).toBe(1);
    yield* TestClock.adjust(7_400);
    yield* click(frame.receipt!);
    expect(state.preflights).toBe(2);
    expect(state.clicks).toBe(1);
  }),
);

it.effect("distinguishes a slow Bridge from a lost window and an uncertain click", () =>
  Effect.gen(function* () {
    const { state, capture, click } = fixture(1);
    for (const step of ["window", "see"]) {
      state.timeoutAt = step;
      expect(yield* Effect.flip(capture())).toMatchObject({
        reason: "peekaboo-bridge-unavailable",
      });
    }
    state.timeoutAt = "click";
    const frame = yield* capture();
    expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({
      code: "input-uncertain",
      reason: diagnostic("input-timeout"),
    });
  }),
);

it.effect("keeps a locked Mac and other read failures distinct from a lost target", () =>
  Effect.gen(function* () {
    const { state, capture } = fixture(1);
    const locked =
      "Capture failed: Screen capture is unavailable while the macOS GUI session is locked.";
    for (const [command, code, message, reason] of [
      ["see", "CAPTURE_FAILED", locked, "screen-locked"],
      ["see", "CAPTURE_FAILED", "private", "capture-failed"],
      ["see", "PERMISSION_ERROR_SCREEN_RECORDING", "private", "screen-recording-denied"],
      ["see", "WINDOW_NOT_FOUND", locked, "window-lost"],
      ["window", "TIMEOUT", "private", "peekaboo-bridge-unavailable"],
      ["window", "UNKNOWN_ERROR", "private", "peekaboo-incompatible"],
    ] as const) {
      state.readFailure = {
        command,
        stdout: JSON.stringify({ success: false, error: { code, message, details: "private" } }),
      };
      const error = yield* Effect.flip(capture());
      expect(error).toMatchObject({
        code: "capture",
        reason: Schema.is(NativePreviewFailure)(reason) ? reason : "peekaboo-bridge-unavailable",
      });
      expect(JSON.stringify(error)).not.toContain("private");
    }
    state.readFailure = { command: "see", stdout: "private" };
    expect(yield* Effect.flip(capture())).toMatchObject({ reason: "peekaboo-incompatible" });
    expect(state.clicks).toBe(0);
    state.readFailure = undefined;
    expect((yield* capture()).receipt).toBeDefined();
  }),
);

it.effect.each([1, 2])("delivers the same window-local point from a %ix image", (scale) =>
  Effect.gen(function* () {
    const { state, capture, click } = fixture(scale);
    expect((yield* capture("viewer")).receipt).toBeUndefined();
    const frame = yield* capture();
    expect(frame.geometry).toEqual({
      coordinateSystem: "window",
      origin: { x: -50, y: 72 },
      logicalSize: { width: 64, height: 48 },
      pixelScale: scale,
      rotation: 0,
    });
    const image = PNG.sync.read(Buffer.from(frame.bytes));
    const pixel = image.data.indexOf(255) / 4;
    yield* click(
      frame.receipt!,
      (pixel % image.width) / frame.geometry!.pixelScale,
      Math.floor(pixel / image.width) / frame.geometry!.pixelScale,
    );
    expect(state.clicks).toBe(1);
  }),
);

it.effect.each([1.1, 1.15])("accepts only multiplication roundoff on both axes at %sx", (scale) =>
  Effect.gen(function* () {
    const { capture, state } = fixture(scale, 0, 400, 400);
    const frame = yield* capture();
    expect(frame.geometry?.pixelScale).toBe(scale);
    expect(frame.width).toBe(scale === 1.1 ? 440 : 460);
    expect(frame.height).toBe(frame.width);
    expect(frame.receipt).toBeDefined();
    for (const axis of ["width", "height"] as const) {
      state.size[axis]++;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "invalid-image" });
      state.size[axis]--;
    }
    state.scale += 1e-10;
    expect(yield* Effect.flip(capture())).toMatchObject({ reason: "invalid-image" });
  }),
);

it.effect(
  "keeps the exact Retina snapshot when the list truncates a negative origin and size",
  () =>
    Effect.gen(function* () {
      const { state, capture, click } = fixture(2, 0.5);
      const frame = yield* capture();
      expect(frame.geometry).toMatchObject({
        origin: { x: -50.5, y: 72.5 },
        logicalSize: { width: 64.5, height: 48 },
        pixelScale: 2,
      });
      expect(JSON.parse(frame.receipt!)).toMatchObject({
        snapshot,
        bounds: { x: -50.5, width: 64.5 },
      });
      expect(yield* Effect.flip(click(frame.receipt!, 23.5))).toMatchObject({
        reason: "invalid-point",
      });
      state.width = 65;
      expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({ reason: "window-changed" });
      state.width = 64.5;
      state.x = -51;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-changed" });
      state.x = -50.5;
      state.duplicate = true;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-lost" });
      expect(state.clicks).toBe(0);
      state.duplicate = false;
      yield* click(frame.receipt!);
      expect(state.clicks).toBe(1);
    }),
);

it.effect.each(["target_identity", "target_receipt", "targetPID", "targetWindow"] as const)(
  "leaves a dispatched background click uncertain without %s",
  (field) =>
    Effect.gen(function* () {
      const { state, capture, click, response } = fixture(2, 0.5);
      const frame = yield* capture();
      const owner =
        field === "target_identity" || field === "target_receipt"
          ? response
          : response.data.targetPoint.coordinate;
      Reflect.deleteProperty(owner, field);
      expect(yield* Effect.flip(click(frame.receipt!))).toMatchObject({
        code: "input-uncertain",
        reason: "input-unconfirmed",
      });
      expect(state.clicks).toBe(1);
    }),
);

it.effect("requires consistent no-dispatch evidence on a failed CLI exit", () =>
  Effect.gen(function* () {
    const { state, capture, click } = fixture(1);
    const refused = {
      state: "refused",
      effect: "refused",
      route: "bridge",
      evidence: "request_refused",
      dispatch_state: "none",
      retry_safety: "safe",
      escalation: "refresh_target",
      refusal_reason: "target_unavailable",
      mutation_dispatched: false,
      retry_safe: true,
      requires_fresh_observation: false,
    };
    state.exitCode = 1;
    const error = {
      code: "SNAPSHOT_STALE",
      message: "private",
      retry_safe: true,
      mutation_dispatched: false,
    };
    const failure = { success: false, effect: "refused", outcome: refused, error };
    state.response = { ...failure, outcome: { ...refused, route: "local" } };
    const attempt = Effect.gen(function* () {
      return yield* Effect.flip(click((yield* capture()).receipt!));
    });
    expect(yield* attempt).toMatchObject({ code: "unavailable", reason: "stale-observation" });
    state.response = { ...failure, error: { ...error, code: "ACTION_FAILED" } };
    const result = yield* attempt;
    expect(result).toMatchObject({
      code: "unavailable",
      reason: diagnostic("background-click-refused"),
    });
    expect(JSON.stringify(result)).not.toContain("private");
    state.response = { ...failure, outcome: { ...refused, mutation_dispatched: true } };
    expect(yield* attempt).toMatchObject({ code: "input-uncertain", reason: "input-unconfirmed" });
    state.exitCode = 2;
    state.response = failure;
    expect(yield* attempt).toMatchObject({ code: "input-uncertain", reason: "input-unconfirmed" });
    expect(state.clicks).toBe(4);
  }),
);

it.effect("never confirms contradictory or unverified background click evidence", () =>
  Effect.gen(function* () {
    const { state, capture, click, response } = fixture(2, 0.5);
    const { data, target_identity } = response;
    const { targetPoint } = data;
    const { coordinate } = targetPoint;
    const otherGeneration = { ...identity, process_start_identity_decimal: "9007199254740992" };
    const truncated = { x: -27, y: 84 };
    const unverified = {
      ...confirmed,
      effect: "unverifiable",
      state: "dispatched_unverified",
      evidence: "delivery_accepted",
      retry_safety: "unsafe",
      escalation: "observe_before_retry",
      requires_fresh_observation: true,
    };
    state.response = { ...response, effect: "unverifiable", outcome: unverified };
    expect(yield* Effect.flip(click((yield* capture()).receipt!))).toMatchObject({
      code: "input-uncertain",
      reason: diagnostic("input-dispatched-unverified"),
    });
    const cases = [
      { effect: "unverifiable", outcome: unverified, data: { ...data, targetWindowId: 46 } },
      { effect: undefined },
      { outcome: unverified },
      { outcome: undefined },

      {
        outcome: {
          ...confirmed,
          state: "confirmed_no_change",
          evidence: "verified_no_change",
          dispatch_state: "none",
          mutation_dispatched: false,
          delivery_mode: undefined,
          delivery_mechanism: undefined,
          dispatched_unit_count: undefined,
        },
      },
      { outcome: { ...confirmed, mutation_dispatched: false } },
      { outcome: { ...confirmed, dispatch_state: "none" } },
      { outcome: { ...confirmed, refusal_reason: "target_unavailable" } },
      { outcome: { ...confirmed, delivery_mode: "foreground" } },
      { outcome: { ...confirmed, dispatched_unit_count: 2 } },
      {
        target_identity: { kind: "window", ...otherGeneration },
        target_receipt: { ...otherGeneration, process_start_identity: 9007199254740992 },
      },
      { target_identity: { ...target_identity, pid: 38 } },
      { target_identity: { kind: "window", ...otherGeneration } },
      { target_identity: { ...target_identity, window_id: 46 } },
      { target_receipt: { ...targetReceipt, window_id: 46 } },
      { target_receipt: { ...targetReceipt, pid: 38 } },
      { target_receipt: { ...targetReceipt, process_start_identity_decimal: "9007199254740992" } },
      { target_receipt: { ...targetReceipt, process_start_identity: 9007199254740992 } },
      { data: { ...data, targetWindowId: 46 } },
      { data: { ...data, inputCoordinates: { x: 24, y: 12 } } },
      { data: { ...data, screenCoordinates: undefined } },
      { data: { ...data, clickLocation: undefined } },
      { data: { ...data, screenCoordinates: truncated } },
      { data: { ...data, clickLocation: data.inputCoordinates } },
      { data: { ...data, targetPoint: { ...targetPoint, resolved: truncated } } },
      ...[
        { input: truncated },
        { resolved: truncated },
        { targetPID: 38 },
        { targetWindow: { ...coordinate.targetWindow, windowID: 46 } },
        {
          targetWindow: {
            ...coordinate.targetWindow,
            bounds: { ...coordinate.targetWindow.bounds, x: -50 },
          },
        },
      ].map((change) => ({
        data: {
          ...data,
          targetPoint: { ...targetPoint, coordinate: { ...coordinate, ...change } },
        },
      })),
    ];
    for (const [index, change] of cases.entries()) {
      state.response = { ...response, ...change };
      const frame = yield* capture();
      expect(yield* Effect.flip(click(frame.receipt!)), JSON.stringify(change)).toMatchObject({
        code: "input-uncertain",
        reason: "input-unconfirmed",
      });
      expect(state.clicks).toBe(index + 2);
    }
  }),
);

it.effect(
  "refuses changed images, lost targets, stale or revoked input and reports uncertain delivery",
  () =>
    Effect.gen(function* () {
      const { state, capture, click } = fixture(2);
      for (const purpose of ["agent", "viewer"] as const) {
        const before = state.preflights;
        const denied = Effect.suspend(() => {
          expect(state.preflights).toBeGreaterThan(before);
          return Effect.fail(new PluginPreviewError({ code: "forbidden" }));
        });
        expect(yield* Effect.flip(capture(purpose, denied))).toMatchObject({ code: "forbidden" });
      }
      expect(state.captures).toBe(0);
      const { receipt } = yield* capture();
      const reject = (reason: string, x = 23, y = 12) =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(click(receipt!, x, y))).toMatchObject({ reason });
        });
      yield* reject("invalid-point", 64);
      yield* reject("invalid-point", 23, 48);
      yield* reject("invalid-point", -1);
      yield* reject("invalid-point", 23, Number.NaN);
      state.width = 78;
      yield* reject("window-changed");
      state.width = 64;
      state.id = 46;
      yield* reject("window-lost");
      state.id = 45;
      state.generation = "9007199254740992";
      yield* reject("window-lost");
      state.generation = "9007199254740993";
      state.denied = "Accessibility";
      yield* reject("accessibility-denied");
      state.denied = "";
      expect(
        yield* Effect.flip(
          click(receipt!, 23, 12, Effect.fail(new PluginPreviewError({ code: "forbidden" }))),
        ),
      ).toMatchObject({ code: "forbidden" });
      yield* TestClock.adjust("11 seconds");
      yield* reject("stale-observation");
      expect(state.clicks).toBe(0);
      state.response = { success: false, error: { code: "SNAPSHOT_STALE" } };
      expect(yield* Effect.flip(click((yield* capture()).receipt!))).toMatchObject({
        code: "input-uncertain",
        reason: "input-unconfirmed",
      });
      expect(state.clicks).toBe(1);
    }),
);

it.effect(
  "rejects a different window, inconsistent scale and damaged PNG before granting a receipt",
  () =>
    Effect.gen(function* () {
      const { state, capture } = fixture(2);
      state.selected = 41;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-lost" });
      state.selected = 45;
      for (const target_identity of [undefined, { kind: "window", ...identity }]) {
        state.captureEvidence = { target_receipt: undefined, target_identity };
        expect(yield* Effect.flip(capture())).toMatchObject({ reason: "peekaboo-incompatible" });
      }
      for (const evidence of [
        { target_receipt: { ...targetReceipt, pid: 38 } },
        { target_receipt: { ...targetReceipt, window_id: 46 } },
        { target_receipt: { ...targetReceipt, process_start_identity: 9007199254740992 } },
        { target_identity: { kind: "window", ...identity, pid: 38 } },
      ]) {
        state.captureEvidence = evidence;
        expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-lost" });
        expect(state.clicks).toBe(0);
      }
      state.captureEvidence = {
        effect: "refused",
        outcome: { state: "refused", effect: "refused" },
      };
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "peekaboo-incompatible" });
      state.captureEvidence = {};
      const observed = state.observed;
      state.observed = { ...observed, window_id: 46 };
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-lost" });
      state.observed = {
        ...observed,
        bounds: [
          [-50.25, 72],
          [64, 48],
        ],
      };
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "window-changed" });
      state.observed = observed;
      state.scale = 1;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "invalid-image" });
      state.scale = 2;
      state.corrupt = true;
      expect(yield* Effect.flip(capture())).toMatchObject({ reason: "invalid-image" });
    }),
);

it.effect("distinguishes unsupported hosts, missing CLI and denied local permissions", () =>
  Effect.gen(function* () {
    const { host, state } = fixture(1);
    const missing = {
      ...host,
      execute: async () => {
        throw Object.assign(new Error(), { code: "ENOENT" });
      },
    };
    expect(yield* Effect.flip(makePeekaboo({ ...missing, platform: "linux" }).apps)).toBe(
      "unsupported-host",
    );
    expect(yield* Effect.flip(makePeekaboo(missing).apps)).toBe("peekaboo-not-installed");
    expect(
      yield* Effect.flip(makePeekaboo({ ...host, execute: async () => '{"success":false}' }).apps),
    ).toBe("peekaboo-bridge-unavailable");
    state.denied = "Screen Recording";
    expect(yield* Effect.flip(makePeekaboo(host).apps)).toBe("screen-recording-denied");
    state.denied = "Event Synthesizing";
    expect(yield* Effect.flip(makePeekaboo(host).apps)).toBe("event-synthesizing-denied");
    const commands: Array<ReadonlyArray<string>> = [];
    const readiness = makePeekaboo({
      ...host,
      execute: (args, signal) => {
        commands.push(args);
        return host.execute(args, signal);
      },
    }).implementation.readiness;
    expect(yield* readiness).toEqual([
      { permission: "screen-recording", granted: true },
      { permission: "accessibility", granted: true },
      { permission: "event-synthesizing", granted: false },
    ]);
    expect(commands).toEqual([["permissions", "status"]]);
    expect(yield* Effect.flip(makePeekaboo(missing).implementation.readiness)).toMatchObject({
      reason: "peekaboo-not-installed",
    });
  }),
);
