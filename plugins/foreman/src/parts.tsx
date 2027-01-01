import { useState, type ReactNode } from "react";

import { localTime, stateLabel } from "./board.ts";
import type { Board, Task } from "./model.ts";
import { release } from "./release.ts";
import css from "./foreman.module.css";

const paths = {
  mark: "M3 6h17M3 12h12M3 18h7M18 16v5M15.5 18.5h5",
  pause: "M8 5v14M16 5v14",
  play: "M7 4v16l12-8z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  left: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  close: "M5 5l14 14M19 5 5 19",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  calendar: "M3 6h18v15H3zM7 3v5m10-5v5M3 11h18",
  agents:
    "M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v1",
  list: "M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1",
  map: "M3 5h6v5H3zM15 3h6v5h-6zM15 16h6v5h-6zM9 7h3v11h3M12 6h3",
  stack: "M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4",
  history: "M3 5v5h5m-5 0a9 9 0 1 1 2 8M12 7v5l3 2",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  fit: "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  accepted: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6",
  running: "M21 12a9 9 0 1 1-9-9m4 1 .5.3m3 3 .3.5M9 9l6 3-6 3z",
  review: "M2 12q10-15 20 0-10 15-20 0m13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  unconfirmed: "M12 3a9 9 0 1 1-9 9M4 8l.2-.4M7 4.5l.3-.2M10 9a2.2 2.2 0 1 1 3.4 2L12 12v1m0 3v.15",
  waiting: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
};
export type IconName = keyof typeof paths;

export const Icon = ({ name }: { readonly name: IconName }) => (
  <svg aria-hidden="true" className={css.icon} viewBox="0 0 24 24">
    <path d={paths[name]} />
  </svg>
);

export function IconButton(props: {
  readonly label: string;
  readonly icon: IconName;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={css.iconButton}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} />
    </button>
  );
}

/** A task someone can start now gets its own sign, apart from one that waits. */
export function StateMark(props: {
  readonly className: string | undefined;
  readonly board: Board;
  readonly task: Task;
}) {
  const label = stateLabel(props.board, props.task);
  const ready = label === "Ready";
  return (
    <span
      className={props.className}
      data-status={props.task.status}
      data-ready={ready || undefined}
    >
      <Icon name={ready ? "play" : props.task.status} />
      {label}
    </span>
  );
}

export const State = ({ board, task }: { readonly board: Board; readonly task: Task }) => (
  <StateMark className={css.state} board={board} task={task} />
);

export const Time = ({ iso, only }: { readonly iso: string; readonly only?: "time" }) => (
  <time dateTime={iso} title={localTime(iso)}>
    {localTime(iso, only)}
  </time>
);

export const Claim = ({ claim }: { readonly claim: NonNullable<Task["claim"]> }) => (
  <span>
    Claimed by thread <span className={css.mono}>{claim.threadId}</span> with key{" "}
    <span className={css.mono}>{claim.key}</span>
  </span>
);

export function Pager(props: {
  readonly page: number;
  readonly size: number;
  readonly total: number;
  readonly onPage: (page: number) => void;
}) {
  const { page, size, total, onPage } = props;
  if (total <= size) return null;
  return (
    <div className={css.pager}>
      <IconButton
        label="Previous page"
        icon="left"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      />
      <span className={css.mono}>
        {page * size + 1}–{Math.min(total, (page + 1) * size)} / {total}
      </span>
      <IconButton
        label="Next page"
        icon="right"
        disabled={(page + 1) * size >= total}
        onClick={() => onPage(page + 1)}
      />
    </div>
  );
}

export function paged<Item>(items: readonly Item[], wanted: number, size: number) {
  const page = Math.max(0, Math.min(wanted, Math.ceil(items.length / size) - 1));
  return { page, shown: items.slice(page * size, (page + 1) * size) };
}

const runTitle = release.contributions.find(({ localId }) => localId === "coordinate")?.title;

/** A short message to send in a thread. T3 gives the agent the instructions behind it. */
export function Prompt(props: { readonly text: string; readonly children: ReactNode }) {
  const [result, setResult] = useState<{ readonly text: string; readonly copied: boolean }>();
  const current = result?.text === props.text ? result : undefined;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setResult({ text: props.text, copied: true });
    } catch {
      setResult({ text: props.text, copied: false });
    }
  };
  return (
    <div className={css.prompt}>
      <p>{props.children}</p>
      <div className={css.send}>
        <code>{props.text.trim()}</code>
        <button type="button" className={css.button} onClick={() => void copy()}>
          <Icon name={current?.copied ? "accepted" : "copy"} />
          {current?.copied ? "Copied" : "Copy"}
        </button>
      </div>
      <span role="status" className={css.hint}>
        {current?.copied === false && "Copy failed. Select the message instead."}
      </span>
    </div>
  );
}

export const RunHint = () => (
  <>
    Open a thread in this project and choose <b>{runTitle}</b> from the command palette, or send
    this:
  </>
);
