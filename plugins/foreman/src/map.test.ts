import { describe, expect, it } from "@rstest/core";
import { survey } from "./board.ts";
import { board16, board48, fixed } from "./examples.ts";
import { focusOn, layoutGraph, type Font } from "./graph.ts";
import {
  fitted,
  opening,
  lights,
  nets,
  nextCard,
  remember,
  reveal,
  stageWords,
  zoomed,
} from "./map.ts";
import { noon } from "./testing.ts";

const view = survey(board16, noon);
const graph = layoutGraph(view, { width: 1440, measure: fixed });
const some = (map: ReadonlyMap<string, string>, strength: string) =>
  [...map].filter(([, one]) => one === strength).map(([id]) => id);

describe("the measurer", () => {
  it("measures each text once for each size, and does not grow for ever", () => {
    const asked: string[] = [];
    const measure = remember((text: string, font: Font) => {
      asked.push(`${font} ${text}`);
      return text.length * (font === "title" ? 2 : 1);
    }, 2);
    expect([measure("ab", "title"), measure("ab", "small"), measure("ab", "title")]).toEqual([
      ...[4, 2, 4],
    ]);
    expect(asked).toEqual(["title ab", "small ab"]);
    for (const text of ["b", "c", "ab"]) measure(text, "title");
    expect(asked.slice(2)).toEqual(["title b", "title c", "title ab"]);
    // An empty text is zero wide, and that is an answer too.
    const before = asked.length;
    for (const _ of [1, 2]) expect(measure("", "small")).toBe(0);
    expect(asked).toHaveLength(before + 1);
  });
});

describe("what stands out", () => {
  it("is what the focus says while nobody searches", () => {
    expect(lights(view, { selected: "staging" })).toEqual(focusOn(view, "staging"));
    expect(lights(view, { pointed: "staging" })).toEqual(focusOn(view, "staging"));
    expect(lights(view, {})).toEqual(focusOn(view, undefined));
    // A task that was dropped while it was selected fades nothing.
    expect(lights(view, { selected: "gone" })).toEqual(focusOn(view, undefined));
    expect(lights(view, { selected: "staging", pointed: "gone" })).toEqual(
      focusOn(view, "staging"),
    );
  });
  it("is about the task under the mouse, and about the selected one again once the mouse has left", () => {
    expect(lights(view, { selected: "staging", pointed: "runbook" })).toEqual(
      focusOn(view, "runbook"),
    );
    expect(lights(view, { selected: "staging", pointed: undefined })).toEqual(
      focusOn(view, "staging"),
    );
  });
  it("is what a search finds, with what needs the person and what the selection lights", () => {
    const finds = ({ id }: { readonly id: string }) => id === "schema" || id === "migration";
    const { cards, lines } = lights(view, { finds });
    expect(some(cards, "plain")).toEqual(["schema", "migration", "window"]);
    expect(some(cards, "faded")).toHaveLength(13);
    expect(some(lines, "plain")).toEqual(["schema migration"]);
    const lit = some(lights(view, { finds, selected: "staging" }).cards, "lit");
    expect(lit).toEqual(some(focusOn(view, "staging").cards, "lit"));
    const none = lights(view, { finds: () => false }).cards;
    expect(some(none, "plain")).toEqual(["window"]);
  });
});

describe("the lines", () => {
  it("are painted faded first and lit last, each exactly once", () => {
    const { lines } = lights(view, { selected: "staging" });
    const painted = nets(graph.lines, lines);
    const ranks = painted.map(({ strength }) => ["faded", "plain", "lit"].indexOf(strength));
    expect(ranks).toEqual([...ranks].sort());
    expect(new Set(ranks).size).toBe(3);
    const ids = painted.flatMap(({ strokes }) => strokes.map(({ key }) => key));
    const count = (text: string) => text.split("M").length - 1;
    expect(painted.reduce((sum, { path }) => sum + count(path), 0)).toBe(graph.lines.length);
    expect(new Set(painted.map(({ key }) => key)).size).toBe(painted.length);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("put the longest chain over the rest, and one path where a task's lines look the same", () => {
    const painted = nets(graph.lines, lights(view, {}).lines);
    expect(painted.at(-1)!.strokes.at(-1)!.kind).toBe("chain");
    const own = painted.filter(({ key }) => key.startsWith("plain gates "));
    expect(own).toHaveLength(1);
    const tasks = board16.tasks.filter(({ needs }) => needs.includes("gates"));
    expect(own[0]!.strokes.reduce((sum, { tips }) => sum + tips.split("Z").length - 1, 0)).toBe(
      tasks.length,
    );
  });
});

it("says how far a stage is, and that one has no tasks yet", () => {
  const some = { done: 2, total: 5 };
  expect([stageWords(some), stageWords(some, true)]).toEqual(["2 of 5 done", "2 of 5"]);
  const none = { done: 0, total: 0 };
  expect([stageWords(none), stageWords(none, true)]).toEqual(["0 tasks", "0 tasks"]);
});

describe("the arrow keys", () => {
  const at = (id: string, x: number, y: number) => ({ id, x, y, width: 10, height: 10 });
  const cards = [at("a", 0, 0), at("b", 50, 5), at("c", 20, 60), at("d", 0, 30)];
  it("lead to the nearest card that way, and nowhere past the last", () => {
    expect(nextCard(cards, "a", "right")).toBe("b");
    expect(nextCard(cards, "a", "down")).toBe("d");
    expect(nextCard(cards, "b", "left")).toBe("a");
    expect(nextCard(cards, "a", "left")).toBeUndefined();
    expect(nextCard(cards, "a", "up")).toBeUndefined();
    expect(nextCard(cards, "gone", "up")).toBeUndefined();
  });
  it("lead on from every card of a plan, and only the way they point", () => {
    for (const board of [board16, board48])
      for (const width of [1440, 390]) {
        const { cards: all } = layoutGraph(survey(board, noon), { width, measure: fixed });
        const middle = (id: string) => {
          const { x, y, width: w, height: h } = all.find((card) => card.id === id)!;
          return { x: x + w / 2, y: y + h / 2 };
        };
        for (const { id } of all) {
          const from = middle(id);
          const [left, right, up, down] = (["left", "right", "up", "down"] as const).map((way) => {
            const next = nextCard(all, id, way);
            return next === undefined ? undefined : middle(next);
          });
          expect([left, right, up, down].some(Boolean)).toBe(true);
          if (left) expect(left.x).toBeLessThan(from.x);
          if (right) expect(right.x).toBeGreaterThan(from.x);
          if (up) expect(up.y).toBeLessThan(from.y);
          if (down) expect(down.y).toBeGreaterThan(from.y);
        }
      }
  });
});

describe("scrolling and size", () => {
  it("scrolls no further than a card needs, and not at all when it shows", () => {
    const view = { scroll: 100, size: 200 };
    expect(reveal(view, 120, 180)).toBe(100);
    expect(reveal(view, 90, 150)).toBe(66);
    expect(reveal(view, 280, 340)).toBe(164);
    expect(reveal(view, 5, 40)).toBe(0);
    // The stage's heading lies over the first 50 px.
    expect(reveal({ ...view, covered: 50 }, 120, 180)).toBe(46);
    // What is larger than the view shows its start.
    expect(reveal(view, 300, 900)).toBe(300);
  });
  it("steps from wherever a fit left the map, and ends", () => {
    expect([zoomed(1, 1), zoomed(1, -1), zoomed(0.73, 1), zoomed(0.73, -1)]).toEqual([
      ...[1.25, 0.8, 0.8, 0.65],
    ]);
    expect([zoomed(1.5, 1), zoomed(0.4, -1)]).toEqual([undefined, undefined]);
  });
  /** A map that is the same at every size. */
  const fixed = (width: number, height: number) => () => ({ width, height });
  /** A map that fills the room it is laid out for, and is lower the wider its cards are. */
  const flexible = (zoom: number) => ({ width: 1000 / zoom, height: 700 * zoom });
  it("fits the whole plan, never enlarged and never too small to read", () => {
    expect(fitted(fixed(1000, 500), 1000, 600)).toBe(1);
    expect(fitted(fixed(2000, 500), 1000, 600)).toBe(0.5);
    expect(fitted(fixed(1000, 1000), 1000, 600)).toBe(0.5);
    expect(fitted(fixed(9000, 500), 1000, 600)).toBe(0.4);
  });
  it("lays the map out for the room a smaller size gives it", () => {
    // Shrunk as drawn, 700 px would need 0.8. Laid out again it is lower, and 0.9 is enough.
    expect(fitted(fixed(1000, 700), 1000, 600)).toBe(0.8);
    expect(fitted(flexible, 1000, 600)).toBe(0.9);
  });
  it("opens on as much of the plan as stays easy to read", () => {
    expect(opening(fixed(1000, 500), 1000, 600)).toBe(1);
    expect(opening(flexible, 1000, 600)).toBe(0.9);
    expect(opening(fixed(1000, 740), 1000, 600)).toBe(0.8);
    expect(opening(fixed(1000, 790), 1000, 600)).toBe(0.75);
    // Too tall at any size that reads well: as much of it as that allows.
    expect(opening(fixed(1000, 1000), 1000, 600)).toBe(0.75);
    // Too wide as well: full size, since it is scrolled both ways anyway.
    expect(opening(fixed(2000, 500), 1000, 600)).toBe(1);
    expect(opening(fixed(2000, 2000), 1000, 600)).toBe(1);
  });
});
