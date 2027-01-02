import { count, progress, tasksIn, type State, type Survey } from "./board.ts";
import { isBlocked, isForbidden } from "./lists.ts";
import type { Board, Task } from "./model.ts";
import { elsewhere } from "./place.ts";

/*
 * The map's layout, computed and never measured from the page. "Main" is the direction in which work flows,
 * to the right on a desktop and down on a phone, and "cross" is the other one, so both forms share every
 * step. The order of the cards comes from the plan's shape alone. A state can change how high a card is.
 */

/** The two sizes of text on a card, in CSS pixels. The styles and the measurer have to use the same. */
export const type = {
  title: { size: 12, line: 16 },
  small: { size: 11, line: 14 },
} as const;
export type Font = keyof typeof type;
/** How wide a text is, in CSS pixels. Measure titles in the heaviest weight that a card can have. */
export type Measure = (text: string, font: Font) => number;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
/** What a card or a piece of a stage's bar looks like. "Being checked" is a look of "working". */
export interface Look {
  readonly state: State;
  readonly checking: boolean;
}
export interface Words {
  readonly role: "title" | "agent" | "status" | "note" | "question";
  /** As it is broken. The card has room for exactly this many lines. */
  readonly lines: readonly string[];
  /** There is more than fits, so the last line ends in "…". */
  readonly cut: boolean;
}
export interface Card extends Rect, Look {
  readonly id: string;
  /** Cards with the same number can be at work at the same time. */
  readonly column: number;
  /** Only its mark is drawn, because its stage is folded. */
  readonly folded: boolean;
  readonly text: readonly Words[];
}
export interface Band extends Rect {
  /** The stage's. */
  readonly id: string;
  readonly title: string;
  readonly done: number;
  readonly total: number;
  /** One for each task, finished first. */
  readonly bar: readonly Look[];
  readonly folded: boolean;
  /** Where its heading goes: above the cards, or on a phone up the left edge. */
  readonly head: Rect;
}
export type LineKind = "chain" | "waits" | "asks" | "done";
export interface Line {
  readonly id: string;
  /** The task that comes first, where the line starts. */
  readonly from: string;
  readonly to: string;
  readonly kind: LineKind;
  readonly path: string;
  /** The arrowhead, to be filled. */
  readonly tip: string;
}
export interface Graph {
  readonly form: "wide" | "tall";
  readonly width: number;
  readonly height: number;
  /** Changes only when cards or stages can change places. */
  readonly shapeKey: string;
  readonly bands: readonly Band[];
  readonly cards: readonly Card[];
  readonly lines: readonly Line[];
  /** On a phone, what frames tasks of several rows that can be at work at the same time. */
  readonly frames: readonly (Rect & { readonly live: boolean })[];
  /** Where the first unfinished work starts, in the direction of the flow. */
  readonly opensAt: number;
}
export interface Options {
  readonly width: number;
  readonly measure: Measure;
  /** Stages that the person opened (true) or closed (false) by hand. */
  readonly stages?: ReadonlyMap<string, boolean>;
}

/** Below this width the work flows downwards. */
export const tallBelow = 640;
const lanePitch = 5;
/** Lanes may close up this far before a gutter grows, so that a change of state rarely moves a column. */
const tightPitch = 4;
/** From a card's edge to the first lane, and from the last lane to the next card. */
const turn = 9;
const corner = 5;
/** Between two lines that enter one card, and the least that keeps them apart. */
const entryPitch = 7;
const apart = 3;
const mark = 20;
const headHeight = 46;
const railWidth = 30;
const edge = 8;
/** So far before its first card, a stage begins. */
const margin = 9;
const leastGutter = 24;
const even = (size: number) => Math.ceil(size / 2) * 2;
const round = (at: number) => Math.round(at * 10) / 10;
const last = <T>(items: readonly T[]) => items[items.length - 1]!;

/* ---------- the plan's shape ---------- */

interface Shape {
  /** What each task needs, without what no line can show: itself, a task that is gone, or a circle. */
  readonly needs: ReadonlyMap<string, readonly string[]>;
  readonly unlocks: ReadonlyMap<string, readonly string[]>;
  readonly columns: readonly { readonly stage: number; readonly ids: readonly string[] }[];
}

/**
 * A stage is a group of columns. Inside it, a task sits one column after the last one that it needs there.
 * A need from a later stage would pull the task into that stage, so that no line ever runs backwards.
 */
function shapeOf({ tasks, waves }: Board): Shape {
  const stages = new Map(waves.map(({ id }, index) => [id, index]));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const needs = new Map<string, string[]>();
  const place = new Map<string, { stage: number; depth: number }>();
  const visiting = new Set<string>();
  const visit = (task: Task) => {
    if (visiting.has(task.id)) return;
    visiting.add(task.id);
    for (const need of task.needs) if (byId.has(need)) visit(byId.get(need)!);
    const known = [...new Set(task.needs)].filter((need) => place.has(need));
    const before = known.map((need) => place.get(need)!);
    const stage = Math.max(stages.get(task.waveId) ?? 0, ...before.map((at) => at.stage));
    const inside = before.filter((at) => at.stage === stage);
    needs.set(task.id, known);
    place.set(task.id, { stage, depth: Math.max(0, ...inside.map(({ depth }) => depth + 1)) });
  };
  tasks.forEach(visit);
  const unlocks = new Map<string, string[]>(tasks.map(({ id }) => [id, []]));
  for (const { id } of tasks) for (const need of needs.get(id)!) unlocks.get(need)!.push(id);
  const columns = new Map<string, { stage: number; depth: number; ids: string[] }>();
  for (const { id } of tasks) {
    const { stage, depth } = place.get(id)!;
    const key = `${stage} ${depth}`;
    const column = columns.get(key) ?? { stage, depth, ids: [] };
    column.ids.push(id);
    columns.set(key, column);
  }
  const usedStages = new Set([...columns.values()].map(({ stage }) => stage));
  waves.forEach((_, stage) => {
    if (!usedStages.has(stage)) columns.set(`${stage} 0`, { stage, depth: 0, ids: [] });
  });
  const order = [...columns.values()].sort((a, b) => a.stage - b.stage || a.depth - b.depth);
  return { needs, unlocks, columns: order };
}

const orderKey = ({ tasks, waves }: Board) =>
  JSON.stringify([
    waves.map(({ id }) => id),
    tasks.map(({ id, waveId, needs }) => [id, waveId, ...needs]),
  ]);
/**
 * Two boards with the same key have every card in the same order. Titles, states and the width may still
 * change sizes, as T3's own map has it in `fleetShapeKey`.
 */
export const shapeKey = (board: Board, stages: Options["stages"] = new Map()) =>
  `${orderKey(board)} ${JSON.stringify(board.waves.map(({ id }) => stages.get(id) ?? null))}`;

/* ---------- cards and lines in their columns ---------- */

/** A card, or the place between cards where a line passes a column that it has no business in. */
interface Item {
  readonly id: string;
  /** The task whose line this is. All lines that leave one task are one net. */
  readonly net: string;
  readonly pass: boolean;
  readonly before: Item[];
  readonly after: Item[];
  order: number;
  want: number;
  size: number;
  at: number;
}
/** One net's stretch between two columns. */
interface Stretch {
  readonly net: string;
  readonly from: Item;
  readonly to: readonly Item[];
}
interface Mesh {
  readonly columns: Item[][];
  readonly gaps: readonly (readonly Stretch[])[];
  readonly column: ReadonlyMap<string, number>;
  readonly cards: ReadonlyMap<string, Item>;
  /** By net, where it passes, one in each column between its first and last card. */
  readonly passes: ReadonlyMap<string, readonly Item[]>;
}

function weave(ids: readonly (readonly string[])[], { unlocks }: Shape): Mesh {
  const item = (id: string, net: string, pass: boolean): Item => ({
    ...{ id, net, pass, before: [], after: [], order: 0, want: 0, size: 0, at: 0 },
  });
  const columns = ids.map((column) => column.map((id) => item(id, id, false)));
  const column = new Map(ids.flatMap((some, index) => some.map((id) => [id, index] as const)));
  const cards = new Map(columns.flat().map((card) => [card.id, card]));
  const gaps: Stretch[][] = ids.slice(1).map(() => []);
  const passes = new Map<string, Item[]>();
  for (const card of cards.values()) {
    const ends = unlocks.get(card.id)!;
    const first = column.get(card.id)!;
    const byColumn = new Map<number, Item[]>();
    let end = first;
    for (const id of ends) {
      const c = column.get(id)!;
      const group = byColumn.get(c) ?? [];
      group.push(cards.get(id)!);
      byColumn.set(c, group);
      end = Math.max(end, c);
    }
    const own: Item[] = [];
    let from = card;
    for (let c = first + 1; c <= end; c += 1) {
      const to = byColumn.get(c) ?? [];
      if (c < end) {
        const pass = item(`${card.id} ${c}`, card.id, true);
        columns[c]!.push(pass);
        own.push(pass);
        to.push(pass);
      }
      for (const other of to) {
        from.after.push(other);
        other.before.push(from);
      }
      gaps[c - 1]!.push({ net: card.id, from, to });
      from = last(to);
    }
    passes.set(card.id, own);
  }
  columns.forEach(index);
  return { columns, gaps, column, cards, passes };
}
function index(column: readonly Item[]) {
  column.forEach((item, order) => (item.order = order));
}

/* ---------- order ---------- */

/** A long slope counts a little, so that of two orders with as many crossings the calmer one wins. */
const slopeWeight = 0.35;

/** What it changes to put `b` before `a`, its neighbour on the left. Less than nothing is an improvement. */
function swapCost(mesh: Mesh, c: number, a: Item, b: Item) {
  const own = mesh.columns[c]!.length;
  let cost = 0;
  for (const side of ["before", "after"] as const) {
    const [left, right] = [a[side], b[side]];
    for (const p of left) for (const q of right) cost += Math.sign(q.order - p.order);
    if (!left.length && !right.length) continue;
    const other = mesh.columns[side === "before" ? c - 1 : c + 1]!.length;
    const slope = (from: number, to: Item) =>
      Math.abs((from + 0.5) / own - (to.order + 0.5) / other) * slopeWeight;
    for (const p of left) cost += slope(a.order + 1, p) - slope(a.order, p);
    for (const q of right) cost += slope(b.order - 1, q) - slope(b.order, q);
  }
  return cost;
}
function swap(column: Item[], at: number) {
  const [a, b] = [column[at]!, column[at + 1]!];
  column[at] = b;
  column[at + 1] = a;
  b.order = at;
  a.order = at + 1;
}

function crossingsIn(links: readonly (readonly [Item, Item])[]) {
  let crossings = 0;
  links.forEach(([a, b], i) => {
    for (let j = i + 1; j < links.length; j += 1) {
      const [p, q] = links[j]!;
      if ((a.order - p.order) * (b.order - q.order) < 0) crossings += 1;
    }
  });
  return crossings;
}
function costOf({ gaps, columns }: Mesh) {
  let cost = 0;
  gaps.forEach((gap, g) => {
    const links = gap.flatMap(({ from, to }) => to.map((end) => [from, end] as const));
    const [left, right] = [columns[g]!.length, columns[g + 1]!.length];
    cost += crossingsIn(links);
    for (const [a, b] of links)
      cost += Math.abs((a.order + 0.5) / left - (b.order + 0.5) / right) * slopeWeight;
  });
  return cost;
}

/** Puts every item where its neighbours on one side have their middle. */
function sweep({ columns }: Mesh, forward: boolean) {
  for (let k = 1; k < columns.length; k += 1) {
    const c = forward ? k : columns.length - 1 - k;
    const column = columns[c]!;
    const side = forward ? "before" : "after";
    const other = columns[forward ? c - 1 : c + 1]!.length;
    for (const item of column) {
      const near = item[side];
      let total = 0;
      for (const { order } of near) total += (order + 0.5) / other;
      item.want = near.length ? total / near.length : (item.order + 0.5) / column.length;
    }
    column.sort((a, b) => a.want - b.want);
    index(column);
  }
}
/** Swaps neighbours for as long as that helps. */
function untangle(mesh: Mesh) {
  for (let again = true, round = 0; again && round < 12; round += 1) {
    again = false;
    mesh.columns.forEach((column, c) => {
      for (let at = 0; at + 1 < column.length; at += 1)
        if (swapCost(mesh, c, column[at]!, column[at + 1]!) < -1e-9) {
          swap(column, at);
          again = true;
        }
    });
  }
}
/** Lets every item that may move try every place in its column. */
function settleOrder(mesh: Mesh, mayMove: (item: Item, column: number) => boolean) {
  const work = mesh.columns.reduce((sum, column) => sum + column.length ** 2, 0);
  if (work > 20_000) return;
  for (let again = true, round = 0; again && round < 6; round += 1) {
    again = false;
    mesh.columns.forEach((column, c) => {
      for (const item of column.filter((one) => mayMove(one, c))) {
        const start = item.order;
        let best = { cost: -1e-9, at: start };
        let cost = 0;
        for (let at = start; at > 0; at -= 1) {
          cost += swapCost(mesh, c, column[at - 1]!, item);
          swap(column, at - 1);
          if (cost < best.cost) best = { cost, at: at - 1 };
        }
        for (let at = 0; at + 1 < column.length; at += 1) {
          cost += swapCost(mesh, c, item, column[at + 1]!);
          swap(column, at);
          if (cost < best.cost) best = { cost, at: at + 1 };
        }
        for (let at = column.length - 1; at > best.at; at -= 1) swap(column, at - 1);
        again ||= best.at !== start;
      }
    });
  }
}

const idsOf = ({ columns }: Mesh) => columns.map((column) => column.map(({ id }) => id));
function putIn(mesh: Mesh, order: readonly (readonly string[])[]) {
  mesh.columns.forEach((column, c) => {
    const rank = new Map(order[c]!.map((id, at) => [id, at]));
    column.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    index(column);
  });
}

/**
 * How many random orders to begin from. One descent ends in the first good order, and the best of 24 is
 * clearly better. A plan with more than some 600 cards and passing lines, which is 200 tasks on a desktop and
 * fewer on a phone, gets fewer. At 300 tasks that nearly halves the time and adds one crossing in a hundred.
 */
const startsFor = (mesh: Mesh) => {
  const items = mesh.columns.reduce((sum, { length }) => sum + length, 0);
  return Math.max(4, Math.min(24, Math.round(15000 / Math.max(1, items))));
};

/** Few crossings, from a few fixed starts. It reads the plan's shape and nothing else. */
function untangled(mesh: Mesh) {
  // A fixed seed, so the same plan always gets the same map.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const initial = idsOf(mesh);
  const found: { cost: number; order: string[][] }[] = [];
  const starts = startsFor(mesh);
  // Count actual mesh work, including pass items and pairwise crossing comparisons.
  const pairs = mesh.gaps.reduce((sum, gap) => sum + gap.reduce((n, link) => n + link.to.length, 0) ** 2, 0);
  const moves = mesh.columns.reduce((sum, column) => sum + column.length ** 2, 0);
  if (pairs > 90_000 || moves > 25_000) {
    for (let round = 0; round < 6; round += 1) sweep(mesh, round % 2 === 0);
    return idsOf(mesh);
  }
  for (let start = 0; start < starts; start += 1) {
    putIn(mesh, initial);
    if (start)
      for (const column of mesh.columns) {
        for (let at = column.length - 1; at > 0; at -= 1) {
          const other = Math.floor(random() * (at + 1));
          [column[at], column[other]] = [column[other]!, column[at]!];
        }
        index(column);
      }
    for (let round = 0; round < 8; round += 1) sweep(mesh, round % 2 === 0);
    untangle(mesh);
    found.push({ cost: costOf(mesh), order: idsOf(mesh) });
  }
  found.sort((a, b) => a.cost - b.cost);
  let best = found[0]!;
  for (const { order } of found.slice(0, starts < 24 ? 2 : 5)) {
    putIn(mesh, order);
    settleOrder(mesh, () => true);
    const cost = costOf(mesh);
    if (cost < best.cost) best = { cost, order: idsOf(mesh) };
  }
  return best.order;
}

/** The last few orders, because finding one is the slow part. A person looks at one or two plans. */
const orders = new Map<string, readonly (readonly string[])[]>();
const maxOrders = 8;
function remembered(key: string, find: () => readonly (readonly string[])[]) {
  const order = orders.get(key) ?? find();
  orders.delete(key);
  orders.set(key, order);
  if (orders.size > maxOrders) orders.delete(orders.keys().next().value!);
  return order;
}

/* ---------- text ---------- */

interface Broken {
  readonly lines: readonly string[];
  readonly cut: boolean;
}
/** Breaks a text at spaces and hyphens, and inside a word only if the word alone is too wide. */
export function breakText(
  text: string,
  font: Font,
  width: number,
  most: number,
  measure: Measure,
): Broken {
  const fits = (line: string) => textWidth(measure, line, font) <= width;
  const lines: string[] = [];
  let line = "";
  const cut = (): Broken => {
    if (!most) return { lines: [], cut: true };
    if (lines.length < most) lines.push(line);
    if (!fits("…")) return { lines: lines.filter(Boolean), cut: true };
    const end = clusters(lines.pop() ?? "");
    while (end.length && !fits(`${end.join("").trimEnd()}…`)) end.pop();
    return { lines: [...lines, `${end.join("").trimEnd()}…`], cut: true };
  };
  if (!text.trim()) return { lines, cut: false };
  const paragraphs = text.split(/\r\n|\r|\n/);
  for (const paragraph of paragraphs) {
    if (lines.length >= most) return cut();
    if (fits(paragraph)) {
      lines.push(paragraph);
      continue;
    }
    line = "";
    for (const [space, word] of wordsIn(paragraph)) {
      if (fits(line + space + word)) {
        line += space + word;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      if (lines.length >= most) return cut();
      if (fits(word)) {
        line = word;
        continue;
      }
      for (const { segment: letter } of segmenter.segment(word)) {
        if (line && !fits(line + letter)) {
          lines.push(line);
          line = "";
          if (lines.length >= most) return cut();
        }
        if (!line && !fits(letter)) return cut();
        line += letter;
      }
    }
    lines.push(line);
    line = "";
  }
  return { lines, cut: false };
}

function textWidth(measure: Measure, text: string, font: Font) {
  const width = measure(text, font);
  return Number.isFinite(width) && width >= 0 ? width : [...text].length * (font === "title" ? 6.5 : 5.8);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const clusters = (text: string) => [...segmenter.segment(text)].map(({ segment }) => segment);

/** Break at spaces and after hyphens, but only where two graphemes actually meet. */
function* wordsIn(text: string): Iterable<readonly [string, string]> {
  if (!/[-\s]/u.test(text)) {
    if (text) yield ["", text];
    return;
  }
  if (/^[\t\x20-\x7e]*$/.test(text)) {
    for (const [, space, word] of text.matchAll(/(\s*)([^\s-]*-+|[^\s-]+)/g)) yield [space!, word!];
    return;
  }
  let space = "";
  let word = "";
  for (const { segment: letter } of segmenter.segment(text)) {
    if (/^\s+$/u.test(letter) || (word.endsWith("-") && letter !== "-")) {
      if (word) {
        yield [space, word];
        space = "";
        word = "";
      }
    }
    if (/^\s+$/u.test(letter)) space += letter;
    else word += letter;
  }
  if (word) yield [space, word];
}

/** What is inside a card besides its text: borders, padding and the icon beside the title. */
const frame = 2;
const titleLines = 4;
const padding = 14;
const iconWidth = 18;
/** The smaller icon on the last line of work that has not started, which leaves the title the whole width. */
const smallIcon = 15;
const questionPadding = 10;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What a card says. Nothing in it changes with the clock, so the clock moves nothing. */
function wordsFor(view: Survey, task: Task, { state }: Look) {
  const words: { role: Words["role"]; text: string; most: number; reserve?: readonly string[] }[] = [
    { role: "title", text: task.title, most: titleLines },
  ];
  const add = (role: Words["role"], text: string, most: number) => {
    if (text) words.push({ role, text: role === "question" ? text : capital(text), most });
  };
  if (state === "done") return words;
  // The machine comes last, and it has to show on a narrow card too.
  if (state !== "todo") add("agent", view.who(task), elsewhere(task) ? 3 : 2);
  if (state === "asks") {
    add("question", task.asked?.text ?? "", 5);
    return words;
  }
  const brief = view.brief(task);
  if (brief) words.push({ role: "status", text: capital(brief), most: 3,
    reserve: view.briefAlternatives(task, brief).map(capital) });
  if (isForbidden(task) && (!brief || isBlocked(view.board, task)))
    add("status", "needs your permission", 2);
  const { sentBack } = task;
  if (sentBack)
    add(
      "note",
      `came back ${sentBack.times === 1 ? "once" : count(sentBack.times, "time")}: “${sentBack.reason}”`,
      3,
    );
  return words;
}

/** The least that a side of a card needs, so that lines can enter there and stay apart. */
const roomFor = (entries: number) =>
  even(entries > 7 ? 2 * margin + (entries - 1) * apart : Math.max(0, entries - 1) * 2 * apart);
const inset = (size: number) => Math.min(margin, size / 4);

interface Sized {
  readonly height: number;
  readonly text: readonly Words[];
}
function sizeCard(view: Survey, task: Task, look: Look, width: number, measure: Measure): Sized {
  const plain = look.state === "todo";
  const inner = width - frame - padding - (plain ? 0 : iconWidth);
  let height = frame + (look.state === "done" ? 6 : 10);
  const text = wordsFor(view, task, look).map(({ role, text: words, most, reserve }): Words => {
    const font = role === "title" ? "title" : "small";
    const room =
      role === "question"
        ? width - frame - padding
        : inner - (plain && role !== "title" ? smallIcon : 0);
    const broken = breakText(words, font, room, most, measure);
    let lineCount = broken.lines.length;
    for (const other of reserve ?? [])
      lineCount = Math.max(lineCount, breakText(other, font, room, most, measure).lines.length);
    height += lineCount * type[font].line + (role === "question" ? questionPadding : 0);
    return { role, ...broken };
  });
  return { height, text };
}

/* ---------- places across the flow ---------- */

const gapBetween = (a: Item, b: Item) => (a.pass && b.pass ? 7 : a.pass || b.pass ? 9 : 10);
const middle = (item: Item) => item.at + item.size / 2;
const spanOf = (column: readonly Item[]) =>
  column.reduce(
    (sum, item, at) => sum + item.size + (at ? gapBetween(column[at - 1]!, item) : 0),
    0,
  );

interface Wish {
  readonly size: number;
  readonly want: number;
  readonly weight: number;
}
/**
 * Places for things in a fixed order, as near as possible to where each wants to be and inside
 * [low, high]: least squares, by pooling neighbours that would collide.
 */
function settle(
  wishes: readonly Wish[],
  gap: (at: number) => number,
  low: number,
  high: number,
): number[] {
  const offsets: number[] = [];
  const pools: { sum: number; weight: number; count: number }[] = [];
  wishes.forEach((wish, at) => {
    offsets.push(at ? offsets[at - 1]! + wishes[at - 1]!.size + gap(at) : 0);
    let pool = { sum: (wish.want - offsets[at]!) * wish.weight, weight: wish.weight, count: 1 };
    while (pools.length && last(pools).sum / last(pools).weight > pool.sum / pool.weight) {
      const { sum, weight, count: size } = pools.pop()!;
      pool = { sum: sum + pool.sum, weight: weight + pool.weight, count: size + pool.count };
    }
    pools.push(pool);
  });
  const top = wishes.length ? high - last(offsets) - last(wishes).size : high;
  const starts = pools.flatMap(({ sum, weight, count: size }) =>
    Array<number>(size).fill(Math.max(low, Math.min(Math.max(low, top), sum / weight))),
  );
  return offsets.map((offset, at) => offset + starts[at]!);
}

/** Puts everything level with what it is connected to, as far as the order and the room allow. */
function placeAcross(mesh: Mesh, extent: number) {
  const { columns } = mesh;
  for (const column of columns) {
    let at = (extent - spanOf(column)) / 2;
    column.forEach((item, order) => {
      if (order) at += gapBetween(column[order - 1]!, item);
      item.at = at;
      at += item.size;
    });
  }
  const pull = (column: readonly Item[], sides: readonly ("before" | "after")[]) => {
    const wishes = column.map((item) => {
      let [sum, weight] = [0, 0];
      for (const side of sides)
        for (const other of item[side]) {
          // A long line stays straight before a card sits level with its neighbours.
          const pull = item.pass && other.net === item.net ? 6 : 1;
          sum += middle(other) * pull;
          weight += pull;
        }
      const want = (weight ? sum / weight : middle(item)) - item.size / 2;
      return { size: item.size, want, weight: item.pass ? 3 : 1 };
    });
    const places = settle(wishes, (at) => gapBetween(column[at - 1]!, column[at]!), 0, extent);
    column.forEach((item, order) => (item.at = places[order]!));
  };
  const items = columns.reduce((sum, column) => sum + column.length, 0);
  const rounds = Math.max(2, Math.min(24, Math.floor(28_000 / Math.max(1, items))));
  for (let round = 0; round < rounds; round += 1) {
    const sides = round >= Math.ceil(rounds * 2 / 3) ? (["before", "after"] as const)
      : ([round % 2 ? "after" : "before"] as const);
    for (const column of round % 2 ? columns.toReversed() : columns) pull(column, sides);
  }
  const candidates = [...mesh.passes.values()].reduce((sum, own) => sum + own.length ** 2, 0);
  if (candidates <= 35_000) straighten(mesh, extent);
  // Sizes and gaps are whole numbers, so this keeps every distance.
  for (const column of columns) for (const item of column) item.at = Math.round(item.at);
}

/**
 * A long line runs straight and turns once, instead of stepping a little in every column. It may move only
 * between its neighbours there. Every turn has a price, and distance a small one.
 */
function straighten({ columns, column, cards, passes }: Mesh, extent: number) {
  const perTurn = 24;
  const perPixel = 0.12;
  const far = (from: number, to: number) =>
    Math.abs(from - to) < 0.5 ? 0 : perTurn + Math.abs(from - to) * perPixel;
  for (let round = 0; round < 3; round += 1)
    for (const [net, own] of passes) {
      if (!own.length) continue;
      const source = middle(cards.get(net)!);
      const first = column.get(net)! + 1;
      const ends = last(own).after.map((card) => {
        const side = inset(card.size);
        return [card.at + side, card.at + card.size - side] as const;
      });
      const limits = own.map((pass, k) => {
        const [above, below] = [pass.order - 1, pass.order + 1].map(
          (at) => columns[first + k]![at],
        );
        return [
          above ? above.at + above.size + gapBetween(above, pass) : 0,
          below ? below.at - gapBetween(pass, below) : extent,
        ] as const;
      });
      const places = [
        ...new Set([source, ...own.map(({ at }) => at), ...ends.flat(), ...limits.flat()]),
      ];
      places.sort((a, b) => a - b);
      let costs = places.map((at) => far(source, at));
      const back: number[][] = [];
      limits.forEach(([low, high], k) => {
        const inside = (at: number) => at >= low - 0.1 && at <= high + 0.1;
        const from = k ? cheapest(places, costs, perTurn, perPixel) : undefined;
        back.push(from?.map(({ at }) => at) ?? []);
        costs = places.map((at, i) => (inside(at) ? (from ? from[i]!.cost : costs[i]!) : Infinity));
      });
      const arrive = (at: number) =>
        ends.reduce((sum, [low, high]) => {
          const near = Math.min(Math.abs(at - low), Math.abs(at - high));
          return sum + (at >= low && at <= high ? 0 : perTurn + near * perPixel);
        }, 0);
      const totals = places.map((at, i) => costs[i]! + arrive(at));
      let best = totals.indexOf(Math.min(...totals));
      if (!Number.isFinite(totals[best])) continue;
      for (let k = own.length - 1; k >= 0; k -= 1) {
        own[k]!.at = places[best]!;
        if (k) best = back[k]![best]!;
      }
    }
}
/** For each place, the cheapest one to come from: itself, or another for a turn and the distance. */
function cheapest(
  places: readonly number[],
  costs: readonly number[],
  perTurn: number,
  perPixel: number,
) {
  const best = costs.map((cost, at) => ({ cost, at }));
  const look = (order: readonly number[]) => {
    let from = -1;
    for (const at of order) {
      const reach = (other: number) =>
        costs[other]! + Math.abs(places[other]! - places[at]!) * perPixel;
      if (from >= 0 && reach(from) + perTurn < best[at]!.cost)
        best[at] = { cost: reach(from) + perTurn, at: from };
      if (from < 0 || costs[at]! < reach(from)) from = at;
    }
  };
  const order = places.map((_, at) => at);
  look(order);
  look(order.toReversed());
  return best;
}

/* ---------- lines ---------- */

/** One vertical stretch, with what comes in from the left and goes out to the right. */
interface Run {
  readonly net: string;
  readonly start: number;
  readonly ends: readonly number[];
  readonly low: number;
  readonly high: number;
  lane: number;
}
interface Routes {
  readonly entries: ReadonlyMap<string, number>;
  readonly wings: ReadonlyMap<string, number>;
  /** How each net crosses a gutter: in one run, or in two where one would cover another line. */
  readonly gaps: readonly { readonly lanes: number; readonly nets: ReadonlyMap<string, Run[]> }[];
}
const lineId = (from: string, to: string) => `${from} ${to}`;

/** Each line gets an entry of its own into a card, in the order in which the lines arrive. */
function enterCards({ cards }: Mesh) {
  const entries = new Map<string, number>();
  const wings = new Map<string, number>();
  for (const card of cards.values()) {
    const from = [...card.before].sort((a, b) => middle(a) - middle(b));
    if (!from.length) continue;
    const side = inset(card.size);
    const gap = Math.min(entryPitch, (card.size - side * 2) / Math.max(1, from.length - 1));
    const wishes = from.map((item) => ({ size: 0, want: middle(item), weight: 1 }));
    const places = settle(wishes, () => gap, card.at + side, card.at + card.size - side).map(round);
    from.forEach(({ net }, at) => {
      const id = lineId(net, card.id), cross = places[at]!;
      const spacing = Math.min(cross - (places[at - 1] ?? -Infinity), (places[at + 1] ?? Infinity) - cross);
      entries.set(id, cross);
      wings.set(id, Math.min(3, Math.floor(spacing * 5) / 10 - 0.1));
    });
  }
  return { entries, wings };
}

const runOf = (net: string, start: number, ends: readonly number[]): Run => ({
  ...{ net, start, ends, lane: 0 },
  low: Math.min(start, ...ends),
  high: Math.max(start, ...ends),
});
/** One leaves at the height where the other arrives, so it has to turn first, or they would cover each other. */
const mustPrecede = (a: Run, b: Run) =>
  a.net !== b.net && b.ends.some((end) => Math.abs(end - a.start) < apart);

/**
 * The runs so that each comes after every one that must precede it. Where that goes round in a circle, one
 * line turns twice, at a height that nothing else uses.
 */
function sequence(runs: readonly Run[], taken: readonly number[]) {
  const rest = [...runs].sort((a, b) => a.start - b.start);
  const halves = new Map<Run, Run>();
  const heights = [...taken];
  const order: Run[] = [];
  while (rest.length) {
    const starts = [...rest].sort((a, b) => a.start - b.start);
    const incoming = new Map(rest.map((run) => [run, new Set<Run>()]));
    const outgoing = new Map(rest.map((run) => [run, new Set<Run>()]));
    const before = (a: Run, b: Run) => {
      incoming.get(b)!.add(a);
      outgoing.get(a)!.add(b);
    };
    for (const run of rest) {
      const other = halves.get(run);
      if (other && incoming.has(other)) before(run, other);
      for (const end of run.ends) {
        let low = 0, high = starts.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (starts[mid]!.start <= end - apart) low = mid + 1;
          else high = mid;
        }
        for (let i = low; i < starts.length && starts[i]!.start < end + apart; i += 1) {
          const from = starts[i]!;
          if (from.net !== run.net) before(from, run);
        }
      }
    }
    while (rest.length) {
      const free = rest.findIndex((run) => !incoming.get(run)!.size);
      if (free < 0) break;
      const [run] = rest.splice(free, 1);
      order.push(run!);
      for (const other of outgoing.get(run!)!) incoming.get(other)!.delete(run!);
    }
    if (!rest.length) break;
    // Every run left waits for another one, so going back from any of them leads into a circle.
    const seen = new Set<Run>();
    let run = rest[0]!;
    while (!seen.has(run)) {
      seen.add(run);
      run = incoming.get(run)!.values().next().value!;
    }
    const wish = Math.round((run.start + run.ends[0]!) / 2);
    let between = wish;
    for (let step = 1; heights.some((height) => Math.abs(height - between) < apart); step += 1)
      between = wish + (step % 2 ? 1 : -1) * Math.ceil(step / 2);
    heights.push(between);
    const [first, second] = [
      runOf(run.net, run.start, [between]),
      runOf(run.net, between, run.ends),
    ];
    halves.set(first, second);
    rest.splice(rest.indexOf(run), 1, first, second);
  }
  return { order, halves };
}

/** Gives the runs in one gutter their lanes. Two share one only where they never meet. */
function laneGap(gap: readonly Stretch[], entries: ReadonlyMap<string, number>) {
  const runs: Run[] = [];
  const taken: number[] = [];
  for (const { net, from, to } of gap) {
    const ends = to.map((end) => (end.pass ? middle(end) : entries.get(lineId(net, end.id))!));
    const run = runOf(net, middle(from), ends);
    taken.push(run.start, ...ends);
    if (run.high - run.low > 0.01) runs.push(run);
  }
  const { order, halves } = sequence(runs, taken);
  const inside = ({ low, high }: Run, at: number) => at > low && at < high;
  // How many crossings it makes to have `a` left of `b`.
  const price = (a: Run, b: Run) =>
    a.ends.filter((end) => inside(b, end)).length + Number(inside(a, b.start));
  const bound = (a: Run, b: Run) => mustPrecede(a, b) || halves.get(a) === b;
  const pairs = order.length * order.reduce((sum, run) => sum + run.ends.length, 0);
  const gain = pairs <= 2_000 ? new Map(
    order.map((a) => [a, new Map(order.map((b) => [b, price(a, b) - price(b, a)]))]),
  ) : undefined;
  for (let again = true, round = 0; gain && again && round < 12; round += 1) {
    again = false;
    for (const run of [...order]) {
      const start = order.indexOf(run);
      let best = { cost: 0, at: start };
      for (const way of [-1, 1]) {
        let cost = 0;
        for (let at = start + way; at >= 0 && at < order.length; at += way) {
          const other = order[at]!;
          if (way < 0 ? bound(other, run) : bound(run, other)) break;
          cost += way < 0 ? gain.get(run)!.get(other)! : gain.get(other)!.get(run)!;
          if (cost < best.cost) best = { cost, at };
        }
      }
      if (best.at === start) continue;
      order.splice(start, 1);
      order.splice(best.at, 0, run);
      again = true;
    }
  }
  let lanes = 0;
  order.forEach((run, at) => {
    for (let i = 0; i < at; i += 1) {
      const other = order[i]!;
      // A required ordering always has touching ranges (or ends less than `apart` away).
      if (run.low <= other.high + 5 && run.high >= other.low - 5)
        run.lane = Math.max(run.lane, other.lane + 1);
    }
    lanes = Math.max(lanes, run.lane + 1);
  });
  const nets = new Map<string, Run[]>();
  for (const run of order) nets.set(run.net, [...(nets.get(run.net) ?? []), run]);
  return { lanes, nets };
}

function routesOf(mesh: Mesh): Routes {
  const { entries, wings } = enterCards(mesh);
  return { entries, wings, gaps: mesh.gaps.map((gap) => laneGap(gap, entries)) };
}
/** A cycle-breaking turn in a gutter may need cross-axis room beyond the cards. */
function routeOverhang(routes: Routes, extent: number) {
  let lower = 0, upper = extent;
  for (const { nets } of routes.gaps) for (const runs of nets.values()) for (const run of runs) {
    lower = Math.min(lower, run.low);
    upper = Math.max(upper, run.high);
  }
  return { before: Math.ceil(-lower), after: Math.ceil(upper - extent) };
}
const gutterFor = (lanes: number, pitch: number) =>
  Math.max(leastGutter, turn * 2 + Math.ceil(Math.max(0, lanes - 1) * pitch));

type Point = readonly [main: number, cross: number];
/** A common path prefix with the last corner still undecided. */
interface Pen {
  path: string;
  before: Point | undefined;
  at: Point;
}
function stroke(pen: Pen, next: Point, say: (point: Point) => string) {
  const { before, at } = pen;
  if (Math.abs(at[0] - next[0]) + Math.abs(at[1] - next[1]) <= 0.01) return;
  pen.at = next;
  if (!before) {
    pen.before = at;
    return;
  }
  // A long straight stretch needs one command, not a corner at every column it passes.
  if ((before[0] === at[0] && at[0] === next[0] && (at[1] - before[1]) * (next[1] - at[1]) > 0) ||
      (before[1] === at[1] && at[1] === next[1] && (at[0] - before[0]) * (next[0] - at[0]) > 0)) return;
  pen.before = at;
  const incoming = Math.abs(before[0] - at[0]) + Math.abs(before[1] - at[1]);
  const outgoing = Math.abs(next[0] - at[0]) + Math.abs(next[1] - at[1]);
  const radius = Math.min(corner, incoming / 2, outgoing / 2);
  const toward = (to: Point, length: number): Point => [
    at[0] + ((to[0] - at[0]) * radius) / length,
    at[1] + ((to[1] - at[1]) * radius) / length,
  ];
  pen.path += `L${say(toward(before, incoming))}Q${say(at)} ${say(toward(next, outgoing))}`;
}

/** Where a column starts and ends along the flow, and where one of its cards ends. */
interface Along {
  readonly start: (column: number) => number;
  readonly end: (column: number, card?: string) => number;
  /** From the cross axis of the layout to the page. */
  readonly shift: number;
  readonly flip: boolean;
}
function drawLines({ view, shape, looks }: Plan, mesh: Mesh, routes: Routes, along: Along): Line[] {
  const { start, end, shift, flip } = along;
  const say = ([main, cross]: Point) => {
    const [m, c] = [round(main), round(cross + shift)];
    return flip ? `${c} ${m}` : `${m} ${c}`;
  };
  const laneAt = (gap: number, lane: number) => {
    const { lanes } = routes.gaps[gap]!;
    const room = start(gap + 1) - end(gap) - turn * 2;
    const pitch = Math.min(lanePitch, room / Math.max(1, lanes - 1));
    return end(gap) + turn + (room - pitch * (lanes - 1)) / 2 + lane * pitch;
  };
  const drawn = new Map<string, Line>();
  for (const [from, targets] of shape.unlocks) {
    if (!targets.length) continue;
    const first = mesh.column.get(from)!;
    const origin: Point = [end(first, from), middle(mesh.cards.get(from)!)];
    const trunk: Pen = { path: `M${say(origin)}`, before: undefined, at: origin };
    const ends = new Map<number, string[]>();
    for (const to of targets) {
      const c = mesh.column.get(to)!;
      const own = ends.get(c) ?? [];
      own.push(to);
      ends.set(c, own);
    }
    const passes = mesh.passes.get(from)!;
    for (let step = 0; step <= passes.length; step += 1) {
      const gap = first + step;
      const runs = routes.gaps[gap]!.nets.get(from) ?? [];
      const across = (pen: Pen, next: number) => {
        for (let i = 0; i < runs.length; i += 1) {
          const run = runs[i]!;
          const at = laneAt(gap, run.lane);
          stroke(pen, [at, run.start], say);
          stroke(pen, [at, i + 1 < runs.length ? run.ends[0]! : next], say);
        }
      };
      for (const to of ends.get(gap + 1) ?? []) {
        const id = lineId(from, to);
        const pen = { ...trunk };
        const cross = routes.entries.get(id)!;
        const main = start(gap + 1);
        across(pen, cross);
        // The line ends inside its arrowhead, so that its blunt end does not show.
        stroke(pen, [main - 3, cross], say);
        const wing = routes.wings.get(id)!;
        const tip = [say([main - 5, cross - wing]), say([main, cross]), say([main - 5, cross + wing])];
        drawn.set(id, { id, from, to, kind: kindOf(view, looks, from, to),
          path: `${pen.path}L${say(pen.at)}`, tip: `M${tip.join("L")}Z` });
      }
      const pass = passes[step];
      if (pass) {
        const next = middle(pass);
        across(trunk, next);
        stroke(trunk, [end(gap + 1), next], say);
      }
    }
  }
  return [...shape.needs].flatMap(([to, needs]) => needs.map((from) => drawn.get(lineId(from, to))!));
}

function kindOf(view: Survey, looks: Plan["looks"], from: string, to: string): LineKind {
  const state = looks.get(from)!.state;
  if (state === "done" || looks.get(to)!.state === "done") return "done";
  if (state === "asks") return "asks";
  return view.chain.joins(from, to) ? "chain" : "waits";
}

/* ---------- the two forms ---------- */

interface Plan {
  readonly view: Survey;
  readonly options: Options;
  readonly shape: Shape;
  readonly looks: ReadonlyMap<string, Look>;
  readonly tasks: ReadonlyMap<string, Task>;
  readonly key: string;
  readonly sizes: Map<string, { width: number; sized: Sized }>;
  /** Stages without unfinished work. */
  readonly finished: ReadonlySet<number>;
}
function planOf(view: Survey, options: Options): Plan {
  const { board } = view;
  const shape = shapeOf(board);
  const looks = new Map(
    board.tasks.map((task) => [
      task.id,
      { state: view.state(task), checking: view.checking(task) },
    ]),
  );
  const open = new Set(
    shape.columns.flatMap(({ stage, ids }) =>
      ids.some((id) => looks.get(id)!.state !== "done") ? [stage] : [],
    ),
  );
  return {
    ...{ view, options, shape, looks },
    tasks: new Map(board.tasks.map((task) => [task.id, task])),
    key: shapeKey(board, options.stages),
    sizes: new Map(),
    finished: new Set(shape.columns.flatMap(({ stage, ids }) => (ids.length && !open.has(stage) ? [stage] : []))),
  };
}
function sizeOf({ view, looks, options, tasks, sizes }: Plan, id: string, width: number) {
  const cached = sizes.get(id);
  if (cached?.width === width) return cached.sized;
  const sized = sizeCard(view, tasks.get(id)!, looks.get(id)!, width, options.measure);
  sizes.set(id, { width, sized });
  return sized;
}

/** What the person did with a stage by hand. */
const byHand = ({ view, options }: Plan, stage: number) =>
  options.stages?.get(view.board.waves[stage]?.id ?? "");
/** Stages that the person closed, whatever is in them. */
const closedStages = (plan: Plan) =>
  new Set(
    plan.shape.columns.flatMap(({ stage }) => (byHand(plan, stage) === false ? [stage] : [])),
  );
const mayFold = (plan: Plan) =>
  [...plan.finished].filter((stage) => byHand(plan, stage) === undefined);

function bandsOf(
  plan: Plan,
  folds: ReadonlySet<number>,
  box: (columns: readonly number[]) => { rect: Rect; head: Rect },
): Band[] {
  const { view, shape } = plan;
  const columns = view.board.waves.map((): number[] => []);
  shape.columns.forEach(({ stage }, at) => columns[stage]?.push(at));
  return view.board.waves.map(({ id, title }, stage) => {
    const { rect, head } = box(columns[stage]!);
    return { id, title, ...bandProgress(plan, id), folded: folds.has(stage), ...rect, head };
  });
}

function bandProgress({ view, looks }: Plan, id: string) {
  const bar = tasksIn(view.board, id).map((task) => looks.get(task.id)!);
  bar.sort((a, b) => progress.indexOf(a.state) - progress.indexOf(b.state) || Number(b.checking) - Number(a.checking));
  return { done: bar.filter(({ state }) => state === "done").length, total: bar.length, bar };
}

/** These cards and the lines between them, in the order with the fewest crossings. */
function ordered({ view, shape }: Plan, name: string, ids: readonly (readonly string[])[]) {
  const mesh = weave(ids, shape);
  putIn(
    mesh,
    remembered(`${name} ${orderKey(view.board)}`, () => untangled(mesh)),
  );
  return mesh;
}

const narrowest = 104;
const widest = 200;
const sum = (sizes: readonly number[]) => sizes.reduce((total, size) => total + size, 0);

interface Fit {
  readonly widths: readonly number[];
  readonly gutters: readonly number[];
  readonly total: number;
}
const marksIn = (mesh: Mesh, id: string) =>
  Math.max(mark, roomFor(mesh.cards.get(id)!.before.length));

/**
 * Sizes every card for these widths and puts it in its place. The widths are found with the cards as planned,
 * before anyone starts on them, so that no state changes a width.
 */
function stand(
  plan: Plan,
  mesh: Mesh,
  widths: readonly number[],
  folds: ReadonlySet<number>,
  asPlanned: boolean,
) {
  const { options, shape, tasks } = plan;
  const text = new Map<string, readonly Words[]>();
  for (const [id, item] of mesh.cards) {
    const column = mesh.column.get(id)!;
    if (folds.has(shape.columns[column]!.stage)) {
      item.size = marksIn(mesh, id);
      text.set(id, []);
      continue;
    }
    const task = tasks.get(id)!;
    const sized = asPlanned
      ? sizeTitle(task, widths[column]!, options.measure)
      : sizeOf(plan, id, widths[column]!);
    item.size = even(Math.max(sized.height, roomFor(item.before.length)));
    text.set(id, sized.text);
  }
  const extent = Math.max(0, ...mesh.columns.map(spanOf));
  placeAcross(mesh, extent);
  return { text, extent, routes: routesOf(mesh) };
}
/** A title and one line below it. */
function sizeTitle(task: Task, width: number, measure: Measure): Sized {
  const { lines } = breakText(task.title, "title", width - frame - padding, titleLines, measure);
  return {
    height: frame + 10 + lines.length * type.title.line + type.small.line,
    text: [],
  };
}

const reserveFor = (gutters: number) => gutters * 2;
/** Finds the widest cards with which the whole plan still fits, or else the narrowest that can be read. */
function fitWidths(plan: Plan, mesh: Mesh): Fit {
  const { columns } = plan.shape;
  const ends = edge * 2;
  const least = columns.length * narrowest;
  const { width } = plan.options;
  let gutters = columns.slice(1).map(() => leastGutter);
  let best: Fit | undefined;
  // A state can make a gutter a little wider than planned. That room comes from here, not from a scrollbar.
  const wanted = width - reserveFor(gutters.length);
  const minimum = least + ends + sum(gutters);
  if (minimum >= wanted) return { widths: columns.map(() => narrowest), gutters, total: minimum };
  const open = new Set<number>();
  const passes = 8;
  for (let pass = 0; pass < passes; pass += 1) {
    const spare = (wanted - ends - sum(gutters) - least) / Math.max(1, columns.length);
    // Later passes give some of it back, so that lanes and widths settle instead of trading room.
    const grow = Math.max(0, Math.min(widest - narrowest, spare)) * (1 - pass / passes);
    const widths = columns.map(() => narrowest + Math.floor(grow / 2) * 2);
    const { routes } = stand(plan, mesh, widths, open, true);
    gutters = routes.gaps.map(({ lanes }) => gutterFor(lanes, lanePitch));
    const total = sum(widths) + sum(gutters) + ends;
    if (!best || total < best.total) best = { widths, gutters, total };
    if (best.total <= wanted || grow === 0) break;
  }
  return best!;
}

/**
 * Takes what is missing from the gutters, each in proportion to what it can spare, so that the map does not
 * scroll for a few pixels. Where they cannot spare that much, it scrolls and they stay as they are.
 */
function squeeze(gutters: readonly number[], lanes: readonly number[], missing: number) {
  const spare = gutters.map((gutter, g) => gutter - turn * 2 - Math.max(0, lanes[g]! - 1) * apart);
  const all = sum(spare);
  if (missing <= 0 || missing > all) return gutters;
  let left = missing;
  return gutters.map((gutter, g) => {
    const share = Math.min(left, spare[g]!, Math.ceil((missing * spare[g]!) / all));
    left -= share;
    return gutter - share;
  });
}

/** On a desktop the columns stand from left to right. */
function layoutWide(plan: Plan): Graph {
  const { options, shape, looks } = plan;
  const mesh = ordered(
    plan,
    "columns",
    shape.columns.map(({ ids }) => ids),
  );
  const folds = closedStages(plan);
  const foldable = mayFold(plan);
  // Fit the open plan once. A fold replaces its own columns with marks, never resizes another card.
  const fit = fitWidths(plan, mesh);
  const widthsFor = () => fit.widths.map((width, c) => {
    const { ids, stage } = shape.columns[c]!;
    return ids.length && folds.has(stage) ? mark : width;
  });
  const gutters = fit.gutters;
  let widths = widthsFor();
  let total = sum(widths) + sum(gutters) + edge * 2;
  while (total > options.width && foldable.length) {
    folds.add(foldable.shift()!);
    widths = widthsFor();
    total = sum(widths) + sum(gutters) + edge * 2;
  }
  // Only the cards as they are now say how many lanes each gutter needs.
  const standing = () => {
    const stood = stand(plan, mesh, widths, folds, false);
    const lanes = stood.routes.gaps.map((gap) => gap.lanes);
    const wished = gutters.map((gutter, g) => Math.max(gutter, gutterFor(lanes[g]!, tightPitch)));
    const missing = sum(widths) + sum(wished) + edge * 2 - options.width;
    const needed = squeeze(wished, lanes, missing);
    return { ...stood, needed, missing, over: needed === wished && missing > 0 };
  };
  let now = standing();
  while (now.over && foldable.length) {
    folds.add(foldable.shift()!);
    widths = widthsFor();
    total = sum(widths) + sum(gutters) + edge * 2;
    now = standing();
  }
  const { text, extent, routes, needed, missing } = now;
  // What the plan leaves free, and no more than is free now.
  const spare = Math.min(options.width - total - reserveFor(needed.length), -missing);
  const extra = needed.length ? Math.floor(Math.max(0, Math.min(40, spare / needed.length))) : 0;
  const left: number[] = [];
  widths.forEach((_, c) =>
    left.push(c ? left[c - 1]! + widths[c - 1]! + needed[c - 1]! + extra : edge),
  );
  const right = (c: number) => left[c]! + widths[c]!;
  const overhang = routeOverhang(routes, extent);
  const top = headHeight + 14 + overhang.before;
  const width = Math.max(options.width, widths.length ? right(widths.length - 1) + edge : 0);
  const height = top + extent + overhang.after + 12;
  const unfinished = shape.columns.findIndex(({ ids }) =>
    ids.some((id) => looks.get(id)!.state !== "done"),
  );
  return {
    ...{ form: "wide", width, height, frames: [] },
    shapeKey: plan.key,
    opensAt: left[Math.max(0, unfinished)] ?? 0,
    lines: drawLines(plan, mesh, routes, {
      ...{ start: (c) => left[c]!, end: right, shift: top, flip: false },
    }),
    cards: mesh.columns.flatMap((column, c) =>
      column.flatMap(({ id, pass, at, size }): Card[] => {
        if (pass) return [];
        const rect = { x: left[c]!, y: at + top, width: widths[c]!, height: size };
        const folded = folds.has(shape.columns[c]!.stage);
        return [{ id, column: c, folded, text: text.get(id)!, ...looks.get(id)!, ...rect }];
      }),
    ),
    bands: bandsOf(plan, folds, (own) => {
      const x = own[0] ? left[own[0]]! - margin : 0;
      const next = left[last(own) + 1];
      const band = (next === undefined ? width : next - margin) - x;
      const start = left[own[0]!]!;
      return {
        rect: { x, y: 0, width: band, height },
        head: { x: start, y: 0, width: right(last(own)) - start, height: headHeight },
      };
    }),
  };
}

/** So many tasks fill a phone several times over, and finished stages fold. */
const long = 24;
const narrowestOnPhone = 84;
const widestOnPhone = 220;

/**
 * On a phone the same graph runs downwards. A column becomes a row, and one with more than two cards becomes
 * several. Which cards share a row, and their order, comes from the plan's shape as well. Where a stage is
 * folded, more marks fit in a row, and they keep the order in which they were read before.
 */
function layoutTall(plan: Plan): Graph {
  const { options, shape, looks, tasks } = plan;
  const { board } = plan.view;
  const folds = closedStages(plan);
  if (tasks.size > long) for (const stage of mayFold(plan)) folds.add(stage);
  const space = options.width - railWidth - edge * 2;
  const spread = shape.columns.flatMap(({ stage, ids }, column) => {
    const rows = Array.from({ length: Math.ceil(ids.length / 2) || 1 }, (_, row) =>
      ids.slice(row * 2, row * 2 + 2));
    return rows.map((some) => ({ stage, column, ids: some }));
  });
  const open = ordered(
    plan,
    "rows",
    spread.map(({ ids }) => ids),
  );
  const inOrder = open.columns.map((row) => row.flatMap(({ id, pass }) => (pass ? [] : [id])));
  const rows = shape.columns.flatMap(({ stage }, column) => {
    const start = spread.findIndex((row) => row.column === column);
    const end = start + Math.max(1, Math.ceil(shape.columns[column]!.ids.length / 2));
    const own = inOrder.slice(start, end);
    const pack = () => {
      // These nets may also need room alongside the marks. Reserve their gaps before packing.
      const passes = new Set(open.columns.slice(start, end).flatMap((row) =>
        row.flatMap((item) => item.pass ? [item.net] : [])));
      const available = space - 9 * passes.size;
      const packed: string[][] = [[]];
      let used = 0;
      for (const id of own.flat()) {
        const width = marksIn(open, id);
        if (used && used + 10 + width > available) {
          packed.push([]);
          used = 0;
        }
        last(packed).push(id);
        used += (used ? 10 : 0) + width;
      }
      return packed;
    };
    const some = folds.has(stage) ? pack() : own;
    return some.map((ids, row) => ({ stage, column, ids, like: open.columns[start + row]! }));
  });
  const isFolded = (row: number) => folds.has(rows[row]!.stage);
  const mesh = folds.size
    ? weave(
        rows.map(({ ids }) => ids),
        shape,
      )
    : open;
  if (folds.size) {
    // What is not folded looks as it did. In a folded row, the lines look for the best place between the marks.
    mesh.columns.forEach((row, r) => {
      const rank = new Map(rows[r]!.like.map(({ net }, at) => [net, at]));
      if (!isFolded(r)) row.sort((a, b) => rank.get(a.net)! - rank.get(b.net)!);
      index(row);
    });
    settleOrder(mesh, ({ pass }, c) => pass && isFolded(c));
  }
  const gapsIn = (row: readonly Item[]) =>
    sum(row.map((item, at) => (at ? gapBetween(row[at - 1]!, item) : 0)));
  const sizes = new Map<string, Sized>();
  const heights = mesh.columns.map((row, r) => {
    const { ids, stage } = rows[r]!;
    if (!ids.length) return Math.max(56, Math.min(240,
      Math.ceil(textWidth(options.measure, board.waves[stage]?.title ?? "", "title")) + 48));
    const share = Math.max(narrowestOnPhone, Math.floor((space - gapsIn(row)) / ids.length / 2) * 2);
    for (const item of row) {
      if (item.pass) continue;
      item.size = isFolded(r) ? marksIn(mesh, item.id) : Math.min(widestOnPhone, share);
      const sized = isFolded(r)
        ? { height: mark, text: [] }
        : sizeOf(plan, item.id, item.size);
      sizes.set(item.id, sized);
    }
    return Math.max(...ids.map((id) => sizes.get(id)!.height));
  });
  // A line-heavy row can scroll rather than shrink unreadably. Its extra width does not size other rows.
  const extent = Math.max(space, ...mesh.columns.map(spanOf));
  placeAcross(mesh, extent);
  const routes = routesOf(mesh);
  const tops: number[] = [];
  heights.forEach((_, r) =>
    tops.push(
      r ? tops[r - 1]! + heights[r - 1]! + gutterFor(routes.gaps[r - 1]!.lanes, lanePitch) : 10,
    ),
  );
  const bottom = (row: number) => tops[row]! + heights[row]!;
  const overhang = routeOverhang(routes, extent);
  const shift = railWidth + edge + overhang.before;
  const width = Math.max(options.width, shift + extent + overhang.after + edge);
  const height = rows.length ? bottom(rows.length - 1) + 12 : 0;
  const unfinished = rows.findIndex(({ ids }) => ids.some((id) => looks.get(id)!.state !== "done"));
  const rowsOf = (column: number) => rows.flatMap((row, r) => (row.column === column ? [r] : []));
  return {
    ...{ form: "tall", width, height },
    shapeKey: plan.key,
    opensAt: tops[Math.max(0, unfinished)] ?? 0,
    lines: drawLines(plan, mesh, routes, {
      start: (r) => tops[r]!,
      end: (r, id) => (id === undefined ? bottom(r) : tops[r]! + sizes.get(id)!.height),
      ...{ shift, flip: true },
    }),
    cards: mesh.columns.flatMap((row, r) =>
      row.flatMap(({ id, pass, at, size }): Card[] => {
        if (pass) return [];
        const sized = sizes.get(id)!;
        const rect = { x: at + shift, y: tops[r]!, width: size, height: sized.height };
        const { column } = rows[r]!;
        return [{ id, column, folded: isFolded(r), text: sized.text, ...looks.get(id)!, ...rect }];
      }),
    ),
    frames: shape.columns.flatMap(({ ids }, column) => {
      const own = rowsOf(column);
      if (own.length < 2) return [];
      const y = tops[own[0]!]! - 5;
      const live = ids.some((id) => looks.get(id)!.state === "working");
      const box = { x: shift - 4, y, width: extent + 8, height: bottom(last(own)) + 5 - y };
      return [{ live, ...box }];
    }),
    bands: bandsOf(plan, folds, (own) => {
      const first = rowsOf(own[0]!)[0]!;
      const next = tops[last(rowsOf(last(own))) + 1];
      const y = first ? tops[first]! - margin : 0;
      const band = (next === undefined ? height : next - margin) - y;
      return {
        rect: { x: 0, y, width, height: band },
        head: { x: 0, y, width: railWidth, height: band },
      };
    }),
  };
}

interface LayoutReceipt {
  readonly key: string;
  readonly measure: Measure;
  readonly graph: Graph;
}
/** Large maps may redraw many times with new states or copy but the same measured geometry. */
const recent: LayoutReceipt[] = [];
const maxLayouts = 4;
function refresh(plan: Plan, { graph }: LayoutReceipt): Graph | undefined {
  const resized = graph.cards.some(({ id, width, height, folded }) => {
    if (folded) return false;
    const measured = sizeOf(plan, id, width).height;
    const needed = graph.form === "wide" ? even(Math.max(measured, roomFor(plan.shape.needs.get(id)!.length))) : measured;
    return needed !== height;
  });
  if (resized) return undefined;
  const cards = graph.cards.map((card) => ({ ...card, ...plan.looks.get(card.id)!,
    text: card.folded ? [] : sizeOf(plan, card.id, card.width).text }));
  const bands = graph.bands.map((band) => ({ ...band, ...bandProgress(plan, band.id) }));
  const lines = graph.lines.map((line) => {
    const kind = kindOf(plan.view, plan.looks, line.from, line.to);
    return kind === line.kind ? line : { ...line, kind };
  });
  const working = cards.filter(({ state }) => state === "working");
  const frames = graph.frames.map((box) => ({ ...box,
    live: working.some(({ y }) => y >= box.y && y < box.y + box.height) }));
  const unfinished = cards.filter(({ state }) => state !== "done");
  const opensAt = unfinished.length ? Math.min(...unfinished.map((card) => graph.form === "wide" ? card.x : card.y))
    : graph.form === "wide" ? (bands[0]?.head.x ?? (cards.length ? edge : 0)) : (bands.length || cards.length ? 10 : 0);
  return { ...graph, cards, lines, bands, frames, opensAt };
}

/** Everything that the map draws, in CSS pixels. The same plan, width and stages always give the same map. */
export function layoutGraph(view: Survey, options: Options): Graph {
  const plan = planOf(view, options);
  const draw = options.width < tallBelow ? layoutTall : layoutWide;
  if (view.board.tasks.length < 48) return draw(plan);
  const key = JSON.stringify([plan.key, options.width, [...plan.finished],
    view.board.tasks.map(({ title }) => title), view.board.waves.map(({ title }) => title)]);
  const at = recent.findIndex((entry) => entry.key === key && entry.measure === options.measure);
  if (at !== -1) {
    const [entry] = recent.splice(at, 1);
    const updated = refresh(plan, entry!);
    if (updated) {
      recent.push(entry!);
      return updated;
    }
  }
  const graph = draw(plan);
  recent.push({ key, measure: options.measure, graph });
  if (recent.length > maxLayouts) recent.shift();
  return graph;
}

/* ---------- focus ---------- */

/** Lit, as always, or faded. */
export type Strength = "lit" | "plain" | "faded";
export interface Focus {
  /** By a card's id. */
  readonly cards: ReadonlyMap<string, Strength>;
  /** By a line's id. */
  readonly lines: ReadonlyMap<string, Strength>;
}

/**
 * What stands out while the person points at a task: what it needs and unlocks. All that it rests on and all
 * that rests on it stays as it is, near and far, and so does whatever needs the person. The rest fades.
 */
export function focusOn(view: Survey, id: string | undefined): Focus {
  const { needs, unlocks } = shapeOf(view.board);
  const known = id !== undefined && needs.has(id);
  const reach = (next: Shape["needs"]) => {
    const seen = new Set(known ? [id] : []);
    // A Set visits the members added while it is being walked.
    for (const one of seen) for (const other of next.get(one)!) seen.add(other);
    return seen;
  };
  const [before, after] = [reach(needs), reach(unlocks)];
  const near = new Set(known ? [id, ...needs.get(id)!, ...unlocks.get(id)!] : []);
  const strength = (lit: boolean, plain: boolean): Strength =>
    !known || (plain && !lit) ? "plain" : lit ? "lit" : "faded";
  return {
    cards: new Map(
      view.board.tasks.map((task) => {
        const stays = before.has(task.id) || after.has(task.id) || view.state(task) === "asks";
        return [task.id, strength(near.has(task.id), stays)];
      }),
    ),
    lines: new Map(
      [...needs].flatMap(([to, from]) =>
        from.map((need) => {
          const stays = before.has(to) || after.has(need);
          return [lineId(need, to), strength(need === id || to === id, stays)] as const;
        }),
      ),
    ),
  };
}
