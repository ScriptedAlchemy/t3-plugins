import { expect, test } from "@rstest/core";

import { arrange, type Item, type View } from "./arrange.ts";
import { labelsFor } from "./labels.ts";
import { HOST_KEY, MAX_THREADS, readView, saveView } from "./savedView.ts";

const pullRequest = (number: number, title: string, state: Item["state"], repository = "demo/app") =>
  ({
    id: `github.com/${repository}#${number}`,
    kind: "pull-request",
    title,
    displayKey: `#${number}`,
    repository,
    url: `https://github.com/${repository}/pull/${number}`,
    ...(state && { state }),
  }) satisfies Item;
const items: Item[] = [
  pullRequest(2, "Add the import screen", "open"),
  pullRequest(12, "Revise the documentation", "draft"),
  pullRequest(14, "Publish the release", "merged", "demo/zebra"),
  pullRequest(9, "Not read yet", undefined),
  { id: "i42", kind: "issue", title: "Café setup", displayKey: "#42", repository: "demo/app" },
  { id: "e7", kind: "issue", title: "Import", displayKey: "ENG-7", repository: "Engineering" },
];
const view: View = { query: "", sort: "panel", hiddenStatuses: new Set() };
const shown = (change: Partial<View>) => {
  const { arrangement } = arrange(items, { ...view, ...change });
  return items.filter(({ id }) => !arrangement.hiddenIds?.includes(id)).map((item) => item.displayKey);
};

test.each([
  ["", ["#2", "#12", "#14", "#9", "#42", "ENG-7"]],
  ["cafe", ["#42"]],
  ["IMPORT", ["#2", "ENG-7"]],
  ["1", ["#12", "#14"]],
  ["PR #12", ["#12"]],
  ["pr12", ["#12"]],
  ["#42", ["#42"]],
  ["4", []],
  ["eng-7", ["ENG-7"]],
  ["demo/zebra#14", ["#14"]],
  ["https://github.com/demo/app/pull/2", ["#2"]],
])("searching %j finds %j", (query, expected) => {
  expect(shown({ query })).toEqual(expected);
});

test("hides pull requests by status, never one whose status is unknown or an issue", () => {
  expect(shown({ hiddenStatuses: new Set(["draft", "open", "merged", "closed"]) })).toEqual([
    "#9",
    "#42",
    "ENG-7",
  ]);
});

test("orders by title or repository, and leaves the panel's own order alone", () => {
  expect(arrange(items, view).arrangement.orderedIds).toBeUndefined();
  const ordered = (sort: View["sort"]) =>
    arrange(items, { ...view, sort }).arrangement.orderedIds?.map(
      (id) => items.find((item) => item.id === id)?.displayKey,
    );
  expect(ordered("title")).toEqual(["#2", "#42", "ENG-7", "#9", "#14", "#12"]);
  expect(ordered("repository")).toEqual(["#2", "#12", "#9", "#42", "#14", "ENG-7"]);
});

const storeOf = (...entries: [string, string][]) => {
  const values = new Map(entries);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

test("each thread keeps its own search, order and filters", () => {
  const store = storeOf();
  saveView(store, "one", { query: "docs" });
  saveView(store, "one", { hiddenStatuses: new Set(["merged"]) });
  saveView(store, "one", { sort: "title" });
  saveView(store, "two", { query: "release" });
  const one = { query: "docs", hiddenStatuses: new Set(["merged"]), sort: "title" };
  expect(readView(store, "one")).toEqual(one);
  // Thread two has no order of its own, so it follows the last one chosen anywhere.
  expect(readView(store, "two")).toEqual({ query: "release", hiddenStatuses: new Set(), sort: "title" });
  saveView(store, "three", { sort: "repository" });
  expect(readView(store, "two").sort).toBe("repository");
  expect(readView(store, "one")).toEqual(one);
});

test("forgets the threads that changed longest ago", () => {
  const store = storeOf();
  for (let index = 0; index < MAX_THREADS; index++) saveView(store, `t${index}`, { query: "x" });
  saveView(store, "t0", { query: "y" });
  saveView(store, "new", { query: "z" });
  expect(["t0", "t1", "t2", "new"].map((thread) => readView(store, thread).query)).toEqual(["y", "", "x", "z"]);
});

test.each(["title", "repository"])("reads the legacy %s order until you choose Default", (order) => {
  const legacy = JSON.stringify(order);
  const store = storeOf([HOST_KEY, legacy]);
  expect(readView(store, "one").sort).toBe(order);
  saveView(store, "one", { sort: "panel" });
  expect(readView(store, "one").sort).toBe("panel");
  expect(store.getItem(HOST_KEY)).toBe(legacy);
});

test.each(['"ready"', "not json", "[]", '{"one":{"query":1,"hidden":["gone"],"sort":"gone"}}'])(
  "ignores saved data it cannot use: %s",
  (value) => {
    const store = storeOf([HOST_KEY, value], ["t3-linked-items:threads", value], ["t3-linked-items:sort", value]);
    expect(readView(store, "one")).toEqual(view);
  },
);

test("uses the app's language, a related one, or English", () => {
  expect(labelsFor("de-AT").search).toBe("Verknüpfte Elemente durchsuchen");
  expect(labelsFor("pt-PT").clear).toBe("Limpar filtros");
  expect(labelsFor("nl")).toBe(labelsFor(undefined));
});
