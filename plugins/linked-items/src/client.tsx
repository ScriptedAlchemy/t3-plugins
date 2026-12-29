import type { UiPlugin, UiViewCompositionProps } from "t3_api/ui";
import { useId, useMemo, useRef, useState } from "react";

import { arrange, SORTS, STATUSES, type Status, type View } from "./arrange.ts";
import { labelsFor } from "./labels.ts";
import styles from "./linkedItems.module.css";
import { identity } from "./release.ts";
import { readSort, saveSort } from "./savedSort.ts";

type Filters = Pick<View, "query" | "hiddenStatuses">;
const NO_FILTERS: Filters = { query: "", hiddenStatuses: new Set() };
/** The panel unmounts while another tab is open, so each thread's filters outlive it here. */
const filtersByThread = new Map<string, Filters>();

const SearchIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden className={styles.icon}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);
const ClearIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden className={styles.icon}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
const FilterIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden className={styles.icon}>
    <path d="M4 6h16M7 12h10M10 18h4" />
  </svg>
);

function LinkedItems({
  scope,
  data,
  locale,
  Original,
}: UiViewCompositionProps<"thread.linked-items">) {
  const labels = labelsFor(locale);
  const thread = JSON.stringify([scope.environmentId, scope.threadId]);
  const [filters, setFilters] = useState(() => filtersByThread.get(thread) ?? NO_FILTERS);
  const [sort, setSort] = useState(() => readSort(localStorage));
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const optionsId = useId();
  const { items } = data;
  const { query, hiddenStatuses } = filters;
  const { arrangement, shown } = useMemo(
    () => arrange(items, { query, hiddenStatuses, sort }),
    [items, query, hiddenStatuses, sort],
  );
  const change = (next: Filters) => {
    filtersByThread.set(thread, next);
    setFilters(next);
  };
  const toggle = (status: Status) => {
    const next = new Set(hiddenStatuses);
    if (!next.delete(status)) next.add(status);
    change({ query, hiddenStatuses: next });
  };
  if (items.length === 0) return <Original />;
  const filtered = query.trim() !== "" || hiddenStatuses.size > 0;
  const count = labels.shown
    .replace("{visible}", String(shown))
    .replace("{total}", String(items.length));
  return (
    <div className={styles.panel} data-testid="linked-items-plugin">
      <div className={styles.controls}>
        <div className={styles.search}>
          <SearchIcon />
          <input
            ref={input}
            type="search"
            aria-label={labels.search}
            placeholder={labels.search}
            value={query}
            onChange={(event) => change({ query: event.currentTarget.value, hiddenStatuses })}
          />
          {query === "" ? null : (
            <button
              type="button"
              className={styles.iconButton}
              aria-label={labels.clearSearch}
              onClick={() => {
                change({ query: "", hiddenStatuses });
                input.current?.focus();
              }}
            >
              <ClearIcon />
            </button>
          )}
        </div>
        <button
          type="button"
          className={styles.iconButton}
          aria-label={labels.view}
          title={labels.view}
          aria-expanded={open}
          aria-controls={optionsId}
          data-active={hiddenStatuses.size > 0 || sort !== "panel"}
          onClick={() => setOpen(!open)}
        >
          <FilterIcon />
        </button>
      </div>
      <div id={optionsId} className={styles.options} hidden={!open}>
        <fieldset>
          <legend>{labels.sortBy}</legend>
          {SORTS.map((option) => (
            <label key={option} className={styles.choice}>
              <input
                type="radio"
                name={optionsId}
                checked={sort === option}
                onChange={() => {
                  saveSort(localStorage, option);
                  setSort(option);
                }}
              />
              {option === "panel" ? labels.default : labels[option]}
            </label>
          ))}
        </fieldset>
        {items.some(({ kind }) => kind === "pull-request") ? (
          <fieldset>
            <legend>{labels.hide}</legend>
            {STATUSES.map((status) => (
              <label key={status} className={styles.choice}>
                <input
                  type="checkbox"
                  checked={hiddenStatuses.has(status)}
                  onChange={() => toggle(status)}
                />
                {labels[status]}
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>
      <div className={styles.summary} hidden={!filtered}>
        <span role="status">
          {!filtered ? "" : shown === 0 ? labels.none : count}
        </span>
        <button type="button" className={styles.textButton} onClick={() => change(NO_FILTERS)}>
          {labels.clear}
        </button>
      </div>
      <div className={styles.list}>
        <Original arrangement={arrangement} />
      </div>
    </div>
  );
}

/** Filters belong to one thread, and the panel can switch threads without unmounting. */
const LinkedItemsOfThread = (props: UiViewCompositionProps<"thread.linked-items">) => (
  <LinkedItems key={`${props.scope.environmentId}:${props.scope.threadId}`} {...props} />
);

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [
    {
      localId: "controls",
      kind: "view.decorator",
      surface: "thread.linked-items",
      Component: LinkedItemsOfThread,
    },
  ],
} as const satisfies UiPlugin;
