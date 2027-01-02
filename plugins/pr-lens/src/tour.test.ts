import { planTiles, tileForStage } from "@coldtea/pr-lens-renderer";
import type { GraphDoc } from "@coldtea/pr-lens-schema";
import { billingOrgGraph, postmarkRefactorGraph } from "@coldtea/pr-lens-schema/examples";
import { expect, it } from "@rstest/core";

import {
  aim,
  camera,
  citePlace,
  focusLights,
  mapLine,
  mapOpen,
  mapStep,
  pins,
  stopTiles,
  union,
  wholeCamera,
  type Box,
  type Light,
  type MapState,
  type Tile,
} from "./tourPlan.ts";

/** A document's diagrams as the tour draws them. */
function tilesOf(doc: GraphDoc): Tile[] {
  return planTiles(doc).map((plan) => {
    const drawn = plan.draw("light");
    return {
      id: plan.id,
      lens: plan.lens,
      title: plan.title,
      width: drawn.width,
      height: drawn.height,
      atlas: drawn.atlas,
    };
  });
}

/** Each stop of a document's tour with the diagram it plays over and what it lights there. */
function played(doc: GraphDoc) {
  const tiles = tilesOf(doc);
  const steps = doc.walkthrough?.steps ?? [];
  const staged = stopTiles(
    steps.map((step) => step.stage),
    (stage) =>
      tileForStage(
        doc,
        stage,
        tiles.map((tile, index) => ({ id: tile.id, hero: index === 0 })),
      )?.id,
    tiles[0]!.id,
  );
  return steps.map((step, index) => {
    const tile = tiles.find((entry) => entry.id === staged[index])!;
    return { step, tile, lights: focusLights(doc, step.focus, step.stage, tile.atlas) };
  });
}

const phone = { width: 288, tall: 400, tallest: 960 };
const desk = { width: 700, tall: 560, tallest: 1350 };
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.01 &&
  inner.y >= outer.y - 0.01 &&
  inner.x + inner.width <= outer.x + outer.width + 0.01 &&
  inner.y + inner.height <= outer.y + outer.height + 0.01;

it("plays every stop of the reference tours on the diagram it names, with everything it names lit", () => {
  for (const doc of [postmarkRefactorGraph, billingOrgGraph]) {
    const stops = played(doc);
    expect(stops.length).toBeGreaterThan(1);
    for (const { step, tile, lights } of stops) {
      if (step.focus.kind !== "selection") continue;
      const named = [
        ...step.focus.lanes,
        ...step.focus.nodes,
        ...step.focus.edges,
        ...step.focus.messages,
        ...step.focus.tables,
      ];
      expect(lights.map((light) => light.key.slice(light.key.lastIndexOf(":") + 1))).toEqual(named);
      for (const light of lights)
        expect(inside(light.box, { x: 0, y: 0, width: tile.width, height: tile.height })).toBe(true);
    }
  }
  expect(played(postmarkRefactorGraph).map(({ tile }) => tile.id)).toEqual([
    "view:send-pipeline-view",
    "view:send-pipeline-view",
    "view:new-batch-path",
    "view:new-batch-path",
    "view:retired-path",
  ]);
  expect(played(billingOrgGraph).map(({ tile }) => tile.lens)).toEqual([
    "data-model",
    "data-model",
    "data-model",
  ]);
});

it("lights a flow step as its own row, and frames it with the two columns it runs between", () => {
  const [first] = played(postmarkRefactorGraph);
  const { atlas } = first!.tile;
  expect(first!.lights.map((light) => light.label)).toEqual([
    "POST /email/batch · 500 msgs",
    "per-message results",
  ]);
  const post = first!.lights[0]!;
  expect(post.box).toEqual(atlas.messages["send-pipeline"]!["batch-post"]);
  expect(inside(atlas.nodes["send-broadcast-bulk"]!, post.around)).toBe(true);
  expect(inside(atlas.nodes.postmark!, post.around)).toBe(true);
});

it("lights an arrow along its line and label, and frames it with the cards at its ends", () => {
  const doc = postmarkRefactorGraph;
  const tile = tilesOf(doc).find((entry) => entry.id === "view:retired-path")!;
  const [light] = focusLights(
    doc,
    { kind: "selection", lanes: [], nodes: [], edges: ["single-to-postmark"], messages: [], tables: [] },
    { kind: "view", view: "retired-path" },
    tile.atlas,
  );
  const route = tile.atlas.routes["single-to-postmark"]!;
  expect(light).toMatchObject({ key: "edge:single-to-postmark", path: route.path, pill: route.label });
  // The line's own box runs past cards it never touches, so it is never what is lit.
  expect(light!.path).toBeDefined();
  expect(inside(tile.atlas.nodes["send-single-email"]!, light!.around)).toBe(true);
  expect(inside(tile.atlas.nodes.postmark!, light!.around)).toBe(true);
  expect(inside(tile.atlas.nodes["broadcast-queue"]!, light!.box)).toBe(false);
});

it("lights a lane down to its last card, not down the empty band under it", () => {
  const doc = postmarkRefactorGraph;
  const tile = tilesOf(doc)[0]!;
  const [lane] = focusLights(
    doc,
    { kind: "selection", lanes: ["web"], nodes: [], edges: [], messages: [], tables: [] },
    undefined,
    tile.atlas,
  );
  const drawn = tile.atlas.lanes.web!;
  const last = tile.atlas.nodes["queue-route"]!;
  expect(lane!.box.height).toBeLessThan(drawn.height);
  expect(lane!.box.y + lane!.box.height).toBeGreaterThan(last.y + last.height);
  expect(lane!.box).toMatchObject({ x: drawn.x, y: drawn.y, width: drawn.width });
});

it("leaves out a name the diagram does not draw, and keeps the rest of the stop", () => {
  const doc = postmarkRefactorGraph;
  const tile = tilesOf(doc).find((entry) => entry.id === "view:retired-path")!;
  const lights = focusLights(
    doc,
    {
      kind: "selection",
      lanes: [],
      nodes: ["process-broadcast", "build-bulk-payload"],
      edges: [],
      messages: ["enqueue"],
      tables: [],
    },
    { kind: "view", view: "retired-path" },
    tile.atlas,
  );
  expect(lights.map((light) => light.key)).toEqual(["node:process-broadcast"]);
  expect(focusLights(doc, { kind: "all" }, undefined, tile.atlas)).toEqual([]);
});

it("keeps a stop with no diagram of its own on the one the stop before it showed", () => {
  const ids = stopTiles(
    [undefined, { kind: "flow", flow: "a" }, undefined, { kind: "view", view: "gone" }, undefined],
    (stage) => (stage.kind === "flow" ? `flow:${stage.flow}` : undefined),
    "lens:architecture",
  );
  expect(ids).toEqual(["lens:architecture", "flow:a", "flow:a", "lens:architecture", "lens:architecture"]);
});

it("frames a whole stop when it reads, and the start of it when it would be a smudge", () => {
  const stops = played(billingOrgGraph);
  const arrive = stops[0]!;
  const follows = stops[1]!;
  // Two tables in one lane fit a folded phone.
  expect(aim(arrive.lights, phone)).toMatchObject({ shown: 2 });
  // Three tables across three lanes do not: the camera starts on the first and the rest stay lit.
  const narrow = aim(follows.lights, phone)!;
  expect(narrow.shown).toBe(1);
  expect(narrow.frame).toEqual(follows.lights[0]!.box);
  const view = camera(narrow.frame, phone, follows.tile);
  expect(view.scale).toBeGreaterThan(0.68);
  expect(view.scale * (narrow.frame.width + 20)).toBeLessThanOrEqual(phone.width + 0.01);
  // Asked for all together, it is shown whole however small.
  const all = camera(union(follows.lights.map((light) => light.around))!, phone, follows.tile, false);
  expect(all.scale).toBeLessThan(0.3);
  expect(aim([], phone)).toBeNull();
});

it("never shows a stop smaller than a lane across the pane, and never larger than it needs", () => {
  for (const doc of [postmarkRefactorGraph, billingOrgGraph])
    for (const room of [phone, desk])
      for (const { tile, lights } of played(doc)) {
        const target = aim(lights, room);
        if (!target) continue;
        const view = camera(target.frame, room, tile);
        expect(view.scale).toBeGreaterThanOrEqual(Math.min(0.8, room.width / 424) - 0.001);
        expect(view.scale).toBeLessThanOrEqual(1.15);
        expect(view.height).toBeLessThanOrEqual(room.tallest);
        // Everything the frame holds is on the stage, unless the frame alone is wider than the pane.
        const left = -view.x / view.scale;
        const top = -view.y / view.scale;
        const seen = { x: left, y: top, width: room.width / view.scale, height: view.height / view.scale };
        if (target.frame.width * view.scale <= room.width)
          expect(inside(target.frame, seen), `${tile.id} ${room.width}`).toBe(true);
        // The camera does not look past the picture's edge when the picture can fill the stage.
        if (tile.width * view.scale >= room.width) {
          expect(view.x).toBeLessThanOrEqual(0.001);
          expect(view.x + tile.width * view.scale).toBeGreaterThanOrEqual(room.width - 0.001);
        }
      }
});

it("never shows a flow step without the two columns it runs between", () => {
  const doc = postmarkRefactorGraph;
  const { tile, lights } = played(doc)[0]!;
  const sender = tile.atlas.nodes["send-broadcast-bulk"]!;
  const postmark = tile.atlas.nodes.postmark!;
  expect(lights[0]!.heads).toEqual([
    { label: "sendBroadcastBulk", box: sender },
    { label: "Postmark", box: postmark },
  ]);

  // A folded phone and a 340 pane: the two cards and the steps are wider together than reads, so
  // the cards are pinned over the stage and the steps come up under them.
  for (const width of [286, 306]) {
    const room = { width, tall: 496, tallest: 1200 };
    const target = aim(lights, room)!;
    expect(target.shown).toBe(2);
    expect(target.frame).toEqual(union(lights.map((light) => light.box)));
    // Both steps run between the same two columns, and each is pinned once.
    expect(target.pinned.map((head) => head.label)).toEqual(["sendBroadcastBulk", "Postmark"]);
    const view = camera(target.frame, room, tile, true, target.pinned);
    // Not by shrinking: the floor is a lane across the pane.
    expect(view.scale).toBeGreaterThanOrEqual(width / 424 - 0.001);
    expect(view.band).toBeGreaterThan(0);
    const [left, right] = pins(target.pinned, view, room);
    for (const pin of [left!, right!]) {
      // Whole, on the stage, inside the band, and within a few pixels of its own column.
      expect(pin.left).toBeGreaterThanOrEqual(0);
      expect(pin.left + pin.head.box.width * view.scale).toBeLessThanOrEqual(width + 0.01);
      expect(pin.top + pin.head.box.height * view.scale).toBeLessThanOrEqual(view.band);
      expect(Math.abs(pin.left - (view.x + pin.head.box.x * view.scale))).toBeLessThan(12);
    }
    expect(left!.left + sender.width * view.scale).toBeLessThanOrEqual(right!.left);
    // The lit steps are whole, under the band.
    expect(view.y + target.frame.y * view.scale).toBeGreaterThanOrEqual(view.band);
    expect(view.y + (target.frame.y + target.frame.height) * view.scale).toBeLessThanOrEqual(view.height);
    expect(view.x + target.frame.x * view.scale).toBeGreaterThanOrEqual(0);
    expect(view.x + (target.frame.x + target.frame.width) * view.scale).toBeLessThanOrEqual(width);
  }

  // With room for all of it, the cards are simply in the frame, and nothing is pinned.
  const wide = aim(lights, desk)!;
  expect(wide.pinned).toEqual([]);
  expect(inside(sender, wide.frame) && inside(postmark, wide.frame)).toBe(true);
  expect(camera(wide.frame, desk, tile, true, wide.pinned).band).toBe(0);

  // The last step of a long flow on a short stage: wide enough, but too far under the cards.
  const last = focusLights(
    doc,
    { kind: "selection", lanes: [], nodes: [], edges: [], messages: ["write-results"], tables: [] },
    { kind: "flow", flow: "send-pipeline" },
    tile.atlas,
  );
  const short = { width: 700, tall: 180, tallest: 1200 };
  const low = aim(last, short)!;
  expect(low.frame).toEqual(last[0]!.box);
  expect(low.pinned.map((head) => head.label).sort()).toEqual(["broadcastQueue", "sendBroadcastBulk"]);
  const view = camera(low.frame, short, tile, true, low.pinned);
  for (const pin of pins(low.pinned, view, short))
    // Here there is room, so each card sits exactly over its own column.
    expect(pin.left).toBeCloseTo(view.x + pin.head.box.x * view.scale, 5);
  expect(view.y + low.frame.y * view.scale).toBeGreaterThanOrEqual(view.band);
});

it("keeps a table's title over a lit column when the card is taller than the stage likes", () => {
  const tiles = tilesOf(billingOrgGraph);
  const model = tiles.find((tile) => tile.id === "view:data-model")!;
  const place = citePlace(
    billingOrgGraph,
    { kind: "column", table: "subscription", column: "org_id" },
    tiles,
    "view:data-model",
  )!;
  const [light] = place.lights;
  const table = model.atlas.tables.subscription!;
  const rows = Object.values(model.atlas.columns.subscription!);
  const title = light!.heads![0]!;
  expect(title.label).toBe("Subscription");
  expect(title.box).toMatchObject({ x: table.x, y: table.y, width: table.width });
  expect(title.box.y + title.box.height).toBe(Math.min(...rows.map((row) => row.y)));

  // The whole card fits a phone, title and all.
  expect(aim(place.lights, phone)).toMatchObject({ frame: table, pinned: [] });
  // On a stage too short for the card, the title is pinned and the row comes up under it.
  const short = { width: 288, tall: 120, tallest: 960 };
  const target = aim(place.lights, short)!;
  expect(target.frame).toEqual(light!.box);
  expect(target.pinned).toEqual([title]);
  const view = camera(target.frame, short, model, true, target.pinned);
  expect(view.scale).toBeGreaterThanOrEqual(288 / 424 - 0.001);
  expect(view.band).toBeGreaterThan(0);
  expect(view.y + light!.box.y * view.scale).toBeGreaterThanOrEqual(view.band);
  expect(view.y + (light!.box.y + light!.box.height) * view.scale).toBeLessThanOrEqual(view.height);
});

it("shows a whole diagram across the stage, and waits for a width before it shows anything", () => {
  const tile = tilesOf(postmarkRefactorGraph)[0]!;
  const view = wholeCamera(tile, phone);
  expect(view.scale).toBeCloseTo(phone.width / tile.width, 5);
  expect(view.height).toBe(Math.round(tile.height * view.scale));
  expect(wholeCamera(tile, { width: 0, tall: 0, tallest: 0 }).scale).toBe(0);
  expect(camera({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, tall: 0, tallest: 0 }, tile).scale).toBe(0);
});

it("sends a cited word to its place, on the diagram in view when that draws it", () => {
  const doc = postmarkRefactorGraph;
  const tiles = tilesOf(doc);
  const here = citePlace(doc, { kind: "node", node: "postmark" }, tiles, "view:retired-path");
  expect(here).toMatchObject({ tile: "view:retired-path", lights: [{ key: "node:postmark" }] });
  // A card the diagram in view does not draw is found on the first that does.
  const there = citePlace(doc, { kind: "node", node: "build-bulk-payload" }, tiles, "view:retired-path");
  expect(there?.tile).toBe("view:overview");
  expect(
    citePlace(
      doc,
      { kind: "message", flow: "send-pipeline", message: "batch-post" },
      tiles,
      "view:overview",
    ),
  ).toMatchObject({ tile: "view:send-pipeline-view", lights: [{ label: "POST /email/batch · 500 msgs" }] });
  expect(citePlace(doc, { kind: "view", view: "new-batch-path" }, tiles, "view:overview")).toEqual({
    tile: "view:new-batch-path",
    lights: [],
  });
  expect(citePlace(doc, { kind: "flow", flow: "send-pipeline" }, tiles, "view:overview")).toEqual({
    tile: "view:send-pipeline-view",
    lights: [],
  });
  expect(citePlace(doc, { kind: "node", node: "nowhere" }, tiles, "view:overview")).toBeNull();
  expect(citePlace(doc, { kind: "file", path: "a.ts" }, tiles, "view:overview")).toBeNull();

  const billing = tilesOf(billingOrgGraph);
  const column = citePlace(
    billingOrgGraph,
    { kind: "column", table: "subscription", column: "org_id" },
    billing,
    "view:data-model",
  );
  const model = billing.find((tile) => tile.id === "view:data-model")!;
  expect(column?.lights[0]).toMatchObject({
    box: model.atlas.columns.subscription!.org_id,
    around: model.atlas.tables.subscription,
  });
  expect(
    citePlace(billingOrgGraph, { kind: "table", table: "invoice" }, billing, "view:data-model"),
  ).toMatchObject({ tile: "view:data-model", lights: [{ key: "table:invoice", label: "Invoice" }] });
});

type State = MapState<string>;
const answer = (state: State, written: string, engaged: boolean) =>
  mapStep(state, { type: "answer", asking: state.asking, answer: { written }, engaged });
const failure = (state: State, retryable: boolean) =>
  mapStep(state, {
    type: "answer",
    asking: state.asking,
    answer: { failure: { message: "Not now.", retryable } },
    engaged: false,
  });

it("shows the map from the files at once, and the written one when it comes to a reader who has not begun", () => {
  const off = mapOpen<string>("a", false);
  expect(off).toMatchObject({ phase: "off", shown: "files" });
  expect(mapLine(off)).toEqual({ kind: "none" });

  const asking = mapOpen<string>("a", true);
  expect(asking).toMatchObject({ phase: "asking", shown: "files", again: false });
  expect(mapLine(asking)).toEqual({ kind: "writing" });

  const arrived = answer(asking, "map", false);
  expect(arrived).toMatchObject({ phase: "written", shown: "written", written: "map" });
  expect(mapLine(arrived)).toEqual({ kind: "written" });
});

it("offers a written map that comes to a reader already touring or in the list, and does not swap", () => {
  const arrived = answer(mapOpen<string>("a", true), "map", true);
  expect(arrived).toMatchObject({ phase: "written", shown: "files", written: "map" });
  expect(mapLine(arrived)).toEqual({ kind: "offered" });
  const taken = mapStep(arrived, { type: "pick", source: "written" });
  expect(taken.shown).toBe("written");
  expect(mapStep(taken, { type: "pick", source: "files" }).shown).toBe("files");
});

it("says why there is no written map, and offers another try only when one can help", () => {
  const asking = mapOpen<string>("a", true);
  const stuck = failure(asking, false);
  expect(mapLine(stuck)).toEqual({ kind: "failed", message: "Not now.", retry: false });
  expect(mapStep(stuck, { type: "retry" })).toBe(stuck);

  const failed = failure(asking, true);
  expect(mapLine(failed)).toEqual({ kind: "failed", message: "Not now.", retry: true });
  const again = mapStep(failed, { type: "retry" });
  expect(again).toMatchObject({ phase: "asking", again: true, asking: failed.asking + 1, shown: "files" });
  // The first try's answer, arriving now, is for an asking that is over.
  expect(mapStep(again, { type: "answer", asking: failed.asking, answer: { written: "old" }, engaged: false })).toBe(again);
  expect(answer(again, "new", false)).toMatchObject({ phase: "written", written: "new", shown: "written" });
  // There is no written map to pick while there is none.
  expect(mapStep(failed, { type: "pick", source: "written" })).toBe(failed);
});

it("starts over for another review, and drops an answer meant for the one before", () => {
  const first = mapOpen<string>("a", true);
  expect(mapStep(first, { type: "open", scope: "a", can: true })).toBe(first);
  const shown = answer(first, "map of a", false);
  const second = mapStep(shown, { type: "open", scope: "b", can: true });
  expect(second).toMatchObject({ scope: "b", phase: "asking", shown: "files", written: null });
  expect(second.asking).toBeGreaterThan(first.asking);
  expect(
    mapStep(second, { type: "answer", asking: first.asking, answer: { written: "map of a" }, engaged: false }),
  ).toBe(second);
  // An answer that comes twice changes nothing the second time.
  const once = answer(second, "map of b", false);
  expect(mapStep(once, { type: "answer", asking: second.asking, answer: { failure: { message: "x", retryable: true } }, engaged: false })).toBe(once);
});

it("names what is lit the way the document does", () => {
  const lights: Light[] = played(billingOrgGraph)[1]!.lights;
  expect(lights.map((light) => light.label)).toEqual(["User", "Organization", "Subscription"]);
});
