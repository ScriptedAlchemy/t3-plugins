import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { PullRequestCodeViewProps } from "t3_api/ui";

import {
  areaLabel,
  baseName,
  buildDigest,
  fileRole,
  listed,
  nameMentions,
  plural,
  stepTitle,
  type Digest,
  type DigestFile,
  type DigestRow,
  type DigestStep,
} from "./digest.ts";
import styles from "./overview.module.css";
import { REVIEW_URL } from "./story.ts";

// The map draws with the PR Lens renderer, and asks for a written map, and both are large. The
// list under it does not wait for either.
const Tour = lazy(() => import("./tour.tsx"));

type Props = PullRequestCodeViewProps & {
  readonly onOpened: (path: string, trigger: HTMLButtonElement) => void;
  /** Opens the code index on a file. Absent where this review has no index to ask. */
  readonly onExplore?: ((path: string) => void) | undefined;
};

/** How many changed files are read for names and order. The rest still group by path. */
const READ_LIMIT = 80;
const READ_TOGETHER = 4;
const SHOWN_NAMES = 3;

// Text already read, so a second look, or the page mounting again, asks the host for nothing.
const readCache = new Map<string, string>();
const NOTHING_READ: ReadonlyMap<string, string> = new Map();

function canRead(file: Props["files"][number]): boolean {
  return (
    file.pathSide !== "left" &&
    fileRole(file.path) !== "config" &&
    (file.changedRanges ?? []).some((range) => range.side === "right")
  );
}

/** The changed files' text, read a few at a time and handed over in batches. */
function useChangedText(props: Props, files: Props["files"]) {
  const revision = props.commitOid ?? props.headOid;
  const scope = JSON.stringify([props.environmentId, props.url, revision]);
  const wanted = useMemo(() => files.filter(canRead).slice(0, READ_LIMIT), [files]);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    readonly scope: string;
    readonly texts: ReadonlyMap<string, string>;
    readonly settled: number;
  }>(() => {
    // A page that mounts again, as after a reconnect, opens with everything it had read.
    const texts = new Map<string, string>();
    for (const file of wanted) {
      const cached = readCache.get(`${scope}\u0000${file.path}`);
      if (cached !== undefined) texts.set(file.path, cached);
    }
    return { scope, texts, settled: texts.size };
  });
  const readFile = useEffectEvent((path: string) =>
    typeof props.readRevisionFile === "function"
      ? props.readRevisionFile(path)
      : Promise.resolve({ status: "unavailable" as const }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the review's changed files from the host, and stops handing over text once the review or file list changes.
  useEffect(() => {
    let stopped = false;
    const texts = new Map<string, string>();
    let settled = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (!stopped) setState({ scope, texts: new Map(texts), settled });
    };
    const queue = wanted.filter((file) => {
      const cached = readCache.get(`${scope}\u0000${file.path}`);
      if (cached === undefined) return true;
      texts.set(file.path, cached);
      settled++;
      return false;
    });
    setState((previous) =>
      previous.scope === scope && previous.settled === settled && previous.texts.size === texts.size
        ? previous
        : { scope, texts: new Map(texts), settled },
    );
    const next = async (): Promise<void> => {
      const file = queue.shift();
      if (!file || stopped) return;
      try {
        const result = await readFile(file.path);
        const current =
          result.status === "ok" &&
          (result.revision === null ||
            revision === null ||
            result.revision.toLowerCase() === revision.toLowerCase());
        if (current) {
          if (readCache.size > 600) readCache.clear();
          readCache.set(`${scope}\u0000${file.path}`, result.text);
          texts.set(file.path, result.text);
        }
      } catch {
        // An unread file keeps its place in the list, without names.
      }
      settled++;
      if (settled < wanted.length) timer ??= setTimeout(flush, 120);
      else {
        // The last read: nothing is left to batch with it.
        if (timer !== undefined) clearTimeout(timer);
        flush();
      }
      return next();
    };
    for (let worker = 0; worker < READ_TOGETHER; worker++) void next();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [scope, wanted, attempt, revision]);

  const current = state.scope === scope ? state : { texts: new Map<string, string>(), settled: 0 };
  return {
    texts: current.texts,
    wanted: wanted.length,
    settled: Math.min(current.settled, wanted.length),
    /** Readable files beyond the limit, which are grouped by path alone. */
    skipped: files.filter(canRead).length - wanted.length,
    retry: () => setAttempt((value) => value + 1),
  };
}

function reviewLabel(url: string): string | null {
  const match = REVIEW_URL.exec(url);
  return match ? `#${match[3]} · ${match[2]}` : null;
}

function stepNote(step: DigestStep, index: number, digest: Digest): string {
  if (step.kind === "tests") return "Tests that follow no single changed file.";
  if (step.kind !== "code") return "";
  const parts: string[] = [];
  if (step.uses.length > 0)
    parts.push(
      `Builds on ${step.uses.length === 1 ? "step" : "steps"} ${listed(step.uses.map((used) => String(used + 1)))}.`,
    );
  else if (step.usedBy > 0) parts.push(index === 0 ? "Start here." : "Depends on no earlier step.");
  if (step.usedBy > 0) parts.push(`${plural(step.usedBy, "later step")} ${step.usedBy === 1 ? "builds" : "build"} on it.`);
  if (step.areas.length > 1) parts.push("The same change in both.");
  if (parts.length === 0 && digest.steps.some((other) => other.uses.length > 0))
    parts.push("Stands alone.");
  return parts.join(" ");
}

function Counts({ file, twin }: { readonly file: DigestFile; readonly twin?: DigestFile | undefined }) {
  return (
    <span className={styles.counts}>
      <ins>+{file.additions}</ins>
      {file.deletions > 0 && <del>−{file.deletions}</del>}
      {twin && (
        <>
          <span aria-hidden="true">·</span>
          <ins>+{twin.additions}</ins>
          {twin.deletions > 0 && <del>−{twin.deletions}</del>}
        </>
      )}
    </span>
  );
}

function Names({
  label,
  names,
  fresh,
  follow,
  onFollow,
  all,
}: {
  readonly label: string;
  readonly names: ReadonlyArray<string>;
  readonly fresh?: boolean;
  readonly follow: string | null;
  readonly onFollow: (name: string) => void;
  readonly all: boolean;
}) {
  if (names.length === 0) return null;
  const shown = all ? names : names.slice(0, SHOWN_NAMES);
  return (
    <span className={styles.names}>
      <span>{label}</span>
      {shown.map((name) => (
        <button
          key={name}
          type="button"
          className={styles.chip}
          data-fresh={fresh || undefined}
          aria-pressed={follow === name}
          title={`Follow ${name} through this change`}
          onClick={() => onFollow(name)}
        >
          {name}
        </button>
      ))}
      {shown.length < names.length && <span>and {names.length - shown.length} more</span>}
    </span>
  );
}

/** Added lines, with the names this change adds or uses marked. */
function Excerpt({ file, marked }: { readonly file: DigestFile; readonly marked: ReadonlySet<string> }) {
  return (
    <pre className={styles.code} aria-label={`Added lines in ${file.name}`}>
      {file.excerpt.map((entry) => {
        // A name is marked in code, not in the comment that ends the line.
        const comment = /(^|\s)(\/\/|#\s)/.exec(entry.text);
        const code = comment ? entry.text.slice(0, comment.index) : entry.text;
        return (
          <span key={entry.line}>
            {code.split(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/).map((part, index) =>
              marked.has(part) ? (
                // oxlint-disable-next-line react/no-array-index-key -- the parts of one line never reorder
                <mark key={index}>{part}</mark>
              ) : (
                part
              ),
            )}
            {entry.text.slice(code.length)}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

export function OverviewPanel(props: Props) {
  // A host may hand over an equal list in a new array on every render. Reading and ordering start
  // over only when the list's content changes.
  const filesKey = JSON.stringify(props.files);
  const [held, setHeld] = useState({ key: filesKey, files: props.files });
  if (held.key !== filesKey) setHeld({ key: filesKey, files: props.files });
  const files = held.key === filesKey ? held.files : props.files;
  const reading = useChangedText(props, files);
  const busy = reading.settled < reading.wanted;
  // Names and order come from all the files together, so they are worked out once, when the last
  // read is in. Until then the list is grouped by path and does not move under the reader.
  const known = busy ? NOTHING_READ : reading.texts;
  const digest = useMemo(() => buildDigest(files, known), [files, known]);
  const [open, setOpen] = useState<string | null>(null);
  const [follow, setFollow] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const request = useRef(0);
  const root = useRef<HTMLElement>(null);
  const revision = props.commitOid ?? props.headOid;
  const review = useMemo(
    () => ({ url: props.url, headOid: revision, baseOid: props.baseOid }),
    [props.url, revision, props.baseOid],
  );

  const followed = follow === null ? undefined : digest.names.find((entry) => entry.name === follow);
  const inFollow = followed ? new Set(followed.files) : null;
  const stepOf = new Map<string, number>();
  // The row a file is shown in: its own, or the one that stands for it and its copy.
  const rowOf = new Map<string, string>();
  for (const [index, step] of digest.steps.entries())
    for (const row of step.rows) {
      stepOf.set(row.file.path, index);
      if (row.twin?.merged) {
        stepOf.set(row.twin.file.path, index);
        rowOf.set(row.twin.file.path, row.file.path);
      }
      for (const test of row.tests) stepOf.set(test.path, index);
    }
  const codeSteps = digest.steps.filter((step) => step.kind === "code");
  const untested = codeSteps.filter((step) => step.untested);
  const mirrored = codeSteps.filter((step) => step.areas.length > 1);
  const shared = digest.names.filter((entry) => entry.files.length > 1);
  const unread = busy ? 0 : reading.wanted - reading.texts.size;
  const label = reviewLabel(props.url);
  const input = (path: string) => files.find((file) => file.path === path);

  /** Opens a file's row and brings it into view, as a card on the map asks. */
  function showFile(path: string) {
    const shown = rowOf.get(path) ?? path;
    setFollow(null);
    setNotice("");
    setOpen(shown);
    requestAnimationFrame(() =>
      root.current
        ?.querySelector(`[data-path="${CSS.escape(shown)}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
    );
  }

  function toggleFollow(name: string) {
    setFollow((current) => (current === name ? null : name));
  }

  async function openDiff(file: DigestFile, trigger: HTMLButtonElement) {
    if (typeof props.revealLocation !== "function") return;
    const turn = ++request.current;
    setNotice("");
    const pathSide = file.deleted ? ("left" as const) : ("right" as const);
    // The host's own first changed line. A line it cannot show falls back to the file.
    const first = input(file.path)?.changedRanges?.find((range) => range.side === "right");
    try {
      let result = await props.revealLocation(
        file.path,
        first && !file.deleted ? { side: "right", line: first.startLine } : undefined,
        { pathSide },
      );
      if (result.status === "invalid-line")
        result = await props.revealLocation(file.path, undefined, { pathSide });
      if (turn !== request.current) return;
      if (result.status === "accepted") props.onOpened(file.path, trigger);
      else
        setNotice(
          result.status === "stale"
            ? "The review changed before this file could open."
            : "This file is not in the loaded diff.",
        );
    } catch {
      if (turn === request.current) setNotice("T3 Code could not open this file.");
    }
  }

  // Called, not mounted: a component declared here would be a new one on every render.
  function renderRow({ row, test }: { readonly row: DigestRow; readonly test?: boolean }) {
    const { file, twin } = row;
    const isOpen = open === file.path;
    const merged = twin?.merged ? twin.file : undefined;
    const mentions =
      follow !== null && inFollow?.has(file.path)
        ? nameMentions(follow, input(file.path) ?? file, reading.texts.get(file.path))
        : [];
    const usedIn = isOpen
      ? [
          ...new Set(
            digest.names
              .filter((entry) => entry.origins.includes(file.path))
              .flatMap((entry) => entry.files.map((path) => rowOf.get(path) ?? path))
              .filter((path) => path !== file.path),
          ),
        ]
      : [];
    const marked = new Set([...file.adds, ...file.uses]);
    return (
      <>
        <div className={styles.row} data-test={test || undefined} data-open={isOpen || undefined}>
          <button
            type="button"
            className={styles.file}
            aria-expanded={isOpen}
            onClick={() => {
              setNotice("");
              setOpen(isOpen ? null : file.path);
            }}
          >
            <span className={styles.fileName}>
              {test && <span className={styles.kind}>Test</span>}
              {file.name}
            </span>
            <Counts file={file} twin={merged} />
          </button>
          {(file.adds.length > 0 || file.uses.length > 0) && (
            <p className={styles.what}>
              <Names label="Adds" names={file.adds} fresh follow={follow} onFollow={toggleFollow} all={isOpen} />
              <Names
                label={file.adds.length > 0 ? "uses" : "Uses"}
                names={file.uses}
                follow={follow}
                onFollow={toggleFollow}
                all={isOpen}
              />
            </p>
          )}
          {file.adds.length + file.uses.length === 0 && (file.edits.length > 0 || file.deleted) && (
            <p className={styles.what}>
              {file.deleted ? "Deleted." : `Edits ${listed([...file.edits])}. Adds no names.`}
            </p>
          )}
          {twin && (
            <p className={styles.twin}>
              {twin.merged
                ? twin.differ === 0
                  ? `Identical in ${areaLabel(twin.file.area)}.`
                  : `In ${areaLabel(twin.file.area)} too: ${plural(twin.same, "line")} match, ${twin.differ} differ.`
                : `Repeats ${twin.file.path}: ${plural(twin.same, "line")} match, ${twin.differ} differ.`}
            </p>
          )}
          {file.unresolvedThreads > 0 && (
            <p className={styles.twin}>{plural(file.unresolvedThreads, "open thread")}</p>
          )}
          {mentions.length > 0 && !isOpen && (
            <ul className={styles.mentions} aria-label={`Where ${follow} appears in ${file.name}`}>
              {mentions.slice(0, 3).map((entry) => (
                <li key={entry.line}>
                  <span>{entry.line}</span>
                  <code>{entry.text}</code>
                </li>
              ))}
            </ul>
          )}
          {isOpen && (
            <div className={styles.detail}>
              <p className={styles.path}>{file.path}</p>
              {file.excerpt.length > 0 && <Excerpt file={file} marked={marked} />}
              {file.changes > 1 && (
                <p className={styles.note}>
                  The largest of {file.changes} changes in this file. Open the diff for the rest.
                </p>
              )}
              {!file.read && !file.deleted && (
                <p className={styles.note}>
                  {busy ? "Reading this file…" : "This file's text was not read, so its names are unknown."}
                </p>
              )}
              {usedIn.length > 0 && (
                <div className={styles.used}>
                  <p className={styles.note}>What it adds is used in</p>
                  <ul>
                    {usedIn.map((path) => (
                      <li key={path}>
                        <button
                          type="button"
                          className={styles.link}
                          onClick={(event) => {
                            setOpen(path);
                            const list = event.currentTarget.closest("section");
                            requestAnimationFrame(() =>
                              list
                                ?.querySelector(`[data-path="${CSS.escape(path)}"]`)
                                ?.scrollIntoView({ block: "nearest" }),
                            );
                          }}
                        >
                          {baseName(path)}
                          <span>step {(stepOf.get(path) ?? 0) + 1}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.button}
                  disabled={typeof props.revealLocation !== "function"}
                  onClick={(event) => void openDiff(file, event.currentTarget)}
                >
                  Open diff
                </button>
                {merged && (
                  <button
                    type="button"
                    className={styles.button}
                    disabled={typeof props.revealLocation !== "function"}
                    onClick={(event) => void openDiff(merged, event.currentTarget)}
                  >
                    Open the {areaLabel(merged.area)} copy
                  </button>
                )}
                {props.onExplore && file.role !== "docs" && !file.deleted && (
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => props.onExplore?.(file.path)}
                  >
                    Callers and dependencies
                  </button>
                )}
              </div>
              {notice && (
                <p className={styles.note} role="status">
                  {notice}
                </p>
              )}
            </div>
          )}
        </div>
        {row.tests.map((entry) => (
          <div key={entry.path} data-path={entry.path}>
            {renderRow({ row: { file: entry, tests: [] }, test: true })}
          </div>
        ))}
      </>
    );
  }

  const visible = (row: DigestRow) =>
    inFollow === null ||
    inFollow.has(row.file.path) ||
    (row.twin?.merged === true && inFollow.has(row.twin.file.path)) ||
    row.tests.some((test) => inFollow.has(test.path));

  return (
    <section ref={root} className={styles.overview} aria-label="Overview" aria-busy={busy}>
      <div className={styles.inner}>
        {label && <p className={styles.context}>{label}</p>}
        {!busy && digest.files > 0 && (
          <Suspense fallback={<p className={styles.drawing}>Drawing the map…</p>}>
            <Tour host={props} digest={digest} texts={reading.texts} review={review} onFile={showFile} />
          </Suspense>
        )}
        <header className={styles.summary}>
          <ul className={styles.facts}>
            <li>
              {plural(digest.files, "file")}
              {codeSteps.length > 1 && ` in ${codeSteps.reduce((sum, step) => sum + step.areas.length, 0)} areas of code`}
              ,{" "}
              <span className={styles.counts}>
                <ins>+{digest.additions}</ins> <del>−{digest.deletions}</del>
              </span>
              {props.hasMoreFiles && ". The diff has more files than are loaded here"}
            </li>
            {shared.length > 0 && (
              <li>
                <Names
                  label={`Adds ${plural(shared.length, "name")} that other files use. Most used:`}
                  names={shared.slice(0, SHOWN_NAMES).map((entry) => entry.name)}
                  follow={follow}
                  onFollow={toggleFollow}
                  all
                />
              </li>
            )}
            {mirrored.map((step) => (
              <li key={step.areas.join()}>{listed(step.areas.map(areaLabel))} carry the same change</li>
            ))}
            {untested.length > 0 && !busy && (
              <li data-tone="attention">
                No test changed for {listed(untested.flatMap((step) => step.areas.map(areaLabel)))}
              </li>
            )}
            {busy && (
              <li className={styles.progress} role="status">
                Reading changed files, {reading.settled} of {reading.wanted}. Names and reading order
                follow.
              </li>
            )}
            {!busy && unread > 0 && (
              <li className={styles.progress} role="status">
                {plural(unread, "file")} could not be read, so {unread === 1 ? "its" : "their"} names
                are missing.{" "}
                <button type="button" className={styles.link} onClick={reading.retry}>
                  Try again
                </button>
              </li>
            )}
            {!busy && reading.skipped > 0 && (
              <li className={styles.progress}>
                Names come from the first {reading.wanted} files. The rest are grouped by folder.
              </li>
            )}
          </ul>
        </header>
        {followed && (
          <div className={styles.following} role="status">
            <span>
              Following <code>{followed.name}</code> through {plural(followed.files.length, "file")}
            </span>
            <button type="button" className={styles.button} onClick={() => setFollow(null)}>
              Show everything
            </button>
          </div>
        )}
        {digest.files === 0 && (
          <p className={styles.empty}>No changed files are loaded for this review yet.</p>
        )}
        <ol id="files">
          {digest.steps.map((step, index) => {
            const rows = step.rows.filter(visible);
            if (rows.length === 0) return null;
            const note = stepNote(step, index, digest);
            return (
              // oxlint-disable-next-line react/no-array-index-key -- a step is its place in the reading order
              <li key={index} className={styles.step}>
                <header className={styles.stepHead}>
                  <span className={styles.number} aria-hidden="true">
                    {index + 1}
                  </span>
                  <div>
                    <h3>
                      <span className={styles.hidden}>Step {index + 1}: </span>
                      {stepTitle(step)}
                    </h3>
                    {note && <p>{note}</p>}
                  </div>
                  <span className={styles.counts}>
                    <ins>+{step.additions}</ins>
                    {step.deletions > 0 && <del>−{step.deletions}</del>}
                  </span>
                </header>
                {rows.map((row) => (
                  <div key={row.file.path} data-path={row.file.path}>
                    {renderRow({ row })}
                  </div>
                ))}
                {step.untested && inFollow === null && !busy && (
                  <p className={styles.flag}>No test changed in this step.</p>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
