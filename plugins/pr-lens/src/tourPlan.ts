/**
 * The arithmetic and the decisions behind the map and its tour: what a stop lights, where the
 * camera sits to show it, and which of the two maps a reader is looking at. Nothing here draws or
 * loads the renderer, so all of it is tested, and model checked, on its own.
 */
import type { Box, RenderAtlas } from "@coldtea/pr-lens-renderer";
import type { CiteRef, GraphDoc, StepFocus, StepStage } from "@coldtea/pr-lens-schema";

export type { Box };

/** One diagram of a document as drawn: its size, and where everything on it landed. */
export interface Tile {
  readonly id: string;
  readonly lens: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly atlas: RenderAtlas;
}

/** One thing a stop lights. */
export interface Light {
  readonly key: string;
  /** What a person calls it. */
  readonly label: string;
  /** The lit thing itself. For an arrow, its line and the label on it, never the cards it passes. */
  readonly box: Box;
  /** An arrow's line as drawn. Lit along the line, since its box covers cards it never touches. */
  readonly path?: string;
  readonly pill?: Box;
  /** The lit thing with what makes sense of it: an arrow's two ends, a flow step's two columns. */
  readonly around: Box;
  /**
   * What says whose it is: the cards heading the two columns a flow step runs between, the title
   * of a column's table. Never dimmed, and held at the top of the stage when the camera cannot
   * keep them and the lit thing in one frame.
   */
  readonly heads?: ReadonlyArray<Head>;
}

export interface Head {
  readonly label: string;
  readonly box: Box;
}

/** The room a lane keeps under its last card. */
const LANE_FOOT = 16;

export function union(boxes: ReadonlyArray<Box | undefined>): Box | null {
  const drawn = boxes.filter((box): box is Box => box !== undefined);
  if (drawn.length === 0) return null;
  const left = Math.min(...drawn.map((box) => box.x));
  const top = Math.min(...drawn.map((box) => box.y));
  return {
    x: left,
    y: top,
    width: Math.max(...drawn.map((box) => box.x + box.width)) - left,
    height: Math.max(...drawn.map((box) => box.y + box.height)) - top,
  };
}

/**
 * What a stop lights on the diagram it plays over, in the order the stop names it. A thing the
 * diagram does not draw is left out, so one stale name does not cost the stop the rest.
 */
export function focusLights(
  doc: GraphDoc,
  focus: StepFocus,
  stage: StepStage | undefined,
  atlas: RenderAtlas,
): Light[] {
  if (focus.kind === "all") return [];
  const lights: Light[] = [];
  const plain = (key: string, label: string, box: Box | undefined) => {
    if (box) lights.push({ key, label, box, around: box });
  };
  const stores = doc.dataModel?.stores ?? [];
  for (const id of focus.lanes) {
    const lane = atlas.lanes[id];
    // Every lane is drawn as tall as the tallest. What is lit ends under the lane's last card.
    const held = union([
      ...doc.nodes.filter((node) => node.lane === id).map((node) => atlas.nodes[node.id]),
      ...(doc.dataModel?.tables ?? [])
        .filter((table) => table.store === id)
        .map((table) => atlas.tables[table.id]),
    ]);
    plain(
      `lane:${id}`,
      doc.lanes.find((entry) => entry.id === id)?.label ??
        stores.find((store) => store.id === id)?.label ??
        id,
      lane && held
        ? { ...lane, height: Math.min(lane.height, held.y + held.height + LANE_FOOT - lane.y) }
        : lane,
    );
  }
  for (const id of focus.nodes)
    plain(`node:${id}`, doc.nodes.find((node) => node.id === id)?.label ?? id, atlas.nodes[id]);
  const nodeLabel = (id: string) => doc.nodes.find((node) => node.id === id)?.label ?? id;
  for (const id of focus.edges) {
    const route = atlas.routes[id];
    const box = union([atlas.edges[id], route?.label]);
    if (!box) continue;
    const edge = doc.edges.find((entry) => entry.id === id);
    const relation = doc.dataModel?.relations.find((entry) => entry.id === id);
    const ends = edge
      ? [atlas.nodes[edge.from], atlas.nodes[edge.to]]
      : relation
        ? [atlas.tables[relation.from.table], atlas.tables[relation.to.table]]
        : [];
    lights.push({
      key: `edge:${id}`,
      label:
        edge?.label ??
        relation?.label ??
        (edge ? `${nodeLabel(edge.from)} to ${nodeLabel(edge.to)}` : id),
      box,
      ...(route && { path: route.path }),
      ...(route?.label && { pill: route.label }),
      around: union([box, ...ends]) ?? box,
    });
  }
  // A flow step's name is its own only inside its flow, so the stage says which flow is meant.
  const flows = stage?.kind === "flow" ? doc.flows.filter((flow) => flow.id === stage.flow) : doc.flows;
  for (const id of focus.messages)
    for (const flow of flows) {
      const box = atlas.messages[flow.id]?.[id];
      const message = flow.messages.find((entry) => entry.id === id);
      if (!box || !message) continue;
      // A card drawn once per stacked flow has one box over all of them, which heads nothing.
      const heads = [...new Set([message.from, message.to])].flatMap((node) => {
        const card = atlas.nodes[node];
        return card && card.y + card.height <= box.y ? [{ label: nodeLabel(node), box: card }] : [];
      });
      lights.push({
        key: `message:${flow.id}:${id}`,
        label: message.label,
        box,
        around: union([box, atlas.nodes[message.from], atlas.nodes[message.to]]) ?? box,
        ...(heads.length > 0 && { heads }),
      });
      break;
    }
  for (const id of focus.tables)
    plain(
      `table:${id}`,
      doc.dataModel?.tables.find((table) => table.id === id)?.label ?? id,
      atlas.tables[id],
    );
  return lights;
}

/** Where a cited word leads: a diagram, and on it the thing to light. No lights means all of it. */
export interface Place {
  readonly tile: string;
  readonly lights: ReadonlyArray<Light>;
}

/**
 * The place a cited word names. The diagram in view is asked first, so a word about something on
 * screen moves the camera and does not change the picture. A file is not a place on the map.
 */
export function citePlace(
  doc: GraphDoc,
  ref: CiteRef,
  tiles: ReadonlyArray<Tile>,
  inView: string,
): Place | null {
  const ordered = [...tiles].sort(
    (left, right) => Number(right.id === inView) - Number(left.id === inView),
  );
  const first = (find: (tile: Tile) => Light | undefined): Place | null => {
    for (const tile of ordered) {
      const light = find(tile);
      if (light) return { tile: tile.id, lights: [light] };
    }
    return null;
  };
  const whole = (tile: Tile | undefined): Place | null => (tile ? { tile: tile.id, lights: [] } : null);
  switch (ref.kind) {
    case "node":
      return first(
        (tile) => focusLights(doc, { ...NOTHING, nodes: [ref.node] }, undefined, tile.atlas)[0],
      );
    case "message":
      return first(
        (tile) =>
          focusLights(
            doc,
            { ...NOTHING, messages: [ref.message] },
            { kind: "flow", flow: ref.flow },
            tile.atlas,
          )[0],
      );
    case "table":
      return first(
        (tile) => focusLights(doc, { ...NOTHING, tables: [ref.table] }, undefined, tile.atlas)[0],
      );
    case "column":
      return first((tile) => {
        const table = tile.atlas.tables[ref.table];
        if (!table) return undefined;
        // A folded card leaves a column out of the picture, and then the table stands for it.
        const rows = tile.atlas.columns[ref.table] ?? {};
        const row = rows[ref.column];
        if (!row) return { key: `column:${ref.table}:${ref.column}`, label: ref.column, box: table, around: table };
        // The card's title is everything above its first row.
        const first = Math.min(...Object.values(rows).map((entry) => entry.y));
        const title = { ...table, height: first - table.y };
        return {
          key: `column:${ref.table}:${ref.column}`,
          label: ref.column,
          box: row,
          around: table,
          ...(title.height > 0 && {
            heads: [
              {
                label: doc.dataModel?.tables.find((entry) => entry.id === ref.table)?.label ?? ref.table,
                box: title,
              },
            ],
          }),
        };
      });
    case "view":
      return whole(tiles.find((tile) => tile.id === `view:${ref.view}`));
    case "flow":
      return whole(
        tiles.find((tile) => tile.id === `flow:${ref.flow}`) ??
          tiles.find((tile) => tile.atlas.messages[ref.flow] !== undefined),
      );
    default:
      return null;
  }
}

const NOTHING = {
  kind: "selection",
  lanes: [],
  nodes: [],
  edges: [],
  messages: [],
  tables: [],
} as const satisfies StepFocus;

/**
 * The diagram each stop plays over. A stop that names none stays on the diagram the stop before it
 * showed, and the first such stop opens on the leading diagram.
 */
export function stopTiles(
  stages: ReadonlyArray<StepStage | undefined>,
  staged: (stage: StepStage) => string | undefined,
  leading: string,
): string[] {
  const tiles: string[] = [];
  for (const stage of stages)
    tiles.push((stage && staged(stage)) ?? (stage ? leading : (tiles.at(-1) ?? leading)));
  return tiles;
}

/** The stage the camera has to work with, in screen pixels. */
export interface Room {
  readonly width: number;
  /** As tall as the stage likes to be, so the list under it stays near. */
  readonly tall: number;
  /** As tall as it may grow to keep a stop readable. The page scrolls; the stage does not. */
  readonly tallest: number;
}

/** Room left beside what a stop frames, in the picture's own units. */
const BESIDE = 10;
/** Room above and below it. A card's badges sit above the card, outside its box. */
const ABOVE = 18;
/** A stop is never a sliver: a short focus keeps some of the map around it in view, dimmed. */
const LEAST_HEIGHT = 144;
/** Past this the cards are larger than they need to be to read. */
const MAX_SCALE = 1.15;
/** Under this a card's title is smaller than the smallest text the page itself uses. */
const READABLE = 0.8;
/** The renderer draws every lane this wide, and nothing a stop names is meant to be wider. */
const LANE = 404;

const across = (box: Box, room: Room) => room.width / (box.width + BESIDE * 2);

/**
 * The smallest a stop is shown. One lane always fits the width, however narrow the pane, so on a
 * folded phone the floor is a lane across; elsewhere it is the size a title still reads at. A very
 * tall focus may go smaller, since it is never cut at the bottom.
 */
function floor(box: Box, room: Room): number {
  return Math.min(
    READABLE,
    room.width / (LANE + BESIDE * 2),
    room.tallest / (box.height + ABOVE * 2),
  );
}

export interface Aim {
  /** What the camera frames. */
  readonly frame: Box;
  /** How many of the stop's lit things, from the first, the frame shows. */
  readonly shown: number;
  /** What heads the lit things in the frame and is not in it, to hold at the top of the stage. */
  readonly pinned: ReadonlyArray<Head>;
}

/**
 * What the camera frames for a stop: everything lit and what surrounds it when that reads and is
 * no taller than the stage likes, else the lit things alone, else as many of them from the first
 * as still read together. The rest stay lit off screen and are reached by name. Whatever heads the
 * lit things and falls outside the frame is pinned, so a flow step is never shown without the two
 * columns it runs between.
 */
export function aim(lights: ReadonlyArray<Light>, room: Room): Aim | null {
  const fits = (box: Box) => across(box, room) >= floor(box, room);
  const around = union(lights.map((light) => light.around));
  const tight = union(lights.map((light) => light.box));
  if (!around || !tight) return null;
  const least = Math.min(READABLE, room.width / (LANE + BESIDE * 2));
  if (fits(around) && (around.height + ABOVE * 2) * least <= room.tall)
    return { frame: around, shown: lights.length, pinned: [] };
  let frame = tight;
  let shown = lights.length;
  if (!fits(tight)) {
    frame = lights[0]!.box;
    for (shown = 1; shown < lights.length; shown++) {
      const next = union([frame, lights[shown]!.box])!;
      if (!fits(next)) break;
      frame = next;
    }
  }
  const pinned: Head[] = [];
  for (const head of lights.slice(0, shown).flatMap((light) => light.heads ?? [])) {
    const inFrame =
      head.box.x >= frame.x &&
      head.box.y >= frame.y &&
      head.box.x + head.box.width <= frame.x + frame.width &&
      head.box.y + head.box.height <= frame.y + frame.height;
    const twice = pinned.some((entry) => entry.box.x === head.box.x && entry.box.y === head.box.y);
    if (!inFrame && !twice) pinned.push(head);
  }
  return { frame, shown, pinned };
}

export interface Camera {
  readonly scale: number;
  /** Where the picture's corner sits on the stage. */
  readonly x: number;
  readonly y: number;
  /** How tall the stage is for this frame, the band of pinned heads included. */
  readonly height: number;
  /** How much of the top of the stage the pinned heads take. */
  readonly band: number;
}

/** Room above and below a pinned head, in the picture's own units. A card's badges sit above it. */
const PIN_PAD = 12;
/** How near the edge of the stage a pinned head may sit, in pixels. */
const PIN_INSET = 2;

/** The camera for a whole diagram: all of it, across the stage, and no taller than the stage likes. */
export function wholeCamera(picture: { readonly width: number; readonly height: number }, room: Room): Camera {
  if (room.width <= 0 || picture.width <= 0 || picture.height <= 0)
    return { scale: 0, x: 0, y: 0, height: 0, band: 0 };
  const scale = Math.min(room.width / picture.width, room.tall / picture.height, MAX_SCALE);
  return {
    scale,
    x: (room.width - picture.width * scale) / 2,
    y: 0,
    height: Math.round(picture.height * scale),
    band: 0,
  };
}

/**
 * The camera for part of a diagram. The frame is shown whole when it reads at that size. A frame
 * too wide to read is shown from its start at the smallest readable size, not shrunk to a smudge.
 * The camera never looks past the edge of the picture.
 */
export function camera(
  frame: Box,
  room: Room,
  picture: { readonly width: number; readonly height: number },
  readable = true,
  pinned: ReadonlyArray<Head> = [],
): Camera {
  if (room.width <= 0) return { scale: 0, x: 0, y: 0, height: 0, band: 0 };
  const wide = frame.width + BESIDE * 2;
  const high = frame.height + ABOVE * 2;
  // Pinned heads sit in a band over the top of the stage, and the frame comes up under them.
  const strip =
    pinned.length > 0 ? Math.max(...pinned.map((head) => head.box.height)) + PIN_PAD * 2 : 0;
  // The frame is no larger than lets each head sit over its own column, down to the floor and no
  // further. Below that the heads move in a little instead.
  const span = union([frame, ...pinned.map((head) => head.box)]) ?? frame;
  const whole = Math.min(
    room.width / wide,
    room.width / (span.width + BESIDE * 2),
    room.tall / (high + strip),
    MAX_SCALE,
  );
  // Asked for all of a stop together, the camera shows it however small that is.
  const scale = readable ? Math.max(whole, floor(frame, room)) : whole;
  const band = Math.round(strip * scale);
  const centred = (span.width + BESIDE * 2) * scale <= room.width ? span : frame;
  const main = Math.round(Math.max(high * scale, Math.min(LEAST_HEIGHT - band, picture.height * scale)));
  const within = (value: number, drawn: number, stage: number) =>
    drawn <= stage ? (stage - drawn) / 2 : Math.min(0, Math.max(stage - drawn, value));
  return {
    scale,
    x: within(
      wide * scale <= room.width
        ? room.width / 2 - (centred.x + centred.width / 2) * scale
        : (BESIDE - frame.x) * scale,
      picture.width * scale,
      room.width,
    ),
    y: band + within(main / 2 - (frame.y + frame.height / 2) * scale, picture.height * scale, main),
    height: band + main,
    band,
  };
}

/** A pinned head as placed in the band: its own card, cut out of the picture. */
export interface Pin {
  readonly head: Head;
  readonly left: number;
  readonly top: number;
}

/**
 * Where each pinned head sits in the band. Over its own column when the stage is wide enough, and
 * otherwise moved in just far enough to be whole, since a name cut in half names nothing.
 */
export function pins(pinned: ReadonlyArray<Head>, view: Camera, room: Room): Pin[] {
  return pinned.map((head) => ({
    head,
    left: Math.max(
      PIN_INSET,
      Math.min(view.x + head.box.x * view.scale, room.width - PIN_INSET - head.box.width * view.scale),
    ),
    top: PIN_PAD * view.scale,
  }));
}

export type MapSource = "files" | "written";

/** Why a written map did not come, as the reader is told. */
export interface MapFailure {
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Which map the reader is looking at, and what asking for the written one has come to. `Written`
 * is whatever the asking hands back: this file only needs to know that there is one.
 */
export interface MapState<Written> {
  /** The review and revision this belongs to. */
  readonly scope: string;
  /** Counts every asking, across reviews, so an answer to any but the latest is dropped. */
  readonly asking: number;
  readonly phase: "off" | "asking" | "written" | "failed";
  /** This asking follows a failed one, so a saved answer is not good enough. */
  readonly again: boolean;
  readonly written: Written | null;
  readonly failure: MapFailure | null;
  readonly shown: MapSource;
}

export type MapEvent<Written> =
  /** A review is on screen with its files read. `can` is whether this host can write a map. */
  | { readonly type: "open"; readonly scope: string; readonly can: boolean }
  | {
      readonly type: "answer";
      readonly asking: number;
      readonly answer:
        | { readonly written: Written }
        | { readonly failure: MapFailure };
      /** The reader has scrolled, or started the tour, by the time the answer came. */
      readonly engaged: boolean;
    }
  | { readonly type: "retry" }
  | { readonly type: "pick"; readonly source: MapSource };

export function mapOpen<Written>(scope: string, can: boolean, asked = 0): MapState<Written> {
  return {
    scope,
    asking: can ? asked + 1 : asked,
    phase: can ? "asking" : "off",
    again: false,
    written: null,
    failure: null,
    shown: "files",
  };
}

/**
 * The one place that decides which map is shown. The map from the files is there from the start.
 * A written map takes its place only while the reader has not begun: once they have scrolled or
 * started the tour, it waits behind the switch and the picture under them stays as it is.
 */
export function mapStep<Written>(state: MapState<Written>, event: MapEvent<Written>): MapState<Written> {
  switch (event.type) {
    case "open":
      // The same review again, as on every render, changes nothing and asks for nothing.
      return event.scope === state.scope && (state.phase !== "off") === event.can
        ? state
        : mapOpen(event.scope, event.can, state.asking);
    case "answer":
      // Late: for an earlier review, an earlier try, or a try already answered.
      if (event.asking !== state.asking || state.phase !== "asking") return state;
      if ("failure" in event.answer)
        return { ...state, phase: "failed", failure: event.answer.failure };
      return {
        ...state,
        phase: "written",
        written: event.answer.written,
        shown: event.engaged ? state.shown : "written",
      };
    case "retry":
      return state.failure?.retryable
        ? { ...state, phase: "asking", again: true, asking: state.asking + 1, failure: null }
        : state;
    case "pick":
      return event.source === "written" && state.written === null
        ? state
        : { ...state, shown: event.source };
    default:
      return state;
  }
}

/** What the line under the map says about where the map came from. */
export type MapLine =
  | { readonly kind: "none" }
  | { readonly kind: "writing" }
  | { readonly kind: "written" }
  /** The map from the files is up and a written one is a press away. */
  | { readonly kind: "offered" }
  | { readonly kind: "failed"; readonly message: string; readonly retry: boolean };

export function mapLine(state: MapState<unknown>): MapLine {
  if (state.phase === "asking") return { kind: "writing" };
  if (state.phase === "failed" && state.failure)
    return { kind: "failed", message: state.failure.message, retry: state.failure.retryable };
  if (state.phase === "written") return { kind: state.shown === "written" ? "written" : "offered" };
  return { kind: "none" };
}
