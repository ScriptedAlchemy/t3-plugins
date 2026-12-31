import { expect, test } from "@rstest/core";

import { arrange, type Item, type View } from "./arrange.ts";
import { labelsFor } from "./labels.ts";
import {
  HOST_KEY,
  HOST_VALUE_CHARS,
  MAX_THREADS,
  readView,
  saveView,
  viewStore,
  type SavedChoices,
} from "./savedView.ts";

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

/** What a host keeps for this plugin, which outlives the page, as across an app relaunch. */
function hostChoices() {
  const kept = new Map<string, unknown>();
  const saved: SavedChoices = {
    get: (key) => kept.get(key),
    set: (key, value) => void kept.set(key, value),
  };
  return { kept, saved };
}

const emptyPage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

test("keeps a thread's filters and order in the host's choices across a relaunch", () => {
  const host = hostChoices();
  const thread = JSON.stringify(["env", "t1"]);
  const firstPage = emptyPage();
  saveView(viewStore(host.saved, firstPage), thread, {
    query: "fix",
    hiddenStatuses: new Set(["merged"]),
    sort: "title",
  });
  // The page's own storage got nothing: on mobile it is gone after the app quits.
  expect(firstPage.values.size).toBe(0);
  const relaunched = readView(viewStore(host.saved, emptyPage()), thread);
  expect(relaunched).toEqual({ query: "fix", hiddenStatuses: new Set(["merged"]), sort: "title" });
  // Another thread follows the last chosen order.
  expect(readView(viewStore(host.saved, emptyPage()), JSON.stringify(["env", "t2"])).sort).toBe(
    "title",
  );
});

test("uses the page's storage on a host that keeps no plugin choices, and reads it once on one that does", () => {
  const page = emptyPage();
  const thread = JSON.stringify(["env", "t1"]);
  saveView(viewStore(undefined, page), thread, { sort: "repository" });
  expect(readView(viewStore(undefined, page), thread).sort).toBe("repository");
  // After the host starts keeping choices, what the page saved still applies until it changes.
  const host = hostChoices();
  expect(readView(viewStore(host.saved, page), thread).sort).toBe("repository");
});

test("drops the oldest threads so the host keeps the newest", () => {
  const host = hostChoices();
  const store = viewStore(host.saved, emptyPage());
  const query = "q".repeat(400);
  for (let i = 0; i < MAX_THREADS; i++) saveView(store, JSON.stringify(["env", `t${i}`]), { query });
  const threads = host.kept.get("t3-linked-items:threads") as Record<string, unknown>;
  expect(JSON.stringify(threads).length).toBeLessThanOrEqual(HOST_VALUE_CHARS);
  const newest = JSON.stringify(["env", `t${MAX_THREADS - 1}`]);
  expect(readView(store, newest).query).toBe(query);
  expect(readView(store, JSON.stringify(["env", "t0"])).query).toBe("");
});

test("measures multibyte text as the host does, and keeps the newest threads under its limit", () => {
  const host = hostChoices();
  const store = viewStore(host.saved, emptyPage());
  // Four UTF-16 code units each, two of them one astral character: the host counts JSON text length.
  const query = "日本🐦".repeat(100);
  for (let i = 0; i < MAX_THREADS; i++) saveView(store, JSON.stringify(["env", `t${i}`]), { query });
  const threads = host.kept.get("t3-linked-items:threads");
  expect(JSON.stringify(threads).length).toBeLessThanOrEqual(HOST_VALUE_CHARS);
  expect(readView(store, JSON.stringify(["env", `t${MAX_THREADS - 1}`])).query).toBe(query);
  expect(readView(store, JSON.stringify(["env", "t0"])).query).toBe("");
});

test("a search too long to keep leaves the other threads' saved choices alone", () => {
  const host = hostChoices();
  const store = viewStore(host.saved, emptyPage());
  const kept = JSON.stringify(["env", "kept"]);
  saveView(store, kept, { query: "fix", sort: "title" });
  saveView(store, JSON.stringify(["env", "huge"]), { query: "🐦".repeat(HOST_VALUE_CHARS) });
  expect(readView(store, kept)).toEqual({ query: "fix", hiddenStatuses: new Set(), sort: "title" });
});

test("keeps each environment's thread apart, and reads a key the host lacks from the page", () => {
  const host = hostChoices();
  const page = emptyPage();
  saveView(viewStore(undefined, page), JSON.stringify(["env-a", "t1"]), { query: "page-only" });
  const store = viewStore(host.saved, page);
  saveView(store, JSON.stringify(["env-b", "t1"]), { query: "host" });
  expect(readView(store, JSON.stringify(["env-a", "t1"])).query).toBe("page-only");
  expect(readView(store, JSON.stringify(["env-b", "t1"])).query).toBe("host");
});
