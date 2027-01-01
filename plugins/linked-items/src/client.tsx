import type { UiPlugin, UiViewCompositionProps } from "t3_api/ui";
import { useId, useMemo, useRef, useState, type ToggleEvent } from "react";

import { arrange, SORTS, STATUSES, type Status, type View } from "./arrange.ts";
import { labelsFor } from "./labels.ts";
import styles from "./linkedItems.module.css";
import { identity } from "./release.ts";
import { readView, saveView, viewStore, type SavedChoices } from "./savedView.ts";

const NO_FILTERS = { query: "", hiddenStatuses: new Set<Status>() };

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

/** The dropdown is in the top layer, so nothing ties it to its button. Firefox has no CSS anchors. */
function placeUnder(button: HTMLElement | null, event: ToggleEvent<HTMLElement>) {
  if (button === null || event.newState !== "open") return;
  const { bottom, right } = button.getBoundingClientRect();
  const { style } = event.currentTarget;
  style.setProperty("--top", `${bottom + 4}px`);
  style.setProperty("--right", `${document.documentElement.clientWidth - right}px`);
}

function LinkedItems(props: UiViewCompositionProps<"thread.linked-items">) {
  const { scope, data, locale, Original } = props;
  const labels = labelsFor(locale);
  const thread = JSON.stringify([scope.environmentId, scope.threadId]);
  // Hosts that keep plugin choices pass them; older hosts' types do not name the prop yet.
  const saved = (props as { readonly preferences?: SavedChoices }).preferences;
  const [store] = useState(() => viewStore(saved, localStorage));
  const [view, setView] = useState(() => readView(store, thread));
  const input = useRef<HTMLInputElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const optionsId = useId();
  const { items } = data;
  const { query, hiddenStatuses, sort } = view;
  const { arrangement, shown } = useMemo(
    () => arrange(items, view),
    [items, view],
  );
  const change = (next: Partial<View>) => {
    saveView(store, thread, next);
    setView({ ...view, ...next });
  };
  const toggle = (status: Status) => {
    const next = new Set(hiddenStatuses);
    if (!next.delete(status)) next.add(status);
    change({ hiddenStatuses: next });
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
            onChange={(event) => change({ query: event.currentTarget.value })}
          />
          {query === "" ? null : (
            <button
              type="button"
              className={styles.iconButton}
              aria-label={labels.clearSearch}
              onClick={() => {
                change({ query: "" });
                input.current?.focus();
              }}
            >
              <ClearIcon />
            </button>
          )}
        </div>
        <button
          ref={optionsButton}
          type="button"
          className={styles.iconButton}
          aria-label={labels.view}
          title={labels.view}
          popoverTarget={optionsId}
          data-active={hiddenStatuses.size > 0 || sort !== "panel"}
        >
          <FilterIcon />
        </button>
      </div>
      <div
        id={optionsId}
        popover="auto"
        role="group"
        aria-label={labels.view}
        className={styles.options}
        onBeforeToggle={(event) => placeUnder(optionsButton.current, event)}
      >
        <fieldset>
          <legend>{labels.sortBy}</legend>
          {SORTS.map((option) => (
            <label key={option} className={styles.choice}>
              <input
                type="radio"
                name={optionsId}
                checked={sort === option}
                onChange={() => change({ sort: option })}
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

/** The view belongs to one thread, and the panel can switch threads without unmounting. */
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
