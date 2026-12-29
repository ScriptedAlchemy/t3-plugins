import { SORTS, type Sort } from "./arrange.ts";

const KEY = "t3-linked-items:sort";
/** Where T3 Code saves its own order. It once offered Title and Repository there too. */
export const HOST_KEY = "t3code.linkedPullRequestsSort";

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
};

export function readSort(store: Pick<Storage, "getItem">): Sort {
  try {
    const saved = parse(store.getItem(KEY));
    const sort = SORTS.find((option) => option === saved);
    if (sort !== undefined) return sort;
    const legacy = parse(store.getItem(HOST_KEY));
    return legacy === "title" || legacy === "repository" ? legacy : "panel";
  } catch {
    return "panel";
  }
}

export function saveSort(store: Pick<Storage, "setItem">, sort: Sort) {
  try {
    store.setItem(KEY, JSON.stringify(sort));
  } catch {
    // The browser refused to save. The choice still applies until the page closes.
  }
}
