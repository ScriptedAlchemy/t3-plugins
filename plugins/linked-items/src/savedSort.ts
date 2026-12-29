import { SORTS, type Sort } from "./arrange.ts";

const KEY = "t3-linked-items:sort";
/** Where T3 Code saves its own order. It once offered Title and Repository there too. */
export const HOST_KEY = "t3code.linkedPullRequestsSort";

type Store = Pick<Storage, "getItem" | "setItem">;

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
};
const known = (value: unknown) => SORTS.find((sort) => sort === value);

/** Takes over an order T3 Code no longer reads, once. Later choices here always win. */
export function readSort(store: Store): Sort {
  try {
    const saved = known(parse(store.getItem(KEY)));
    if (saved !== undefined) return saved;
    const former = known(parse(store.getItem(HOST_KEY)));
    if (former === undefined) return "panel";
    store.setItem(KEY, JSON.stringify(former));
    store.setItem(HOST_KEY, JSON.stringify("updated"));
    return former;
  } catch {
    return "panel";
  }
}

export function saveSort(store: Store, sort: Sort) {
  try {
    store.setItem(KEY, JSON.stringify(sort));
  } catch {
    // The browser refused to save. The choice still applies until the page closes.
  }
}
