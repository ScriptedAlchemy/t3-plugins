import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

import { findTask, looks, matches, tasksIn, type Survey } from "./board.ts";
import css from "./foreman.module.css";
import {
  layoutGraph,
  tallBelow,
  type as sizes,
  type Band,
  type Card,
  type Graph,
  type LineKind,
  type Measure,
  type Rect,
  type Strength,
  type Words,
} from "./graph.ts";
import { Icon, type IconName } from "./icons.tsx";
import {
  fitted,
  lights,
  nets,
  nextCard,
  opening,
  remember,
  reveal,
  stageWords,
  type Direction,
} from "./map.ts";
import type { Task } from "./model.ts";

/** Phones have three tabs, as T3's workflow runs do. Each points out some tasks and hides none. */
export type Scope = "asks" | "working" | "all";
/** How large the map is drawn, or the wish to see all of it. */
/** "open" is how the map opens, and "fit" is all of it. Both become a number once the map knows its room. */
export type Zoom = number | "fit" | "open";

type MapProps = {
  readonly view: Survey;
  readonly selected: Task | undefined;
  readonly onSelect: (id: string | undefined) => void;
  readonly scope: Scope;
  readonly query: string;
  readonly zoom: Zoom;
  readonly onZoom: (to: Zoom) => void;
  /** The stages that the person opened or closed by hand. */
  readonly stages: ReadonlyMap<string, boolean>;
  readonly onStage: (id: string, open: boolean) => void;
  /** A phone has no room to spare, so the legend scrolls with the map. */
  readonly phone: boolean;
};

const place = ({ x, y, width, height }: Rect): CSSProperties => ({
  ...{ left: x, top: y, width, height },
});

/** The heaviest weight that each size has on a card, so that no line gets wider than it was measured. */
const weights = { title: 600, small: 500 } as const;
/** Measures text as this element would show it. */
function measureIn(element: HTMLElement): Measure {
  const pen = document.createElement("canvas").getContext("2d")!;
  const { fontFamily, letterSpacing } = getComputedStyle(element);
  if ("letterSpacing" in pen && letterSpacing !== "normal") pen.letterSpacing = letterSpacing;
  return remember((text, font) => {
    pen.font = `${weights[font]} ${sizes[font].size}px ${fontFamily}`;
    return pen.measureText(text).width;
  });
}

/** How wide the map may be and how wide its text is, again whenever either can have changed. */
function useRoom(area: RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [measure, setMeasure] = useState<Measure>();
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    const resize = () => {
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    };
    const read = () => setMeasure(() => measureIn(element));
    resize();
    read();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    document.fonts.addEventListener("loadingdone", read);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", read);
    };
  }, [area]);
  return { width, height, measure };
}

/** Cards slide when the work moves on. A new width or a new font puts them in place at once. */
function useStill(graph: Graph | undefined, measure: Measure | undefined) {
  const [last, setLast] = useState({ graph, measure, still: true });
  if (last.graph !== graph) {
    const same = last.graph?.width === graph?.width && last.measure === measure;
    setLast({ graph, measure, still: !same });
  }
  return last.still;
}

const Lines = ({ lines }: { readonly lines: readonly string[] }) =>
  lines.map((line, at) => (
    <span key={at} className={css.line}>
      {line}{" "}
    </span>
  ));

interface NodeProps {
  readonly card: Card;
  readonly icon: IconName;
  readonly label: string;
  readonly hint: string | undefined;
  /** How long an agent has been at it, where that fits. */
  readonly age: string;
  readonly strength: Strength;
  readonly selected: boolean;
}
const Node = memo(function Node(props: NodeProps) {
  const { card, icon, label, hint, age, strength, selected } = props;
  const { state, checking, folded, text } = card;
  const todo = state === "todo";
  const question = text.find(({ role }) => role === "question");
  const words = (role: Words["role"]) => text.filter((one) => one.role === role);
  const rest = text.filter(({ role }) => role !== "title" && role !== "question");
  return (
    <button
      type="button"
      className={folded ? css.mark : css.node}
      data-task={card.id}
      data-state={state}
      data-checking={checking || undefined}
      data-tone={looks[state].tone}
      data-strength={strength}
      data-soon={icon === "clock" || undefined}
      aria-pressed={selected}
      aria-label={label}
      title={hint}
      style={place(card)}
    >
      {folded ? (
        <Icon name={icon} />
      ) : (
        <>
          <span className={css.nodeRow}>
            {!todo && <Icon name={icon} />}
            <span>
              {words("title").map(({ lines }, at) => (
                <b key={at}>
                  <Lines lines={lines} />
                </b>
              ))}
              {rest.length > 0 && (
                <span className={css.standing}>
                  {todo && <Icon name={icon} />}
                  <span>
                    {rest.map(({ role, lines }, at) => (
                      <small key={at} data-role={role}>
                        <Lines
                          lines={role === "status" && age ? [`${lines[0]} · ${age}`] : lines}
                        />
                      </small>
                    ))}
                  </span>
                </span>
              )}
            </span>
          </span>
          {question && (
            <span className={css.warn}>
              <Lines lines={question.lines} />
            </span>
          )}
        </>
      )}
    </button>
  );
});

type Said = Omit<NodeProps, "strength" | "selected">;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** What a card says to people who cannot see it, and what it shows when its own text is cut. */
function saidOn(card: Card, view: Survey, measure: Measure): Said {
  const task = findTask(view.board, card.id)!;
  const state = card.checking ? "Working, being checked" : looks[card.state].label;
  const question = card.state === "asks" ? task.asked?.text : undefined;
  const detail = card.state === "todo" ? view.detail(task) : "";
  const cut = card.folded || card.text.some((one) => one.cut);
  const told = question ?? capital(view.story(task));
  const soon = card.state === "todo" && view.board.going && !view.waits(task).length;
  const status = card.text.find(({ role }) => role === "status");
  const age = card.state === "working" && !card.checking ? view.age(task) : "";
  // Borders, padding and the icon take 34 px of such a card.
  const fits =
    status?.lines.length === 1 &&
    measure(`${status.lines[0]} · ${age}`, "small") <= card.width - 34;
  return {
    card,
    icon: soon ? "clock" : card.checking ? "checking" : card.state,
    age: fits ? age : "",
    label: [task.title, question ? `${state}: ${question}` : state, detail]
      .filter(Boolean)
      .join(", "),
    hint: cut ? [task.title, told || looks[card.state].label].join("\n") : undefined,
  };
}

function Stage(props: {
  readonly band: Band;
  readonly odd: boolean;
  /** Its name runs up the edge, which leaves it less room. */
  readonly tall: boolean;
  readonly onStage: MapProps["onStage"];
}) {
  const { band, odd, tall, onStage } = props;
  const { id, title, bar, folded, head } = band;
  return (
    <section
      className={css.band}
      data-odd={odd || undefined}
      aria-label={title}
      style={place(band)}
    >
      <button
        type="button"
        className={css.stageHead}
        data-stage={id}
        data-folded={folded || undefined}
        aria-expanded={!folded}
        aria-label={`${title}, ${stageWords(band)}`}
        title={`${title} · ${folded ? "Show" : "Hide"} its tasks`}
        style={
          {
            ...{ "--head": `${head.height}px`, "--wide": `${head.width}px` },
            ...{ "--start": `${head.x - band.x}px` },
          } as CSSProperties
        }
        onClick={() => onStage(id, folded)}
      >
        <span className={css.stageName}>
          <b>{title}</b>
          <Icon name="chevron" />
          <small>{stageWords(band, folded || tall)}</small>
        </span>
        <span className={css.bar}>
          {bar.map(({ state, checking }, at) => (
            <i
              key={at}
              data-state={state}
              data-checking={checking || undefined}
              data-tone={looks[state].tone}
            />
          ))}
        </span>
      </button>
    </section>
  );
}

/** One line in each look that the map has now, and what it means. */
function Legend({ view, graph }: { readonly view: Survey; readonly graph: Graph }) {
  const kinds = new Set(graph.lines.map(({ kind }) => kind));
  const words: readonly (readonly [LineKind, string])[] = [
    ["chain", `Longest chain left, ${view.chain.length} tasks`],
    ["waits", "Waits for"],
    ["asks", "Waits for you"],
    ["done", "Already done"],
  ];
  const shown = words.filter(([kind]) => kinds.has(kind));
  return shown.length ? (
    <ul className={css.legend} aria-label="How to read the lines">
      {shown.map(([kind, text]) => (
        <li key={kind}>
          <svg aria-hidden="true" viewBox="0 0 24 6">
            <g className={css.wire} data-kind={kind}>
              <path d="M0 3H19" />
              <path className={css.tip} d="M18 0L24 3L18 6Z" />
            </g>
          </svg>
          {text}
        </li>
      ))}
    </ul>
  ) : null;
}

const arrows: Readonly<Record<string, Direction>> = {
  ...{ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" },
};
/** A map that runs downwards opens at full size: its cards have the whole width already. */
const opens: typeof opening = (sized, width, height) =>
  width < tallBelow ? 1 : opening(sized, width, height);

const taskAt = (target: EventTarget) =>
  (target as Element).closest<HTMLElement>("[data-task]")?.dataset["task"];

export function WorkMap(props: MapProps) {
  const { view, selected, onSelect, scope, query, zoom, onZoom, stages, onStage, phone } = props;
  const { board } = view;
  const area = useRef<HTMLDivElement>(null);
  const { width, height, measure } = useRoom(area);
  const scale = typeof zoom === "number" ? zoom : 1;
  // A smaller map has more room, and is laid out for it: the cards get wider and the map lower. The form
  // stays what the real width asks for.
  const sized = useCallback(
    (by: number) =>
      layoutGraph(view, {
        ...{ width: width < tallBelow ? width : width / Math.min(1, by), measure: measure! },
        stages,
      }),
    [view, width, measure, stages],
  );
  const graph = useMemo(
    () => (width && measure ? sized(scale) : undefined),
    [sized, width, measure, scale],
  );
  const still = useStill(graph, measure);
  const nodes = useMemo(
    () => (graph && measure ? graph.cards.map((card) => saidOn(card, view, measure)) : []),
    [graph, view, measure],
  );
  const id = selected?.id;
  const [pointed, setPointed] = useState<string>();

  const finds = useMemo(() => {
    const searched = query.trim() !== "";
    const scoped = scope !== "all" && view.withState(scope).length > 0;
    return searched || scoped
      ? (task: Task) =>
          (!searched || matches(view, task, query)) && (!scoped || view.state(task) === scope)
      : undefined;
  }, [view, query, scope]);
  const light = useMemo(
    () => lights(view, { selected: id, pointed, finds }),
    [view, id, pointed, finds],
  );
  const painted = useMemo(() => (graph ? nets(graph.lines, light.lines) : []), [graph, light]);

  const latest = useRef({ graph, scale, finds, sized });
  useLayoutEffect(() => {
    latest.current = { graph, scale, finds, sized };
  });
  /** Scrolls a card into view, and no further than that takes. */
  const show = useCallback((task: string | undefined) => {
    const element = area.current;
    const { graph: map, scale: by } = latest.current;
    const card = map?.cards.find((one) => one.id === task);
    if (!element || !map || !card) return;
    const covered = map.form === "wide" ? (map.bands[0]?.head.height ?? 0) * by : 0;
    const across = { scroll: element.scrollLeft, size: element.clientWidth };
    const down = { scroll: element.scrollTop, size: element.clientHeight, covered };
    element.scrollTo(
      reveal(across, card.x * by, (card.x + card.width) * by),
      reveal(down, card.y * by, (card.y + card.height) * by),
    );
  }, []);

  // A map that does not fit opens where the work is. Its first sizes can still change, so this is done
  // again until the person moves it themselves.
  const form = graph?.form;
  const moved = useRef(false);
  const hold = () => {
    moved.current = true;
  };
  useLayoutEffect(() => {
    const element = area.current;
    const { graph: map, scale: by } = latest.current;
    if (!element || !map || moved.current) return;
    const wide = map.form === "wide";
    const before = Math.max(0, map.opensAt - (wide ? 64 : 16)) * by;
    element.scrollTo(wide ? before : 0, wide ? 0 : before);
    if (wide) show(map.cards.find(({ x }) => x === map.opensAt)?.id);
    // What waits for the person is never left below the edge.
    show(view.withState("asks")[0]?.id);
  }, [form, width, height, measure, scale, show]);

  useLayoutEffect(() => {
    const element = area.current;
    if (!element || id === undefined) return;
    moved.current = true;
    const again = () => show(id);
    again();
    // The details below take their room after the map is drawn, and the keyboard takes more.
    const observer = new ResizeObserver(again);
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, form, show]);

  useEffect(() => {
    const { graph: map, finds: wanted } = latest.current;
    if (!map || !wanted) return;
    moved.current = true;
    const tasks = new Set(board.tasks.filter(wanted).map((task) => task.id));
    show(map.cards.find((card) => tasks.has(card.id))?.id);
    // Only a new search or tab scrolls. The board moves on by itself and must not.
  }, [query, scope, form, show]);

  // What was in the middle stays there.
  const drawn = useRef(scale);
  /** The size that the map gave itself when it opened. Any other size is the person's. */
  const opened = useRef<number>(undefined);
  useLayoutEffect(() => {
    const element = area.current;
    if (!element || !graph) return;
    if (typeof zoom !== "number") {
      const room = [element.clientWidth, element.clientHeight] as const;
      const to = zoom === "fit" ? fitted(sized, ...room) : opens(sized, ...room);
      opened.current = zoom === "open" ? to : undefined;
      onZoom(to);
      return;
    }
    // A size that is neither the one the map opened at nor the one it has is the person's choice.
    if (zoom !== opened.current && zoom !== drawn.current) moved.current = true;
    const by = zoom / drawn.current;
    drawn.current = zoom;
    // A map that opens anew is put where the work is, above. Only the person's own step keeps the middle.
    if (by === 1 || !moved.current) return;
    const middle = (scroll: number, size: number) => (scroll + size / 2) * by - size / 2;
    element.scrollTo(
      middle(element.scrollLeft, element.clientWidth),
      middle(element.scrollTop, element.clientHeight),
    );
  }, [zoom, graph, sized, onZoom]);
  // The details below take their room after the map is drawn. Until the person moves the map, it opens
  // again for the room that it ends up with. Only a new room does this: the board moving on must not.
  useLayoutEffect(() => {
    if (opened.current === undefined || moved.current || !width) return;
    const to = opens(latest.current.sized, width, height);
    if (to === opened.current) return;
    opened.current = to;
    onZoom(to);
  }, [width, height, onZoom]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape" && id !== undefined) {
      event.stopPropagation();
      onSelect(undefined);
    }
    const direction = arrows[event.key];
    const from = taskAt(event.target);
    if (!direction || from === undefined || !graph) return;
    event.preventDefault();
    const next = nextCard(graph.cards, from, direction);
    if (next === undefined) return;
    event.currentTarget
      .querySelector<HTMLElement>(`[data-task="${CSS.escape(next)}"]`)
      ?.focus({ preventScroll: true });
    show(next);
  };
  const onPointerOver = ({ pointerType, target }: PointerEvent) => {
    if (pointerType === "mouse") setPointed(taskAt(target));
  };

  const legend = graph && <Legend view={view} graph={graph} />;
  return (
    <>
      <div
        ref={area}
        className={css.map}
        role="region"
        aria-label="Work map"
        data-zoom={scale}
        onWheel={hold}
        onPointerDown={hold}
        onKeyDown={hold}
      >
        {graph && (
          <div
            className={css.canvas}
            data-form={graph.form}
            data-still={still || undefined}
            style={{
              ...{ width: graph.width, height: graph.height, zoom: scale },
              ...{ "--title-size": `${sizes.title.size}px`, "--title-line": `${sizes.title.line}px` },
              ...{ "--small-size": `${sizes.small.size}px`, "--small-line": `${sizes.small.line}px` },
            }}
            onClick={({ target }) => {
              const task = taskAt(target);
              if (task !== undefined) onSelect(task === id ? undefined : task);
              else if (!(target as Element).closest("[data-stage]")) onSelect(undefined);
            }}
            onKeyDown={onKeyDown}
            onPointerOver={onPointerOver}
            onPointerLeave={() => setPointed(undefined)}
            onFocus={({ target }) => {
              if (target.matches(":focus-visible")) setPointed(taskAt(target));
            }}
            onBlur={() => setPointed(undefined)}
          >
            {graph.bands.map((band, at) => (
              <Stage
                key={band.id}
                band={band}
                odd={at % 2 === 1}
                tall={graph.form === "tall"}
                onStage={onStage}
              />
            ))}
            {graph.frames.map(({ live, ...rect }, at) => (
              <div
                key={at}
                className={css.together}
                data-live={live || undefined}
                style={place(rect)}
              />
            ))}
            <svg className={css.wires} aria-hidden="true">
              {painted.map(({ key, strength, path, strokes }) => (
                <g key={key} data-strength={strength}>
                  <path className={css.halo} d={path} />
                  {strokes.map((stroke) => (
                    <g key={stroke.key} className={css.wire} data-kind={stroke.kind}>
                      <path d={stroke.path} />
                      <path className={css.tip} d={stroke.tips} />
                    </g>
                  ))}
                </g>
              ))}
            </svg>
            {nodes.map((node) => (
              <Node
                key={node.card.id}
                {...node}
                strength={light.cards.get(node.card.id) ?? "plain"}
                selected={node.card.id === id}
              />
            ))}
          </div>
        )}
        {phone && legend}
      </div>
      {!phone && legend}
    </>
  );
}

function toggled(set: ReadonlySet<string>, key: string) {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function WorkList(props: Pick<MapProps, "view" | "selected" | "onSelect" | "query" | "scope">) {
  const { view, selected, onSelect, query, scope } = props;
  const scoped = scope !== "all" && view.withState(scope).length > 0;
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className={css.list} role="region" aria-label="Work list">
      {view.board.waves.map((wave) => {
        const tasks = tasksIn(view.board, wave.id);
        const shown = tasks.filter((task) => matches(view, task, query));
        const open = !closed.has(wave.id);
        return (
          <section key={wave.id} aria-label={wave.title}>
            <button
              type="button"
              className={css.listHead}
              aria-expanded={open}
              onClick={() => setClosed((set) => toggled(set, wave.id))}
            >
              {wave.title}
              <small>
                {tasks.filter((task) => view.state(task) === "done").length} of {tasks.length} done
              </small>
              <Icon name="chevron" />
            </button>
            {open &&
              shown.map((task) => {
                const state = view.state(task);
                return (
                  <button
                    key={task.id}
                    type="button"
                    className={css.row}
                    data-tone={looks[state].tone}
                    data-faded={(scoped && state !== scope && state !== "asks") || undefined}
                    aria-pressed={task.id === selected?.id}
                    onClick={() => onSelect(task.id)}
                  >
                    <Icon name={view.checking(task) ? "checking" : state} />
                    <span>
                      {task.title}
                      {view.who(task) && <small> · {view.who(task)}</small>}
                    </span>
                    <small>
                      {[looks[state].label, view.detail(task)].filter(Boolean).join(" · ")}
                    </small>
                  </button>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}
