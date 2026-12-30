import { expect, test } from "@rstest/core";

import { arrange, type Item, type View } from "./arrange.ts";
import { labelsFor } from "./labels.ts";
import { HOST_KEY, readSort, saveSort } from "./savedSort.ts";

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

test.each(["title", "repository"])("reads the legacy %s order until you choose Default", (order) => {
  const legacy = JSON.stringify(order);
  const values = new Map([[HOST_KEY, legacy]]);
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  expect(readSort(store)).toBe(order);
  expect(values).toEqual(new Map([[HOST_KEY, legacy]]));
  saveSort(store, "panel");
  expect(readSort(store)).toBe("panel");
  expect(values.get(HOST_KEY)).toBe(legacy);
});

test.each(['"ready"', "not json", null])("leaves the host's own order %j in place", (value) => {
  const written: string[] = [];
  const store = {
    getItem: (key: string) => (key === HOST_KEY ? value : null),
    setItem: (key: string) => void written.push(key),
  };
  expect(readSort(store)).toBe("panel");
  expect(written).toEqual([]);
});

test("uses the app's language, a related one, or English", () => {
  expect(labelsFor("de-AT").search).toBe("Verknüpfte Elemente durchsuchen");
  expect(labelsFor("pt-PT").clear).toBe("Limpar filtros");
  expect(labelsFor("nl")).toBe(labelsFor(undefined));
});
