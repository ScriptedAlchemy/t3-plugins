import { describe, expect, it } from "@rstest/core";
import { survey } from "./board.ts";
import { board16, board200, board48, fixed, generated, numbers, untouched } from "./examples.ts";
import {
  breakText,
  focusOn,
  layoutGraph,
  shapeKey,
  tallBelow,
  type,
  type Graph,
  type Options,
  type Rect,
} from "./graph.ts";
import type { Action, Board } from "./model.ts";
import { decide } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, get, lead, noon } from "./testing.ts";

const widths = [320, 390, 720, 900, 1200, 1440];
const plans = { "16 tasks": board16, "48 tasks": board48, "200 tasks": board200 };
const draw = (board: Board, width: number, more: Partial<Options> = {}, now = noon) =>
  layoutGraph(survey(board, now), { width, measure: fixed, ...more });
const maps = Object.entries(plans).flatMap(([name, board]) =>
  widths.map((width) => ({ name: `${name} at ${width}`, board, graph: draw(board, width) })),
);

type Point = readonly [x: number, y: number];
interface Piece {
  readonly from: string;
  readonly a: Point;
  readonly b: Point;
}
/** The corners of a drawn path. A rounded one is where its two straight parts would meet. */
function corners(path: string): Point[] {
  const steps = [...path.matchAll(/([MLQ])([^MLQZ]*)/g)].map(([, kind, at]) => {
    const [x, y] = at!.trim().split(" ").map(Number);
    return { kind, at: [x!, y!] as const };
  });
  const bends = steps.filter(({ kind }) => kind === "Q").map(({ at }) => at);
  return [steps[0]!.at, ...bends, steps.at(-1)!.at];
}
/** A line's straight pieces, up to the point of its arrowhead. */
function pieces({ path, tip, from }: Graph["lines"][number]): Piece[] {
  const points = [...corners(path).slice(0, -1), pointOf(tip)];
  return points.slice(1).map((b, at) => ({ from, a: points[at]!, b }));
}
/** The middle one of the three corners of an arrowhead. */
function pointOf(tip: string): Point {
  const [, x, y] = /^M[^L]*L(\S+) ([^L]+)L/.exec(tip)!;
  return [Number(x), Number(y)];
}
function strokes(path: string) {
  let previous: Point = [NaN, NaN];
  const pieces: { start: Point; end: Point; bend?: Point }[] = [];
  for (const [, kind, raw] of path.matchAll(/([MLQ])([^MLQ]*)/g)) {
    const [x, y, u, v] = raw!.trim().split(" ").map(Number);
    const first = [x!, y!] as const;
    const end = kind === "Q" ? [u!, v!] as const : first;
    if (kind !== "M") pieces.push({ start: previous, end, ...(kind === "Q" && { bend: first }) });
    previous = end;
  }
  return pieces;
}

const box = ({ a, b }: Piece) => ({
  left: Math.min(a[0], b[0]),
  right: Math.max(a[0], b[0]),
  top: Math.min(a[1], b[1]),
  bottom: Math.max(a[1], b[1]),
});
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const within = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** Every need of the plan that does not start at the edge of one card and end at the edge of the other. */
function astray(board: Board, { lines, cards, form }: Graph) {
  const card = new Map(cards.map((one) => [one.id, one]));
  const wanted = board.tasks.flatMap(({ id, needs }) =>
    [...new Set(needs)].map((need) => `${need} ${id}`),
  );
  const missing = wanted.filter((id) => lines.filter((line) => line.id === id).length !== 1);
  const loose = lines.filter((line) => {
    const [a, b] = [card.get(line.from)!, card.get(line.to)!];
    const [x, y] = corners(line.path)[0]!;
    const [u, v] = pointOf(line.tip);
    const [tailX, tailY] = strokes(line.path).at(-1)!.end;
    if (form === "wide" ? tailX !== u - 3 || tailY !== v : tailY !== v - 3 || tailX !== u) return true;
    return form === "wide"
      ? x !== a.x + a.width ||
          y <= a.y ||
          y >= a.y + a.height ||
          u !== b.x ||
          v <= b.y ||
          v >= b.y + b.height
      : y !== a.y + a.height ||
          x <= a.x ||
          x >= a.x + a.width ||
          v !== b.y ||
          u <= b.x ||
          u >= b.x + b.width;
  });
  return [
    ...missing,
    ...loose.map(({ id }) => `${id} is loose`),
    ...(lines.length === wanted.length ? [] : ["extra"]),
  ];
}
/** Every line that runs through a card or is not made of level and upright pieces. */
function throughCards({ lines, cards }: Graph) {
  return lines.flatMap((line) =>
    pieces(line).flatMap((piece) => {
      const { left, right, top, bottom } = box(piece);
      if (left !== right && top !== bottom) return [`${line.id} is slanted`];
      return cards
        .filter((c) => left < c.x + c.width && right > c.x && top < c.y + c.height && bottom > c.y)
        .map((c) => `${line.id} through ${c.id}`);
    }),
  );
}
/** Every pair of tasks whose lines run side by side so close that they look like one. */
function shared({ lines }: Graph) {
  const all = new Map(lines.flatMap(pieces).map((one) => [`${one.from} ${one.a} ${one.b}`, one]));
  const boxes = [...all.values()].map((piece) => ({ from: piece.from, ...box(piece) }));
  const close = 2.5;
  const found = new Set<string>();
  for (const level of [true, false]) {
    const along = boxes
      .filter((one) => (level ? one.top === one.bottom : one.left === one.right))
      .map(({ from, left, right, top, bottom }) =>
        level
          ? { from, at: top, low: left, high: right }
          : { from, at: left, low: top, high: bottom },
      )
      .sort((a, b) => a.at - b.at);
    along.forEach((a, i) => {
      for (let j = i + 1; j < along.length && along[j]!.at - a.at < close; j += 1) {
        const b = along[j]!;
        if (a.from !== b.from && Math.min(a.high, b.high) - Math.max(a.low, b.low) > 0.1)
          found.add(`${a.from} and ${b.from} at ${a.at}`);
      }
    });
  }
  return [...found];
}
function misplaced({ cards, bands, width, height }: Graph, board: Board) {
  const stage = new Map(board.tasks.map(({ id, waveId }) => [id, waveId]));
  const clashes = cards.flatMap((a, i) =>
    cards.slice(i + 1).flatMap((b) => (overlap(a, b) ? [`${a.id} on ${b.id}`] : [])),
  );
  const outside = cards.filter(
    (card) =>
      !within(
        card,
        bands.find(({ id }) => id === stage.get(card.id))!,
      ),
  );
  const page = { x: 0, y: 0, width, height };
  const off = bands.filter((band) => !within(band, page));
  const crossed = bands.flatMap((a, i) => bands.slice(i + 1).filter((b) => overlap(a, b)));
  return [...clashes, ...[...outside, ...off, ...crossed].map(({ id }) => `${id} is outside`)];
}
const faults = (board: Board, graph: Graph) => [
  ...[...astray(board, graph), ...throughCards(graph), ...shared(graph)],
  ...misplaced(graph, board),
];

/** The cards of each column in their order: down a column, or row by row on a phone. */
function orderOf({ cards, form }: Graph) {
  const columns: string[][] = [];
  const sorted = [...cards].sort((a, b) =>
    form === "wide" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
  );
  for (const { id, column } of sorted) (columns[column] ??= []).push(id);
  return columns;
}

describe("the lines", () => {
  it("has one for every need, from the edge of one card to the edge of the other", () => {
    for (const { name, board, graph } of maps)
      expect([name, astray(board, graph)]).toEqual([name, []]);
  });
  it("leads none through a card", () => {
    for (const { name, graph } of maps) {
      expect([name, throughCards(graph)]).toEqual([name, []]);
      const inside = ([x, y]: Point) => graph.cards.some((c) =>
        x > c.x && x < c.x + c.width && y > c.y && y < c.y + c.height);
      for (const line of graph.lines) for (const { start, end, bend } of strokes(line.path)) {
        for (const [x, y] of bend ? [start, bend, end] : [start, end])
          if (!(x >= 0 && x <= graph.width && y >= 0 && y <= graph.height))
            throw new Error(`${name}: ${line.id} leaves the map at ${x}, ${y}`);
        if (bend) for (const t of [0.25, 0.5, 0.75]) {
          const at = (i: 0 | 1) => (1 - t) ** 2 * start[i] + 2 * (1 - t) * t * bend[i] + t ** 2 * end[i];
          if (inside([at(0), at(1)])) throw new Error(`${name}: ${line.id} curves through a card`);
        }
      }
    }
  });
  it("lets no two tasks share a stretch", () => {
    for (const { name, graph } of maps) expect([name, shared(graph)]).toEqual([name, []]);
  });
  it("says what each one means", () => {
    const kinds = new Map(draw(board16, 1440).lines.map(({ id, kind }) => [id, kind]));
    expect([
      ...[kinds.get("schema gates"), kinds.get("runbook close"), kinds.get("window canary")],
      ...[kinds.get("replay staging"), kinds.get("expand close")],
    ]).toEqual(["done", "done", "asks", "chain", "chain"]);
    const waits = draw(board48, 1440).lines.filter(({ kind }) => kind === "waits");
    expect(waits.map(({ id }) => id)).toContain("integrate-5 verify-1");
    for (const board of [board16, untouched(board16), board48]) {
      const view = survey(board, noon);
      const paths = (id: string): string[][] => {
        if (get(board, id).progress.is === "done") return [];
        const next = board.tasks.filter((one) => one.needs.includes(id)).flatMap((one) => paths(one.id));
        return next.length ? next.map((path) => [id, ...path]) : [[id]];
      };
      const possible = board.tasks.flatMap(({ id }) => paths(id));
      const longest = Math.max(...possible.map(({ length }) => length));
      const chain = new Set(possible.filter(({ length }) => length === longest).flatMap((path) =>
        path.slice(1).map((to, i) => `${path[i]} ${to}`)));
      for (const line of draw(board, 1440).lines) {
        const from = get(board, line.from), to = get(board, line.to);
        const expected = from.progress.is === "done" || to.progress.is === "done" ? "done" :
          view.questions.includes(from) ? "asks" : chain.has(line.id) ? "chain" : "waits";
        expect([line.id, line.kind]).toEqual([line.id, expected]);
      }
    }
  });
});

describe("the cards", () => {
  it("overlap nowhere and stay inside their stage", () => {
    for (const { name, board, graph } of maps) {
      expect(graph.cards.map(({ id }) => id).sort()).toEqual(board.tasks.map(({ id }) => id).sort());
      expect([name, misplaced(graph, board)]).toEqual([name, []]);
    }
  });
  it("have room for every line of their text", () => {
    for (const { name, board, graph } of maps)
      for (const { id, folded, text, width, height, state } of graph.cards) {
        if (folded) continue;
        expect(text.filter(({ role }) => role === "title")).toHaveLength(1);
        expect(text.filter(({ role }) => role === "question")).toHaveLength(state === "asks" ? 1 : 0);
        let needed = state === "done" ? 8 : 12;
        for (const { role, lines, cut } of text) {
          const font = role === "title" ? "title" : "small";
          needed += lines.length * type[font].line;
          if (role === "question") needed += 10;
          const inner = width - 16 - (role === "question" ? 0 : state !== "todo" ? 18 : role !== "title" ? 15 : 0);
          for (const line of lines) expect(fixed(line, font)).toBeLessThanOrEqual(inner);
          const said = lines.join("").replace(/[\s…]/g, "");
          const { title } = get(board, id);
          const all =
            role === "title" ? title : role === "question" ? get(board, id).asked!.text : "";
          if (!cut && all) expect(said).toBe(all.replace(/\s/g, ""));
        }
        expect([name, id, height >= needed]).toEqual([name, id, true]);
      }
  });
  it("ask in up to five lines, and say when that is not all", () => {
    const question = "Which canary window should we use: Tuesday at 10:00 UTC or Thursday?";
    const ask = (text: string, width: number) => {
      const tasks = board16.tasks.map((task) =>
        task.id === "window" ? { ...task, asked: { ...task.asked!, text } } : task,
      );
      const { cards } = draw({ ...board16, tasks }, width);
      return cards.find(({ id }) => id === "window")!.text.find(({ role }) => role === "question")!;
    };
    const whole = ask(get(board16, "window").asked!.text, 390);
    expect([whole.lines.length > 3, whole.cut]).toEqual([true, false]);
    const long = ask(`${question} `.repeat(6), 1440);
    expect([long.lines.length, long.cut]).toEqual([5, true]);
  });
  it("break a text as the measurer says, and never lose a word without saying so", () => {
    const wide = (factor: number) => (text: string) => text.length * factor;
    const text = "Draft the on-call runbook";
    expect(breakText(text, "title", 60, 9, wide(6))).toEqual({
      ...{ lines: ["Draft the", "on-call", "runbook"], cut: false },
    });
    expect(breakText(text, "title", 60, 9, wide(10)).lines).toEqual([
      ...["Draft", "the", "on-", "call", "runboo", "k"],
    ]);
    expect(breakText(text, "title", 60, 2, wide(6))).toEqual({
      ...{ lines: ["Draft the", "on-call…"], cut: true },
    });
    expect(breakText("ab", "title", 5, 9, wide(10))).toEqual({ lines: [], cut: true });
    const wider = draw(board16, 1440, { measure: (one, font) => fixed(one, font) * 1.4 });
    const heights = (graph: Graph) => graph.cards.reduce((sum, { height }) => sum + height, 0);
    expect(heights(wider)).toBeGreaterThan(heights(draw(board16, 1440)));
    expect(faults(board16, wider)).toEqual([]);
  });
});

describe("the order", () => {
  const begun = () => {
    const ready = T.ended(as(lead, { ...untouched(board16), planning: true }, T.complete));
    return as(T.you, ready, T.go());
  };
  /** Every board on the way from the first go to the last result, with a question about each task. */
  function journey(): Board[] {
    let board = begun();
    const steps = board16.tasks.flatMap(({ id }): Action[] => [
      ...[T.dispatch(id), T.link(id), T.ask(id), T.answered(id), T.report(id), T.accept(id)],
    ]);
    const boards = [board];
    for (const step of steps) boards.push((board = as(lead, board, step)));
    return boards;
  }

  it("is the same in every state, and so are the widths", () => {
    const boards = journey();
    expect(new Set(boards.at(-1)!.tasks.map(({ progress }) => progress.is))).toEqual(
      new Set(["done"]),
    );
    for (const width of widths) {
      const firstGraph = draw(boards[0]!, width);
      const first = orderOf(firstGraph);
      const originalWidths = new Map(firstGraph.cards.map((card) => [card.id, card.width]));
      for (const board of boards) {
        const graph = draw(board, width);
        expect(orderOf(graph)).toEqual(first);
        expect(faults(board, graph)).toEqual([]);
        expect(graph.shapeKey).toBe(shapeKey(boards[0]!));
        // Only a folded stage changes how wide a card is.
        if (width >= tallBelow) for (const { id, width, folded } of graph.cards) {
          if (!folded) expect([id, width]).toEqual([id, originalWidths.get(id)]);
        }
      }
    }
    for (const board of [board48, board200])
      for (const width of widths)
        expect(orderOf(draw(board, width))).toEqual(orderOf(draw(untouched(board), width)));
  });
  it("preserves order and lateral positions throughout the enumerated dispatch and review states", () => {
    /** Any work in any order, a question about the canary window, and one result that comes back. */
    const choices = ({ id, attempt: n }: Board["tasks"][number]): (readonly Action[])[] => [
      ...[[T.dispatch(id), T.link(id, n + 1)], [T.report(id, n)], [T.accept(id, n)]],
      ...(id === "window" ? [[T.ask(id)], [T.answered(id)]] : []),
      ...(id === "queries" && n === 1 ? [[T.redo(id, n)]] : []),
    ];
    const after = (board: Board, actions: readonly Action[]) =>
      actions.reduce<Board | undefined>((at, action) => {
        const result = at && decide(at, action, noon, "key", lead);
        return result?.ok ? { ...result.board, history: [] } : undefined;
      }, board);
    const keyOf = ({ tasks }: Board) =>
      tasks.map(({ attempt, progress, asked }) => [
        ...[attempt, progress.is, asked && (asked.choice ?? "open")],
      ]);
    const sideways = ({ cards }: Graph) =>
      Object.fromEntries(cards.map(({ id, x, width }) => [id, `${x} ${width}`]));
    const first = begun();
    const [wide, tall] = [draw(first, 1440), draw(first, 390)];
    const [wideOrder, tallOrder] = [wide, tall].map((graph) => JSON.stringify(orderOf(graph)));
    const places = JSON.stringify(sideways(tall));
    const states = new Map([[JSON.stringify(keyOf(first)), first]]);
    // A Map visits the members added while it is being walked.
    for (const board of states.values()) {
      const [now, down] = [draw(board, 1440), draw(board, 390)];
      // Plain comparisons, because there are thousands.
      if (JSON.stringify(orderOf(now)) !== wideOrder || JSON.stringify(orderOf(down)) !== tallOrder)
        throw new Error(`The order changed in ${JSON.stringify(keyOf(board))}`);
      if (JSON.stringify(sideways(down)) !== places)
        throw new Error(`A card moved sideways in ${JSON.stringify(keyOf(board))}`);
      for (const task of board.tasks)
        for (const actions of choices(task)) {
          const next = after(board, actions);
          if (next)
            states.set(
              JSON.stringify(keyOf(next)),
              states.get(JSON.stringify(keyOf(next))) ?? next,
            );
        }
    }
    expect(states.size).toBeGreaterThan(1148);
    expect(
      [...states.values()].some(({ tasks }) => tasks.every((one) => one.progress.is === "done")),
    ).toBe(true);
  });
  it("is the same at every width of one form, and with any stage open or closed", () => {
    for (const some of [widths.slice(0, 2), widths.slice(2)])
      for (const board of [board16, board48]) {
        const first = orderOf(draw(board, some[0]!));
        for (const width of some)
          for (const open of [true, false]) {
            const stages = new Map(board.waves.map(({ id }) => [id, open]));
            const graph = draw(board, width, { stages });
            expect(graph.bands.every(({ folded }) => folded !== open)).toBe(true);
            expect(orderOf(graph)).toEqual(first);
            expect(faults(board, graph)).toEqual([]);
          }
      }
  });
  it("preserves sizes outside one folded stage at adjacent and extreme widths", () => {
    const open = new Map(board16.waves.map(({ id }) => [id, true]));
    const owners = new Map(board16.tasks.map(({ id, waveId }) => [id, waveId]));
    for (const width of [240, 639, 640, 641, 3840]) {
      const expanded = draw(board16, width, { stages: open });
      for (const { id } of board16.waves) {
        const graph = draw(board16, width, { stages: new Map([...open, [id, false]]) });
        const other = ({ cards }: Graph) => cards.filter((card) => owners.get(card.id) !== id)
          .map((card) => [card.id, card.width, card.height]).sort();
        expect(other(graph)).toEqual(other(expanded));
        expect(orderOf(graph)).toEqual(orderOf(expanded));
      }
    }
  });
  it("gives the same map for the same plan, whatever was drawn before and whatever the time is", () => {
    for (const { board, graph, name } of maps.filter(({ board }) => board !== board200)) {
      const width = Number(name.split(" ").at(-1));
      // Enough other plans to push this one out of what is remembered.
      for (let seed = 1; seed < 10; seed += 1) draw(generated(16, seed), width);
      expect(draw(board, width)).toEqual(graph);
      expect(draw(board, width, {}, after(500))).toEqual(graph);
      const variant = { ...board, tasks: board.tasks.map((task, i) =>
        i ? task : { ...task, title: "Changed title" }) };
      const renamed = draw(variant, width, { stages: new Map(board.waves.map(({ id }) => [id, true])) });
      expect(renamed.cards.find(({ id }) => id === variant.tasks[0]!.id)?.text[0]?.lines.join(" "))
        .toContain("Changed title");
      expect(draw(board, width)).toEqual(graph);
    }
  });
});

it("never scrolls sideways for a few pixels", () => {
  for (const board of [board16, board48, untouched(board16), untouched(board48)])
    for (let width = 860; width <= 1900; width += 20) {
      const graph = draw(board, width);
      const over = graph.width - width;
      expect([width, over, over === 0 || over > 40]).toEqual([width, over, true]);
      expect([width, faults(board, graph)]).toEqual([width, []]);
    }
});

describe("odd plans", () => {
  it("keep every promise", () => {
    const pick = numbers(5);
    for (let seed = 1; seed <= 40; seed += 1) {
      const board = generated(8 * (1 + pick(6)), seed * 7);
      // Some tasks get many more needs, so that many lines arrive at one card.
      const tasks = board.tasks.map((task, at) =>
        at > 8 && pick(6) === 0
          ? {
              ...task,
              needs: board.tasks
                .slice(0, Math.min(at, 32))
                .filter(() => pick(2))
                .map(({ id }) => id),
            }
          : task,
      );
      const odd = { ...board, tasks };
      const width = widths[seed % widths.length]!;
      const stages = new Map(
        board.waves.flatMap(({ id }) => (pick(3) ? [] : [[id, pick(2) === 1]])),
      );
      expect([seed, width, faults(odd, draw(odd, width, { stages }))]).toEqual([seed, width, []]);
    }
  });
  it("draws a plan without tasks, and one with needs that the rules forbid", () => {
    for (const width of [320, 1440]) {
      expect(draw({ ...board16, tasks: [] }, width)).toMatchObject({ cards: [], lines: [], width });
      expect(draw({ ...board16, tasks: [], waves: [] }, width).bands).toEqual([]);
      const needs = { schema: ["close", "schema", "gone"], gates: ["schema", "schema"] };
      const tasks = board16.tasks.map((task) => ({
        ...task,
        needs: needs[task.id as keyof typeof needs] ?? task.needs,
      }));
      const close = get(board16, "close");
      // This duplicate dependency is not itself in the damaged cycle; it must survive exactly once.
      const duplicate = { ...close, id: "duplicate", needs: ["close", "close"] };
      const graph = draw({ ...board16, tasks: [...tasks, duplicate] }, width);
      expect(graph.cards).toHaveLength(17);
      expect(graph.lines.filter(({ to }) => to === "duplicate").map(({ from }) => from)).toEqual(["close"]);
      expect(graph.lines.some(({ from, to }) => from === "gone" || from === to)).toBe(false);
      expect([...throughCards(graph), ...shared(graph)]).toEqual([]);
    }
  });
});

describe("the stages", () => {
  it("say how far they are, and fold once they are finished and there is no room", () => {
    const bands = (width: number) => draw(board16, width).bands;
    expect(bands(1440).map(({ done, total, folded }) => [done, total, folded])).toEqual([
      ...[
        [3, 3, false],
        [4, 4, false],
        [0, 5, false],
        [0, 4, false],
      ],
    ]);
    expect(bands(900).map(({ folded }) => folded)).toEqual([true, true, false, false]);
    expect(bands(1440)[2]!.bar).toEqual([
      ...[
        { state: "working", checking: true },
        { state: "working", checking: false },
      ],
      ...[
        { state: "working", checking: false },
        { state: "asks", checking: false },
      ],
      { state: "todo", checking: false },
    ]);
  });
  it("open the map at the first unfinished work", () => {
    for (const { graph } of maps) {
      const start = graph.form === "wide" ? "x" : "y";
      const open = graph.cards.filter(({ state }) => state !== "done").map((card) => card[start]);
      expect(graph.opensAt).toBe(Math.min(...open));
    }
    for (const width of [390, 1440]) {
      const allDone = { ...board16, tasks: board16.tasks.map((task) => ({ ...task,
        progress: { is: "done" as const, receipt: task.id, evidence: "Done." } })) };
      const graph = draw(allDone, width);
      const axis = graph.form === "wide" ? "x" : "y";
      expect(graph.opensAt).toBe(Math.min(...graph.cards.map((card) => card[axis])));
      expect(draw({ ...allDone, waves: [], tasks: [] }, width).opensAt).toBe(0);
    }
  });
});

describe("focus", () => {
  const view = survey(board16, noon);
  it("lights one step, keeps what is further up and down, and fades the rest", () => {
    const { cards, lines } = focusOn(view, "staging");
    const some = (strength: string) =>
      [...cards].filter(([, one]) => one === strength).map(([id]) => id);
    expect(some("lit")).toEqual(["rollback", "replay", "queries", "failover", "staging", "canary"]);
    expect(some("plain")).toEqual([
      ...["schema", "traffic", "gates", "migration", "metrics"],
      // It rests on nothing that staging needs, but it needs the person.
      ...["window", "observe", "expand", "close"],
    ]);
    expect(some("faded")).toEqual(["runbook"]);
    expect(lines.get("replay staging")).toBe("lit");
    expect(lines.get("schema migration")).toBe("plain");
    expect(lines.get("observe expand")).toBe("plain");
    expect(lines.get("window canary")).toBe("faded");
    // It leads past staging, from what comes before to what comes after.
    expect(lines.get("gates observe")).toBe("faded");
  });
  it("covers every card and line, and changes nothing without a task", () => {
    const { cards, lines } = draw(board16, 1440);
    for (const id of [undefined, "gone", ...board16.tasks.map((task) => task.id)]) {
      const focus = focusOn(view, id);
      expect(new Set(focus.cards.keys())).toEqual(new Set(cards.map((card) => card.id)));
      expect(new Set(focus.lines.keys())).toEqual(new Set(lines.map((line) => line.id)));
      const all = [...focus.cards.values(), ...focus.lines.values()];
      if (!id || id === "gone") expect(new Set(all)).toEqual(new Set(["plain"]));
      else {
        expect(focus.cards.get(id)).toBe("lit");
        for (const line of lines.filter(({ from, to }) => from === id || to === id))
          expect(focus.lines.get(line.id)).toBe("lit");
      }
    }
  });
  it("moves nothing: the map takes no selection, and pointing at a task leaves it as it was", () => {
    const before = draw(board16, 1440);
    const copy = structuredClone(before);
    for (const { id } of board16.tasks) {
      expect(focusOn(view, id).cards.get(id)).toBe("lit");
      expect(draw(board16, 1440)).toEqual(copy);
    }
    expect(before).toEqual(copy);
    expect(draw(board16, 1440)).toEqual(copy);
  });
});

it("draws 200 tasks before a person notices", () => {
  const view = survey(generated(200, 99), noon);
  const time = (width: number) => {
    const start = performance.now();
    layoutGraph(view, { width, measure: fixed });
    return performance.now() - start;
  };
  // Far above what it takes, so that a busy machine does not fail it.
  for (const width of [1440, 390]) {
    expect(time(width)).toBeLessThan(1000);
    expect(Math.min(time(width), time(width), time(width))).toBeLessThan(200);
  }
});
