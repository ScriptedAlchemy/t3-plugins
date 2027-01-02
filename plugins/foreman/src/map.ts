import type { Survey } from "./board.ts";
import {
  focusOn,
  type Focus,
  type Font,
  type Graph,
  type Measure,
  type Rect,
  type Strength,
} from "./graph.ts";
import type { Task } from "./model.ts";

/*
 * What the map does with a layout: what stands out, in which order lines are painted, where the arrow keys
 * lead and how far it scrolls. Nothing here changes where a card is.
 */

/** Remembers how wide each text is, because the layout asks for the same ones again and again. */
export function remember(measure: Measure, most = 20_000): Measure {
  const known = { title: new Map<string, number>(), small: new Map<string, number>() };
  return (text: string, font: Font) => {
    const widths = known[font];
    let width = widths.get(text);
    if (width === undefined) {
      if (widths.size >= most) widths.clear();
      widths.set(text, (width = measure(text, font)));
    }
    return width;
  };
}

const ranks: readonly Strength[] = ["faded", "plain", "lit"];
const stronger = (a: Strength | undefined, b: Strength): Strength =>
  a && ranks.indexOf(a) > ranks.indexOf(b) ? a : b;

export interface Attention {
  readonly selected?: string | undefined;
  /** Under the mouse, or reached with the keys. */
  readonly pointed?: string | undefined;
  /** What the person looks for. Everything else fades. */
  readonly finds?: ((task: Task) => boolean) | undefined;
}
/**
 * How strongly each card and line shows. The selected task and the one pointed at both light what they need
 * and unlock. Of the rest, a search leaves only what it finds. What needs the person never fades.
 */
export function lights(view: Survey, { selected, pointed, finds }: Attention): Focus {
  const { tasks } = view.board;
  const some = tasks.filter(({ id }) => id === selected || id === pointed);
  const [first, ...more] = some.length
    ? some.map(({ id }) => focusOn(view, id))
    : [focusOn(view, undefined)];
  const join = (key: keyof Focus) =>
    new Map(
      [...first![key]].map(([id, one]) => [
        id,
        more.reduce((at, other) => stronger(other[key].get(id), at), one),
      ]),
    );
  const [cards, lines] = [join("cards"), join("lines")];
  if (!finds) return { cards, lines };
  const found = new Set(tasks.filter(finds).map(({ id }) => id));
  for (const task of tasks)
    if (cards.get(task.id) !== "lit")
      cards.set(task.id, found.has(task.id) || view.state(task) === "asks" ? "plain" : "faded");
  for (const { id, needs } of tasks)
    for (const need of needs) {
      const line = `${need} ${id}`;
      if (lines.has(line) && lines.get(line) !== "lit")
        lines.set(line, found.has(id) && found.has(need) ? "plain" : "faded");
    }
  return { cards, lines };
}

type Lines = Graph["lines"];
export interface Stroke {
  readonly key: string;
  readonly kind: Lines[number]["kind"];
  readonly path: string;
  readonly tips: string;
}
export interface Net {
  readonly key: string;
  readonly strength: Strength;
  /** Everything in it, to clear a thin gap where it crosses what was painted before. */
  readonly path: string;
  readonly strokes: readonly Stroke[];
}
const order: readonly Lines[number]["kind"][] = ["done", "waits", "asks", "chain"];
/**
 * The lines in the order to paint them: faded ones first, those in focus last, and the longest chain over
 * the rest. All that leave one task in one style are one path, so that their shared trunk is painted once.
 */
export function nets(lines: Lines, strengths: Focus["lines"]): readonly Net[] {
  const strength = (line: Lines[number]) => strengths.get(line.id) ?? "plain";
  const groups = Map.groupBy(lines, (line) => `${strength(line)} ${line.from}`);
  const rank = (line: Lines[number]) => order.indexOf(line.kind);
  const top = (own: Lines) => Math.max(...own.map(rank));
  const all = (own: Lines, what: "path" | "tip" | "id") => own.map((line) => line[what]).join(" ");
  return [...groups.values()]
    .sort(
      (a, b) =>
        ranks.indexOf(strength(a[0]!)) - ranks.indexOf(strength(b[0]!)) || top(a) - top(b),
    )
    .map((own) => ({
      // A net that holds other lines than before is another one. It must not bend into the new shape.
      ...{ key: `${strength(own[0]!)} ${all(own, "id")}`, strength: strength(own[0]!) },
      path: all(own, "path"),
      strokes: order.flatMap((kind): Stroke[] => {
        const some = own.filter((line) => line.kind === kind);
        return some.length
          ? [{ key: all(some, "id"), kind, path: all(some, "path"), tips: all(some, "tip") }]
          : [];
      }),
    }));
}

export type Direction = "left" | "right" | "up" | "down";
/** The nearest card that way, as in T3's Environments map: being off to a side counts twice. */
export function nextCard(
  cards: readonly (Rect & { readonly id: string })[],
  from: string,
  direction: Direction,
): string | undefined {
  const middle = ({ x, y, width, height }: Rect) => [x + width / 2, y + height / 2] as const;
  const start = cards.find(({ id }) => id === from);
  if (!start) return undefined;
  const level = direction === "left" || direction === "right";
  const sign = direction === "left" || direction === "up" ? -1 : 1;
  const [x, y] = middle(start);
  let best: { readonly id: string; readonly score: number } | undefined;
  for (const card of cards) {
    const [dx, dy] = [middle(card)[0] - x, middle(card)[1] - y];
    const along = sign * (level ? dx : dy);
    if (along < 1) continue;
    const score = along + Math.abs(level ? dy : dx) * 2;
    if (!best || score < best.score) best = { id: card.id, score };
  }
  return best?.id;
}

/** How far to scroll so that `start` to `end` shows with some room around it. What shows stays where it is. */
export function reveal(
  at: { readonly scroll: number; readonly size: number; readonly covered?: number },
  start: number,
  end: number,
  room = 24,
) {
  const { scroll, covered = 0 } = at;
  const free = at.size - covered;
  const around = Math.max(0, Math.min(room, (free - (end - start)) / 2));
  if (start < scroll + covered || end - start > free) return Math.max(0, start - around - covered);
  return end > scroll + at.size ? end + around - at.size : scroll;
}

const zooms = [0.4, 0.5, 0.65, 0.8, 1, 1.25, 1.5];
/** The next step in or out, from wherever the last fit left the map. Undefined at the end. */
export const zoomed = (zoom: number, way: 1 | -1) =>
  way > 0
    ? zooms.find((step) => step > zoom + 0.01)
    : zooms.findLast((step) => step < zoom - 0.01);
/** All of the map at once, as far as it stays readable, and never larger than it was laid out. */
export const fitted = (graph: Pick<Graph, "width" | "height">, width: number, height: number) =>
  Math.max(zooms[0]!, Math.min(1, width / graph.width, height / Math.max(1, graph.height)));
