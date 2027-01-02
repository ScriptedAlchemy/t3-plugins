import { expect, it } from "@rstest/core";
import { survey } from "./board.ts";
import { breakText, focusOn, layoutGraph, type Graph, type Measure } from "./graph.ts";
import { asks, heldBy, isBusy, permissionText, todo } from "./lists.ts";
import type { Action, Board, Task } from "./model.ts";
import { initial } from "./rules.ts";
import * as T from "./testing.ts";

const measure: Measure = (text) => [...text].length * 6.5;
const draw = (board: Board, width: number, stages?: ReadonlyMap<string, boolean>) =>
  layoutGraph(survey(board, T.noon), { width, measure, ...(stages && { stages }) });
const task = (id: string, needs: readonly string[] = [], waveId = "one"): Task => ({
  id, needs, waveId, title: `Do ${id}`, brief: "Build it.", owner: "Ada", attempt: 0,
  progress: { is: "todo" },
});
const boardOf = (tasks: readonly Task[], stages = ["one"]): Board => ({
  ...initial, tasks, waves: stages.map((id) => ({ id, title: id })),
});
const order = (graph: Graph) => [...graph.cards]
  .sort((a, b) => graph.form === "wide" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x)
  .map(({ id, column }) => [id, column]);
const ids = (tasks: readonly Task[]) => tasks.map(({ id }) => id);
const lineIds = ({ lines }: Graph) => lines.map(({ id }) => id).sort();
const points = (path: string) => [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)]
  .map(([, x, y]) => [Number(x), Number(y)] as const);

function geometry(board: Board, graph: Graph) {
  expect(graph.cards.map(({ id }) => id).sort()).toEqual(ids(board.tasks).sort());
  expect(lineIds(graph)).toEqual(board.tasks.flatMap(({ id, needs }) =>
    [...new Set(needs.filter((need) => board.tasks.some((one) => one.id === need)))]
      .map((need) => `${need} ${id}`)).sort());
  for (const { x, y, width, height } of graph.cards) {
    expect(x >= 0 && y >= 0 && width > 0 && height > 0 &&
      x + width <= graph.width && y + height <= graph.height).toBe(true);
  }
  const cards = new Map(graph.cards.map((card) => [card.id, card]));
  for (const line of graph.lines) {
    const a = cards.get(line.from)!;
    const b = cards.get(line.to)!;
    const [start] = points(line.path);
    const [, tip] = points(line.tip);
    expect(start && tip).toBeDefined();
    expect(graph.form === "wide"
      ? start![0] === a.x + a.width && tip![0] === b.x &&
        start![1] > a.y && start![1] < a.y + a.height && tip![1] > b.y && tip![1] < b.y + b.height
      : start![1] === a.y + a.height && tip![1] === b.y &&
        start![0] > a.x && start![0] < a.x + a.width && tip![0] > b.x && tip![0] < b.x + b.width,
    ).toBe(true);
    for (const [x, y] of [...points(line.path), ...points(line.tip)]) {
      expect(x >= 0 && y >= 0 && x <= graph.width && y <= graph.height).toBe(true);
    }
  }
}

it("keeps case and punctuation distinct and draws long dependencies past an empty stage", () => {
  const board = boardOf([
    task("A"), task("a"), task("a-b", ["A"], "middle"),
    task("a_b", ["A", "a", "a-b"], "last"),
  ], ["one", "empty", "middle", "last"]);
  for (const width of [240, 320, 639, 640, 641, 900, 1440, 3840]) {
    const graph = draw(board, width);
    expect(graph.form).toBe(width < 640 ? "tall" : "wide");
    expect(graph.width).toBeGreaterThanOrEqual(width);
    geometry(board, graph);
    expect(graph.bands.map(({ id }) => id)).toEqual(["one", "empty", "middle", "last"]);
    const empty = graph.bands[1]!;
    expect(empty).toMatchObject({ id: "empty", title: "empty", total: 0, done: 0, bar: [] });
    expect(empty.head.width > 0 && empty.head.height > 0).toBe(true);
  }
  for (const [low, high] of [[639, 640], [640, 641]] as const) {
    const before = draw(board, low);
    draw(board, high);
    expect(draw(structuredClone(board), low)).toEqual(before);
  }
});

it("anchors a single task and still opens a plan when all its tasks are done", () => {
  const planning = T.as(T.lead, initial, T.wave("one"), T.task("only"));
  expect(planning).toMatchObject({ planning: true });
  expect(planning.going).toBeUndefined();
  expect(survey(planning, T.noon).phase).toBe("planning");
  const done = T.as(T.lead, T.as(T.you, T.ended(T.as(T.lead, planning, T.complete)), T.go()),
    ...T.finish("only"));
  for (const board of [planning, done]) for (const width of [240, 3840]) {
    const graph = draw(board, width);
    geometry(board, graph);
    expect(graph.opensAt).toBe(graph.form === "wide" ? graph.cards[0]!.x : graph.cards[0]!.y);
    expect(graph.bands[0]).toMatchObject({ total: 1, done: board === done ? 1 : 0 });
  }
});

it("keeps 32 outgoing and incoming arrows and a 30-task chain in one stage", () => {
  const spokes = Array.from({ length: 32 }, (_, i) => task(`leaf-${i}`, ["root"]));
  const dense = boardOf([task("root"), ...spokes, task("join", ids(spokes))]);
  const chain = boardOf(Array.from({ length: 30 }, (_, i) =>
    task(`chain-${i}`, i ? [`chain-${i - 1}`] : [])));
  for (const board of [dense, chain]) for (const width of [240, 1440]) {
    const graph = draw(board, width);
    geometry(board, graph);
    expect(graph.bands).toHaveLength(1);
    expect(survey(board, T.noon).chain.length).toBe(board === chain ? 30 : 3);
    if (board === dense) {
      const entries = graph.lines.filter(({ to }) => to === "join")
        .map(({ tip }) => points(tip)[1]![graph.form === "wide" ? 1 : 0]);
      expect(new Set(entries).size).toBe(32);
    }
  }
});

it("lays out 300 independent tasks and retains their order when all marks are folded", () => {
  const tasks = Array.from({ length: 300 }, (_, i) => task(`t-${i}`));
  const planning = boardOf(tasks);
  const done = boardOf(tasks.map((one) => ({ ...one, attempt: 1,
    progress: { is: "done", receipt: one.id, evidence: "Done." } })));
  for (const width of [390, 1440]) {
    const open = draw(planning, width);
    const folded = draw(done, width, new Map([["one", false]]));
    geometry(planning, open);
    geometry(done, folded);
    expect(order(folded)).toEqual(order(open));
    expect(folded.bands[0]).toMatchObject({ folded: true, done: 300, total: 300 });
  }
});

it("rejects dangling needs at write time, and draws known needs in a malformed saved board", () => {
  const plan = T.as(T.lead, initial, T.wave("one"), T.task("root"), T.task("end", "one", ["root"]));
  expect(T.refusal(plan, T.lead, T.task("end", "one", ["missing"]))).toMatch(/There is no task missing/);
  expect(T.refusal(plan, T.lead, { type: "drop", taskId: "root", reason: "Old" })).toMatch(/end needs root/);
  const damaged = { ...plan, tasks: plan.tasks.map((one) => one.id === "end" ?
    { ...one, needs: ["missing", "root", "root"] } : one) };
  for (const width of [390, 1440]) geometry(damaged, draw(damaged, width));
});

it("keeps focus connected through folded marks and lights an isolated selection", () => {
  const board = boardOf([task("a"), task("b", ["a"], "other"), task("isolated", [], "other")], ["one", "other"]);
  const graph = draw(board, 390, new Map([["one", false]]));
  expect(graph.cards.find(({ id }) => id === "a")?.folded).toBe(true);
  const view = survey(board, T.noon);
  expect([...focusOn(view, "b").cards]).toEqual([["a", "lit"], ["b", "lit"], ["isolated", "faded"]]);
  expect([...focusOn(view, "b").lines]).toEqual([["a b", "lit"]]);
  expect([...focusOn(view, "isolated").cards]).toEqual([["a", "faded"], ["b", "faded"], ["isolated", "lit"]]);
  expect(focusOn(view, "missing")).toEqual(focusOn(view, undefined));
});

it("keeps order through pause, multiple questions, ended workers, approval checks and repeat returns", () => {
  let board = T.as(T.lead, initial, T.wave("one"), T.task("a"), T.task("b"),
    T.task("last", "one", ["a"]), T.task("permission", "one", [], { outside: "Post a note" }));
  board = T.as(T.you, T.ended(T.as(T.lead, board, T.complete)), T.go());
  const states = [board];
  const act = (actor: string | undefined, ...actions: Action[]) => {
    board = T.as(actor, board, ...actions);
    states.push(board);
  };
  act(T.you, { type: "pause", paused: true });
  expect(survey(board, T.noon).brief(T.get(board, "b"))).toBe("new work is paused");
  act(T.you, { type: "pause", paused: false });
  expect(survey(board, T.noon).brief(T.get(board, "permission"))).toBe("needs your permission");
  act(T.lead, ...T.launch("a"), ...T.launch("b"), T.ask("permission", permissionText("Post a note")), T.ask("a"));
  let view = survey(board, T.noon);
  expect(ids(view.questions)).toEqual(["a", "permission"]);
  expect(view.questions).toEqual(asks(board, T.noon).flatMap((ask) => ask.is === "question" ? [ask.task] : []));
  expect(ids(view.held(T.get(board, "a")))).toEqual(["last"]);
  expect(view.held(T.get(board, "a"))).toEqual(heldBy(board, T.get(board, "a")));
  expect(ids(view.busy)).toContain("a");
  expect(view.state(T.get(board, "a"))).toBe("asks");
  act(T.lead, T.answered("a"));
  board = T.ended(board, T.worker("a"));
  states.push(board);
  view = survey(board, T.noon);
  expect(view.brief(T.get(board, "a"))).toBe("finished, to be checked");
  expect(view.checking(T.get(board, "a"))).toBe(false);
  expect(todo(board, T.noon)).toContainEqual({ do: "report", taskId: "a", attempt: 1 });
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt !== 1) act(T.lead, ...T.launch("a", attempt));
    act(T.lead, T.report("a", attempt));
    expect(survey(board, T.noon).checking(T.get(board, "a"))).toBe(true);
    act(T.you, T.redo("a", attempt));
  }
  const card = draw(board, 1440).cards.find(({ id }) => id === "a")!;
  expect(card.text.find(({ role }) => role === "note")?.lines.join(" ")).toContain("Came back 3 times");
  for (const current of states) {
    expect(survey(current, T.noon).busy).toEqual(current.tasks.filter(isBusy));
    for (const width of [240, 1440]) expect(order(draw(current, width))).toEqual(order(draw(states[0]!, width)));
  }
});

it("keeps long and multilingual labels in bounded line counts with a fractional measurer", () => {
  const words = ["X".repeat(128), "漢字仮名交じり文".repeat(10), "🙂".repeat(64),
    "שלום עולם مرحباً بالعالم", "Cafe\u0301 mañana".repeat(4)];
  for (const text of words) {
    const shown = breakText(text, "title", 80, 4, measure);
    expect(shown.lines.length).toBeGreaterThan(0);
    expect(shown.lines.length).toBeLessThanOrEqual(4);
    expect(shown.lines.every((line) => measure(line, "title") <= 80)).toBe(true);
    if (shown.cut) expect(shown.lines.at(-1)?.endsWith("…")).toBe(true);
    expect(breakText(text, "title", 80, 4, () => 0)).toEqual({ lines: [text], cut: false });
  }
  const question = "Which name? ".repeat(170) + "12345678";
  expect(question.length).toBe(2048);
  const board = T.as(T.lead, initial, T.wave("one"), T.task("a"), T.ask("a", question));
  for (const width of [240, 1440]) {
    const graph = draw(board, width);
    geometry(board, graph);
    expect(graph.cards[0]?.text.find(({ role }) => role === "question"))
      .toMatchObject({ cut: true, lines: expect.arrayContaining([expect.stringMatching(/…$/)]) });
  }
});

it("returns identical layouts after other shapes and after eviction, but never reuses a changed edge set", () => {
  const board = boardOf([task("a"), task("b"), task("end", ["a"])]);
  const alternate = boardOf([task("a"), task("b"), task("end", ["b"])]);
  for (const width of [390, 1440]) {
    const first = draw(board, width);
    const different = draw(alternate, width);
    expect(lineIds(different)).toEqual(["b end"]);
    expect(different.shapeKey).not.toBe(first.shapeKey);
    for (let i = 0; i < 10; i++) draw(boardOf([task(`evict-${width}-${i}`)]), width);
    expect(draw(structuredClone(board), width)).toEqual(first);
    expect(draw(alternate, width)).toEqual(different);
  }
});


it("evicts measured geometry rather than retaining every previously drawn plan", () => {
  const sample = (prefix: string) => boardOf(Array.from({ length: 48 }, (_, i) =>
    task(`${prefix}-${i}`, i ? [`${prefix}-${i - 1}`] : [])));
  const board = sample("first");
  const first = draw(board, 1440);
  expect(draw(board, 1440).lines[0]).toBe(first.lines[0]);
  for (let i = 0; i < 8; i++) draw(sample(`evict-${i}`), 1440);
  const rebuilt = draw(board, 1440);
  expect(rebuilt.lines[0]).not.toBe(first.lines[0]);
  expect(rebuilt).toEqual(first);
});

it("reserves the correct status height on both sides of a scheduled start", () => {
  const written = T.as(T.lead, initial, T.wave("one"), T.task("a"), T.task("b"), T.complete);
  const at = T.after(1);
  const scheduled = T.as(T.you, T.ended(written), { type: "schedule", at });
  const measure: Measure = (text, font) => [...text].length * (font === "title" ? 6.5 : 5.8);
  const before = layoutGraph(survey(scheduled, T.noon), { width: 252, measure });
  const due = layoutGraph(survey(scheduled, at), { width: 252, measure });
  const status = (graph: Graph) => graph.cards[0]?.text.find(({ role }) => role === "status")?.lines;
  expect(status(before)).toEqual(["Starts", "later"]);
  expect(status(due)).toEqual(["Starts next"]);
  const rectangles = ({ cards }: Graph) => cards.map(({ id, x, y, width, height }) => [id, x, y, width, height]);
  expect(rectangles(due)).toEqual(rectangles(before));
  expect(due.height).toBe(before.height);
});

it("packs folded marks without widening the phone or resizing another stage", () => {
  const board = boardOf([
    task("other"), ...Array.from({ length: 7 }, (_, i) => task(`mark-${i}`, [], "marks")),
  ], ["one", "marks"]);
  for (const width of [240, 641]) {
    const open = draw(board, width);
    const shut = draw(board, width, new Map([["marks", false]]));
    const size = ({ cards }: Graph) => cards.filter(({ id }) => id === "other").map(({ width, height }) => [width, height]);
    expect(shut.width).toBe(width);
    expect(size(shut)).toEqual(size(open));
    if (shut.form === "tall")
      expect(new Set(shut.cards.filter(({ folded }) => folded).map(({ y }) => y)).size).toBe(2);
  }
});

it("keeps authored question text, casing, spacing and line breaks", () => {
  const text = "iPhone  or Android?\n`caseSensitive`";
  const board = T.as(T.lead, initial, T.wave("one"), T.task("a"), T.ask("a", text));
  expect(draw(board, 1440).cards[0]?.text.find(({ role }) => role === "question"))
    .toMatchObject({ lines: ["iPhone  or Android?", "`caseSensitive`"], cut: false });
});

it("never splits a title or cut marker inside a grapheme", () => {
  for (const cluster of ["a\u0301", "👩‍🔧", "🇨🇦", "👍🏽"]) {
    const title = "x".repeat(10) + cluster;
    const phone = boardOf([{ ...task("a"), title }, task("b")]);
    const card = draw(phone, 240).cards.find(({ id }) => id === "a");
    expect(card?.text[0]?.lines).toEqual(["x".repeat(10), cluster]);
    const cut = breakText(`${cluster} z`, "title", measure(cluster + "…", "title"), 1, measure);
    expect(cut).toEqual({ lines: [cluster + "…"], cut: true });
  }
});

it("estimates unusable measurements and flags text that physically cannot fit", () => {
  for (const invalid of [NaN, Infinity, -1])
    expect(breakText("ABCD", "title", 40, 4, () => invalid)).toEqual({ lines: ["ABCD"], cut: false });
  expect(breakText("no room", "title", 80, 4, () => 1e9)).toEqual({ lines: [], cut: true });
  expect(breakText("X", "title", 5, 4, (text) => text === "…" ? 4 : 8)).toEqual({ lines: ["…"], cut: true });
});

it("separates the arrowhead bases of three or 32 dependencies into one folded mark", () => {
  for (const width of [390, 1440]) for (const count of [3, 32]) {
    const roots = Array.from({ length: count }, (_, i) => task(`r${i}`));
    const board = boardOf([...roots, task("join", ids(roots), "sink")], ["one", "sink"]);
    const graph = draw(board, width, new Map([["sink", false]]));
    const cross = graph.form === "wide" ? 1 : 0;
    const tips = graph.lines.map(({ tip }) => points(tip)).map(([a, , b]) => [a![cross], b![cross]] as const)
      .sort((a, b) => a[0] - b[0]);
    expect(tips).toHaveLength(count);
    for (const [i, [low, high]] of tips.entries()) {
      expect(high).toBeGreaterThan(low);
      if (i) expect(low).toBeGreaterThan(tips[i - 1]![1]);
    }
  }
});

it("redraws a dense 300-task DAG without rebuilding the same-height wire paths", () => {
  const spine = Array.from({ length: 150 }, (_, i) => task(`s${i}`, i ? [`s${i - 1}`] : []));
  const tips = Array.from({ length: 150 }, (_, i) => task(`u${i}`, Array.from({ length: 32 }, (_, j) => `s${(i + j) % 150}`)));
  const board = boardOf([...spine, ...tips]);
  for (const width of [1440, 390]) {
    const start = performance.now();
    const first = draw(board, width);
    expect(performance.now() - start).toBeLessThan(1200); // Headroom for busy fleet builders.
    expect(first.lines).toHaveLength(4949);
    const repeats = Array.from({ length: 3 }, () => {
      const since = performance.now();
      const again = draw(structuredClone(board), width);
      const elapsed = performance.now() - since;
      expect(again).toEqual(first);
      expect(again.lines[0]).toBe(first.lines[0]);
      return elapsed;
    });
    expect(Math.min(...repeats)).toBeLessThan(250);
  }
});
