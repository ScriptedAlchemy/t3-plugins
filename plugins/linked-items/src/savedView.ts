import { SORTS, STATUSES, type Sort, type View } from "./arrange.ts";

/** The last order chosen in any thread. Threads without a choice of their own use it. */
const SORT_KEY = "t3-linked-items:sort";
const THREADS_KEY = "t3-linked-items:threads";
/** Where T3 Code saves its own order. It once offered Title and Repository there too. */
export const HOST_KEY = "t3code.linkedPullRequestsSort";
/** Bounds what threads that were deleted or never reopened leave behind. */
export const MAX_THREADS = 200;

type Store = Pick<Storage, "getItem" | "setItem">;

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
