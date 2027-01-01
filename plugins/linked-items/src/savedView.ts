import { SORTS, STATUSES, type Sort, type View } from "./arrange.ts";

/** The last order chosen in any thread. Threads without a choice of their own use it. */
const SORT_KEY = "t3-linked-items:sort";
const THREADS_KEY = "t3-linked-items:threads";
/** Where T3 Code saves its own order. It once offered Title and Repository there too. */
export const HOST_KEY = "t3code.linkedPullRequestsSort";
/** Bounds what threads that were deleted or never reopened leave behind. */
export const MAX_THREADS = 200;

type Store = Pick<Storage, "getItem" | "setItem">;

/** What a host that keeps plugin choices passes as `preferences`: this plugin's own keys. */
export interface SavedChoices {
  readonly get: (key: string) => unknown;
  readonly set: (key: string, value: unknown) => void;
}

/**
 * Where this panel keeps its choices. A host that keeps plugin choices keeps them across launches
 * on every client, including mobile, whose plugin page has no lasting storage of its own. An older
 * host passes none, and the page's own storage is used as before.
 */
export function viewStore(saved: SavedChoices | undefined, page: Store): Store {
  if (saved === undefined) return page;
  return {
    getItem: (key) => {
      const value = saved.get(key);
      if (value !== undefined) return JSON.stringify(value);
      // Choices saved before this host kept them still apply until the next change.
      return page.getItem(key);
    },
    setItem: (key, text) => {
      const value = fitted(JSON.parse(text));
      // A choice too large to keep even alone leaves what the host has, rather than clearing it.
      if (value !== undefined) saved.set(key, value);
    },
  };
}

/**
 * The most a host keeps under one key, in JSON text as JavaScript counts it (UTF-16 code units),
 * the same measure the host applies. The oldest threads give way first.
 */
export const HOST_VALUE_CHARS = 32_768;

const fits = (value: unknown) => JSON.stringify(value).length <= HOST_VALUE_CHARS;

function fitted(value: unknown): unknown {
  if (!isRecord(value)) return fits(value) ? value : undefined;
  const entries = Object.entries(value);
  while (entries.length > 0 && !fits(Object.fromEntries(entries))) entries.shift();
  return entries.length > 0 || Object.keys(value).length === 0 ? Object.fromEntries(entries) : undefined;
}

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sortOf = (value: unknown) => SORTS.find((option) => option === value);

function readThreads(store: Store) {
  const saved = parse(store.getItem(THREADS_KEY));
  return new Map(isRecord(saved) ? Object.entries(saved) : []);
}

function defaultSort(store: Store): Sort {
  const sort = sortOf(parse(store.getItem(SORT_KEY)));
  if (sort !== undefined) return sort;
  const legacy = parse(store.getItem(HOST_KEY));
  return legacy === "title" || legacy === "repository" ? legacy : "panel";
}

export function readView(store: Store, thread: string): View {
  try {
    const entry = readThreads(store).get(thread);
    const saved = isRecord(entry) ? entry : {};
    const hidden = Array.isArray(saved.hidden) ? saved.hidden : [];
    return {
      query: typeof saved.query === "string" ? saved.query : "",
      hiddenStatuses: new Set(STATUSES.filter((status) => hidden.includes(status))),
      sort: sortOf(saved.sort) ?? defaultSort(store),
    };
  } catch {
    return { query: "", hiddenStatuses: new Set(), sort: "panel" };
  }
}

/** Saves what changed in a thread. The thread keeps following the last chosen order until it has its own. */
export function saveView(store: Store, thread: string, change: Partial<View>) {
  try {
    const threads = readThreads(store);
    const entry = threads.get(thread);
    const { query, hiddenStatuses, sort } = change;
    const next = {
      ...(isRecord(entry) && entry),
      ...(query !== undefined && { query }),
      ...(hiddenStatuses && { hidden: [...hiddenStatuses] }),
      ...(sort && { sort }),
    };
    // The most recently changed thread goes last, and the oldest are dropped first.
    threads.delete(thread);
    threads.set(thread, next);
    store.setItem(THREADS_KEY, JSON.stringify(Object.fromEntries([...threads].slice(-MAX_THREADS))));
    if (sort) store.setItem(SORT_KEY, JSON.stringify(sort));
  } catch {
    // The browser refused to save. The choice still applies until the panel closes.
  }
}
