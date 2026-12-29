import type { UiViewArrangement, UiViewData } from "t3_api/ui";

export type Item = UiViewData["thread.linked-items"]["items"][number];
export type Status = NonNullable<Item["state"]>;
export const STATUSES = ["draft", "open", "merged", "closed"] as const satisfies readonly Status[];
/** `panel` leaves the order to T3 Code and its own Sort menu. */
export const SORTS = ["panel", "title", "repository"] as const;
export type Sort = (typeof SORTS)[number];

export interface View {
  readonly query: string;
  readonly sort: Sort;
  readonly hiddenStatuses: ReadonlySet<Status>;
}

const fold = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();

const numberOf = (item: Item) => /^#(\d+)$/u.exec(item.displayKey ?? "")?.[1];

function matcher(text: string): (item: Item) => boolean {
  const query = fold(text);
  if (query === "") return () => true;
  const number = /^#?\s*(\d+)$/u.exec(query)?.[1];
  const pullRequestNumber = number ?? /^pr\s*#?\s*(\d+)$/u.exec(query)?.[1];
  return (item) => {
    if (item.kind === "pull-request" && pullRequestNumber !== undefined)
      return numberOf(item)?.startsWith(pullRequestNumber) === true;
    if (item.kind === "issue" && number !== undefined) return numberOf(item) === number;
    const { title, repository = "", displayKey = "", url = "" } = item;
    return [title, repository, displayKey, url, `${repository}${displayKey}`].some((value) => fold(value).includes(query));
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function arrange(items: readonly Item[], view: View) {
  const matches = matcher(view.query);
  const hiddenIds = items
    .filter(
      (item) =>
        (item.state !== undefined && view.hiddenStatuses.has(item.state)) || !matches(item),
    )
    .map(({ id }) => id);
  const key = (item: Item) => (view.sort === "title" ? item.title : (item.repository ?? ""));
  const arrangement: UiViewArrangement = {
    hiddenIds,
    ...(view.sort !== "panel" && {
      orderedIds: items
        .toSorted((left, right) => collator.compare(key(left), key(right)))
        .map(({ id }) => id),
    }),
    revision: JSON.stringify([view.query, view.sort, [...view.hiddenStatuses].sort()]),
  };
  return { arrangement, shown: items.length - hiddenIds.length };
}
