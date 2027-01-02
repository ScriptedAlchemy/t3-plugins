import {
  findView,
  paletteFor,
  planTiles,
  stageOfTile,
  tileForStage,
  type RenderedSvg,
} from "@coldtea/pr-lens-renderer";
import {
  detailParts,
  safeParseGraphDoc,
  type CiteRef,
  type GraphDoc,
  type StepDetail,
} from "@coldtea/pr-lens-schema";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { PullRequestCodeViewProps } from "t3_api/ui";

import { baseName, plural, type Digest } from "./digest.ts";
import { digestGraphDoc, type StoryReview } from "./story.ts";
import styles from "./tour.module.css";
import {
  aim,
  camera,
  citePlace,
  focusLights,
  mapLine,
  mapOpen,
  mapStep,
  pins,
  stopTiles,
  union,
  wholeCamera,
  type Box,
  type Light,
  type MapFailure,
  type MapSource,
  type Place,
  type Tile,
} from "./tourPlan.ts";
import { canWriteMap, requestWrittenMap, type WrittenResult } from "./written.ts";
import { useMapClient } from "./writtenClient.ts";

type Theme = "light" | "dark";

/** One diagram of a document, drawn when it is first looked at and kept. */
interface Drawn {
  readonly id: string;
  readonly lens: string;
  readonly title: string;
  readonly draw: (theme: Theme) => RenderedSvg;
  readonly src: (theme: Theme) => string;
}

const drawnTiles = new WeakMap<GraphDoc, ReadonlyArray<Drawn>>();

/** A document's diagrams, in the order the original lays them out: the leading one first. */
function tilesOf(doc: GraphDoc): ReadonlyArray<Drawn> {
  const known = drawnTiles.get(doc);
  if (known) return known;
  // The pictures carry their own motion, which a reader who asked for stillness does not get.
  const still =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const source = still
    ? {
        ...doc,
        edges: doc.edges.map((edge) => ({ ...edge, animated: false })),
        flows: doc.flows.map((flow) => ({
          ...flow,
          messages: flow.messages.map((message) => ({ ...message, animated: false })),
        })),
      }
    : doc;
  const tiles = planTiles(source).map((plan): Drawn => {
    const pictures = new Map<Theme, RenderedSvg>();
    const sources = new Map<Theme, string>();
    const draw = (theme: Theme) => {
      let picture = pictures.get(theme);
      if (!picture) pictures.set(theme, (picture = plan.draw(theme)));
      return picture;
    };
    return {
      id: plan.id,
      lens: plan.lens,
      title: plan.title,
      draw,
      src: (theme) => {
        let src = sources.get(theme);
        if (src === undefined) {
          src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(draw(theme).svg.toWellFormed())}`;
          sources.set(theme, src);
        }
        return src;
      },
    };
  });
  drawnTiles.set(doc, tiles);
  return tiles;
}

const lensLabels: Readonly<Record<string, string>> = {
  architecture: "Architecture",
  "data-flow": "Data flow",
  "data-model": "Data model",
};


/** What the reader asked to look at besides the stop: a cited place, or part of a wide stop. */
interface Look {
  readonly key: string;
  readonly tile: string;
  /** What stays lit. */
  readonly lights: ReadonlyArray<Light>;
  /** What the camera frames: some of the lit things, or all of them however small. */
  readonly on: ReadonlyArray<Light> | "all";
}

/** A control that moves the camera. A link, since it leads to a place on the page. */
function Jump(props: {
  readonly className: string | undefined;
  readonly current?: boolean;
  readonly label?: string;
  readonly onJump: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <a
      className={props.className}
      href="#pr-lens-map"
      aria-current={props.current ? "true" : undefined}
      aria-label={props.label}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        props.onJump();
      }}
    >
      {props.children}
    </a>
  );
}

/**
 * One document as a map with a tour, as PR Lens means it to be read: each stop shows one diagram,
 * the camera frames what the stop is about, the rest dims, and a heading and a line say what
 * happened. The reader does not pan; the camera moves, and the page is the only thing that scrolls.
 */
function Player(props: {
  readonly doc: GraphDoc;
  /** The paths this review changed. A shape or a word citing one leads to it in the list. */
  readonly changed: ReadonlySet<string>;
  readonly onFile: (path: string) => void;
  /** The reader did something with the map. */
  readonly onTouch: () => void;
}) {
  const { doc } = props;
  const veil = useId().replace(/[^A-Za-z0-9]/g, "");
  // The renderer draws for a light page or a dark one, and cannot see which it lands on.
  const [dark, setDark] = useState(false);
  const theme: Theme = dark ? "dark" : "light";
  const tiles = useMemo(() => tilesOf(doc), [doc]);
  // Where everything landed on each diagram. Asking draws the diagram, so only ones looked at are.
  const placed = useMemo(
    () =>
      tiles.map(
        (tile): Tile => ({
          id: tile.id,
          lens: tile.lens,
          title: tile.title,
          get width() {
            return tile.draw(theme).width;
          },
          get height() {
            return tile.draw(theme).height;
          },
          get atlas() {
            return tile.draw(theme).atlas;
          },
        }),
      ),
    [tiles, theme],
  );
  const steps = doc.walkthrough?.steps ?? [];
  const leading = tiles[0]?.id ?? "";
  const stopTile = useMemo(
    () =>
      stopTiles(
        (doc.walkthrough?.steps ?? []).map((step) => step.stage),
        (stage) =>
          tileForStage(
            doc,
            stage,
            tiles.map((tile, index) => ({ id: tile.id, hero: index === 0 })),
          )?.id,
        leading,
      ),
    [doc, tiles, leading],
  );

  // -1 is a whole diagram, before the first stop.
  const [stop, setStop] = useState(-1);
  const [lens, setLens] = useState<string | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, tall: 0, tallest: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The camera frames a stop for the width the host gives the map, which only the laid-out element knows.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const high = element.ownerDocument.defaultView?.innerHeight ?? 800;
      const next = {
        width: element.clientWidth,
        tall: Math.round(high * 0.62),
        tallest: Math.round(high * 1.5),
      };
      setRoom((last) =>
        last.width === next.width && last.tall === next.tall && last.tallest === next.tallest
          ? last
          : next,
      );
      // Light text means a dark page. A canvas reads any colour the theme is written in.
      const ink = element.ownerDocument.createElement("canvas").getContext("2d");
      if (!ink) return;
      ink.fillStyle = getComputedStyle(element).color;
      ink.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0] = ink.getImageData(0, 0, 1, 1).data;
      setDark(0.2126 * red + 0.7152 * green + 0.0722 * blue > 140);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The host restyles a mounted page in place when the app's appearance changes.
    const restyled = new MutationObserver(measure);
    restyled.observe(element.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    return () => {
      observer.disconnect();
      restyled.disconnect();
    };
  }, []);

  const current = stop >= 0 ? steps[Math.min(stop, steps.length - 1)] : undefined;
  const find = (id: string) => placed.find((tile) => tile.id === id);
  type Scene = { readonly tile: Tile; readonly lights: ReadonlyArray<Light> };
  // What the stop itself shows, and what is on the stage: the same unless the reader looked aside.
  let home: Scene | null = null;
  let scene: Scene | null = null;
  try {
    if (current) {
      let tile = find(stopTile[Math.min(stop, steps.length - 1)] ?? leading) ?? placed[0];
      if (tile) {
        let lights = focusLights(doc, current.focus, current.stage, tile.atlas);
        // A stop that names no diagram and lights nothing on the one in view means the leading one.
        if (lights.length === 0 && current.focus.kind === "selection" && !current.stage && placed[0]) {
          const onLeading = focusLights(doc, current.focus, undefined, placed[0].atlas);
          if (onLeading.length > 0) {
            tile = placed[0];
            lights = onLeading;
          }
        }
        home = { tile, lights };
      }
    } else {
      const tile = (lens !== null && placed.find((entry) => entry.lens === lens)) || placed[0];
      if (tile) home = { tile, lights: [] };
    }
    const aside = look && find(look.tile);
    scene = look && aside ? { tile: aside, lights: look.lights } : home;
    // Reading a size draws the diagram, and a diagram that cannot be drawn is not shown.
    if (scene && !(scene.tile.width > 0 && scene.tile.height > 0)) scene = null;
  } catch {
    scene = null;
  }
  const stopLights = home?.lights ?? [];
  const spread = aim(stopLights, room);
  const target = scene && look?.on !== "all" ? aim(look ? look.on : scene.lights, room) : null;
  const framed = look?.on === "all" ? union(look.lights.map((light) => light.around)) : target?.frame;
  // What heads the lit things and would be off the stage: a flow step's two columns, a table's title.
  const pinned = target?.pinned ?? [];
  const view = !scene
    ? { scale: 0, x: 0, y: 0, height: 0, band: 0 }
    : framed
      ? camera(framed, room, scene.tile, look?.on !== "all", pinned)
      : wholeCamera(scene.tile, room);

  /** The places a cited word of this stop names, worked out once per stop and diagram. */
  const cites = useMemo(() => {
    const places = new Map<CiteRef, Place | null>();
    if (!current?.detail || !scene) return places;
    for (const cite of current.detail.cites)
      try {
        places.set(cite.ref, citePlace(doc, cite.ref, placed, scene.tile.id));
      } catch {
        places.set(cite.ref, null);
      }
    return places;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- A stop's places move only with the stop and the diagram in view.
  }, [doc, placed, current, scene?.tile.id]);

  function go(next: number) {
    props.onTouch();
    setLook(null);
    setLens(null);
    setStop(next);
  }

  function glance(next: Look) {
    props.onTouch();
    // Pressing the place in view again goes back to the stop.
    setLook((last) => (last?.key === next.key ? null : next));
  }

  if (!scene) return null;
  const { tile, lights } = scene;
  const homeTile = home?.tile.id ?? tile.id;
  const picture = tiles.find((entry) => entry.id === tile.id)!;
  const lenses = [...new Set(tiles.map((entry) => entry.lens))];
  const whole = !current && !look;
  const staged = stageOfTile(tile.id);
  const about =
    staged?.kind === "view"
      ? findView(doc.views, staged.view)?.summary
      : staged?.kind === "flow"
        ? doc.flows.find((flow) => flow.id === staged.flow)?.summary
        : undefined;
  const firstSentence = (text: string | undefined) =>
    text ? text.split(". ")[0]!.replace(/\.?$/, ".") : "";
  const heading = current
    ? current.heading
    : tile.id === leading
      ? "The whole change"
      : tile.title;
  const body = current
    ? current.body
    : firstSentence(tile.id === leading ? (doc.summary ?? about) : about);
  const inCamera = (light: Light) =>
    look
      ? look.on !== "all" && look.on.some((entry) => entry.key === light.key)
      : stopLights.indexOf(light) < (spread?.shown ?? 0);

  // A shape that cites a changed file leads to that file in the list below.
  const leads: Array<{ readonly key: string; readonly label: string; readonly box: Box; readonly path: string }> = [];
  const lead = (key: string, label: string, box: Box | undefined, files: ReadonlyArray<{ readonly path: string }>) => {
    const path = files.find((file) => props.changed.has(file.path))?.path;
    if (box && path && box.width > 0 && box.height > 0) leads.push({ key, label, box, path });
  };
  for (const node of doc.nodes) lead(`node:${node.id}`, node.label, tile.atlas.nodes[node.id], node.files);
  for (const edge of doc.edges)
    lead(`edge:${edge.id}`, edge.label ?? edge.id, tile.atlas.routes[edge.id]?.label, edge.files);
  for (const flow of doc.flows)
    for (const message of flow.messages)
      lead(
        `message:${flow.id}:${message.id}`,
        message.label,
        tile.atlas.messages[flow.id]?.[message.id],
        message.files,
      );
  for (const table of doc.dataModel?.tables ?? [])
    lead(`table:${table.id}`, table.label, tile.atlas.tables[table.id], table.files);

  return (
    <>
      {lenses.length > 1 && (
        <div className={styles.switch} role="group" aria-label="Diagrams">
          {lenses.map((entry) => (
            <button
              key={entry}
              type="button"
              aria-pressed={entry === tile.lens}
              onClick={() => {
                props.onTouch();
                setLook(null);
                setStop(-1);
                setLens(entry);
              }}
            >
              {lensLabels[entry] ?? entry}
            </button>
          ))}
        </div>
      )}
      {steps.length > 0 && (
        // Above the words, so the buttons stay under a thumb however long a stop's words run.
        <div className={styles.controls}>
          <span className={styles.progress} aria-hidden="true">
            {steps.map((entry, index) => (
              <i key={entry.id} data-on={index <= stop || undefined} />
            ))}
          </span>
          <button type="button" className={styles.button} disabled={stop < 0} onClick={() => go(stop - 1)}>
            Back
          </button>
          <button
            type="button"
            className={styles.button}
            data-primary={stop < steps.length - 1 || undefined}
            onClick={() => go(stop >= steps.length - 1 ? -1 : stop + 1)}
          >
            {stop < 0 ? "Start the tour" : stop >= steps.length - 1 ? "Whole change" : "Next"}
          </button>
        </div>
      )}
      <div className={styles.words} aria-live="polite">
        <h3>
          {current && (
            <span className={styles.hidden}>
              Stop {stop + 1} of {steps.length}:{" "}
            </span>
          )}
          {heading}
        </h3>
        <p>{body}</p>
        {current?.detail && (
          <Detail
            detail={current.detail}
            place={(ref) => cites.get(ref) ?? null}
            changed={props.changed}
            inView={look?.key}
            onFile={(path) => {
              props.onTouch();
              props.onFile(path);
            }}
            onPlace={(key, place) =>
              glance({ key, tile: place.tile, lights: place.lights, on: place.lights })
            }
          />
        )}
        {spread && spread.shown < stopLights.length && (
          // A stop too wide to read in one frame: each lit thing is a press away, and so is all of it.
          <p className={styles.places}>
            <span>Lit in this stop</span>
            {stopLights.map((light) => (
              <Jump
                key={light.key}
                className={styles.place}
                current={inCamera(light)}
                onJump={() =>
                  glance({ key: `lit:${light.key}`, tile: homeTile, lights: stopLights, on: [light] })
                }
              >
                {light.label}
              </Jump>
            ))}
            <Jump
              className={styles.place}
              current={look?.on === "all"}
              onJump={() => glance({ key: "lit:all", tile: homeTile, lights: stopLights, on: "all" })}
            >
              All together
            </Jump>
          </p>
        )}
      </div>
      <div
        ref={stage}
        id="pr-lens-map"
        className={styles.stage}
        style={{ height: view.height || undefined }}
      >
        <div
          // A new diagram fades in already framed; the camera only flies across the one in view.
          key={tile.id}
          className={styles.layer}
          style={{
            width: tile.width,
            height: tile.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            visibility: view.scale > 0 ? "visible" : "hidden",
          }}
        >
          <img
            src={picture.src(theme)}
            width={tile.width}
            height={tile.height}
            alt={
              whole && tile.id === leading
                ? (doc.summary ?? doc.title)
                : `${tile.title}${lensLabels[tile.lens] ? ` (${lensLabels[tile.lens]})` : ""}`
            }
            draggable={false}
          />
          <svg
            className={styles.veil}
            data-on={lights.length > 0 || undefined}
            width={tile.width}
            height={tile.height}
            viewBox={`0 0 ${tile.width} ${tile.height}`}
            aria-hidden="true"
          >
            {/* Everything fades toward the page except what the stop lights. */}
            <path className={styles.shade} fillRule="evenodd" d={shade(tile, lights)} />
            <defs>
              <marker id={veil} viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
              </marker>
            </defs>
            {lights.map(
              (light) =>
                light.path && (
                  // An arrow is lit along its own line: its box also covers cards it never touches.
                  <path key={light.key} className={styles.route} d={light.path} markerEnd={`url(#${veil})`} />
                ),
            )}
          </svg>
          {leads.map((entry) => (
            // A shape leads to its file in the list below, so it is a link, not a button.
            <a
              key={entry.key}
              className={styles.card}
              href="#files"
              aria-label={`${entry.label}, in the list below`}
              style={{
                left: entry.box.x,
                top: entry.box.y,
                width: entry.box.width,
                height: entry.box.height,
              }}
              onClick={(event) => {
                event.preventDefault();
                props.onTouch();
                props.onFile(entry.path);
              }}
            />
          ))}
        </div>
        {view.band > 0 && (
          // Each head is its own card, cut out of the same picture and held here while the camera
          // is below it. The band is the picture's own ground, so the cut does not show.
          <div
            className={styles.band}
            style={{ height: view.band, background: paletteFor(theme).background }}
          >
            <span className={styles.hidden}>
              Under {pinned.map((head) => head.label).join(" and ")}
            </span>
            {pins(pinned, view, room).map(({ head, left, top }) => (
              <span
                key={`${head.box.x}:${head.box.y}`}
                className={styles.pin}
                style={{
                  left: left - PIN_EDGE * view.scale,
                  top: top - BADGE_RISE * view.scale,
                  width: (head.box.width + PIN_EDGE * 2) * view.scale,
                  height: (head.box.height + BADGE_RISE + PIN_EDGE) * view.scale,
                }}
              >
                <img
                  src={picture.src(theme)}
                  width={tile.width * view.scale}
                  height={tile.height * view.scale}
                  style={{
                    left: -(head.box.x - PIN_EDGE) * view.scale,
                    top: -(head.box.y - BADGE_RISE) * view.scale,
                  }}
                  alt=""
                  draggable={false}
                />
              </span>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** Far enough that no camera position shows where the shade ends. */
const FAR = 6000;
/** The corner the renderer gives a card, in the picture's own units. */
const CARD_CORNER = 10;
/** How far a card's badges stand above its box, and the room its outline needs at the sides. */
const BADGE_RISE = 10;
const PIN_EDGE = 2;

/** The shade over a diagram as one outline, with a rounded hole for each lit thing. */
function shade(tile: { readonly width: number; readonly height: number }, lights: ReadonlyArray<Light>): string {
  const hole = (box: Box, grow: number, corner: number) => {
    const x = box.x - grow;
    const y = box.y - grow;
    const wide = box.width + grow * 2;
    const high = box.height + grow * 2;
    const r = Math.min(corner, wide / 2, high / 2);
    return `M${x + r},${y} h${wide - r * 2} a${r},${r} 0 0 1 ${r},${r} v${high - r * 2} a${r},${r} 0 0 1 ${-r},${r} h${-(wide - r * 2)} a${r},${r} 0 0 1 ${-r},${-r} v${-(high - r * 2)} a${r},${r} 0 0 1 ${r},${-r} z`;
  };
  return [
    `M${-FAR},${-FAR} h${tile.width + FAR * 2} v${tile.height + FAR * 2} h${-(tile.width + FAR * 2)} z`,
    ...lights.map((light) =>
      light.path ? (light.pill ? hole(light.pill, 3, 6) : "") : hole(light.box, 5, 10),
    ),
    // What heads a lit thing is not dimmed. Two flow steps share a column, and a hole cut twice closes.
    ...[
      ...new Map(
        lights.flatMap((light) => light.heads ?? []).map((head) => [`${head.box.x}:${head.box.y}`, head.box]),
      ).values(),
    ].map((box) => hole(box, 2, CARD_CORNER)),
  ].join(" ");
}

/** A stop's longer sentence. Its cited words are links: to a place on the map, or a file below. */
function Detail(props: {
  readonly detail: StepDetail;
  readonly place: (ref: CiteRef) => Place | null;
  readonly changed: ReadonlySet<string>;
  readonly inView: string | undefined;
  readonly onFile: (path: string) => void;
  readonly onPlace: (key: string, place: Place) => void;
}) {
  return (
    <p className={styles.detail}>
      {detailParts(props.detail).map((part, index) => {
        const { ref } = part;
        // oxlint-disable-next-line react/no-array-index-key -- the parts of one sentence never reorder
        if (!ref) return <span key={index}>{part.text}</span>;
        if (ref.kind === "file")
          return props.changed.has(ref.path) ? (
            <a
              // oxlint-disable-next-line react/no-array-index-key -- the parts of one sentence never reorder
              key={index}
              className={styles.cite}
              href="#files"
              title={ref.path}
              onClick={(event) => {
                event.preventDefault();
                props.onFile(ref.path);
              }}
            >
              {part.text}
            </a>
          ) : (
            // oxlint-disable-next-line react/no-array-index-key -- the parts of one sentence never reorder
            <span key={index}>{part.text}</span>
          );
        const place = props.place(ref);
        const key = `cite:${JSON.stringify(ref)}`;
        return place ? (
          <Jump
            // oxlint-disable-next-line react/no-array-index-key -- the parts of one sentence never reorder
            key={index}
            className={styles.cite}
            current={props.inView === key}
            onJump={() => props.onPlace(key, place)}
          >
            {part.text}
          </Jump>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- the parts of one sentence never reorder
          <span key={index}>{part.text}</span>
        );
      })}
    </p>
  );
}

/** A written map as this screen keeps it. */
interface Arrived {
  readonly doc: GraphDoc;
  readonly uncovered: ReadonlyArray<string>;
  readonly writer: string | null;
}

/**
 * What asking for a written map came to, in the two shapes the screen knows: a map it can draw, or
 * a sentence saying why there is none. The only place that reads `WrittenResult`.
 */
function heard(result: WrittenResult): { readonly written: Arrived } | { readonly failure: MapFailure } {
  if (result.status === "unavailable")
    return { failure: { message: result.message, retryable: result.retryable } };
  if (result.status === "rejected")
    return {
      failure: {
        message: "A map was written, but it did not match this change. This one is drawn from the files.",
        retryable: true,
      },
    };
  try {
    // Every diagram is drawn once here, so a map that cannot be drawn never replaces one that can.
    for (const tile of tilesOf(result.doc)) tile.draw("light");
    if (tilesOf(result.doc).length === 0) throw new Error("nothing to draw");
  } catch {
    return {
      failure: {
        message: "A map was written, but it could not be drawn. This one is drawn from the files.",
        retryable: true,
      },
    };
  }
  return { written: { doc: result.doc, uncovered: result.uncovered, writer: result.writer } };
}

/** The nearest thing that scrolls around an element: the Overview, or the page itself. */
function scroller(element: HTMLElement): HTMLElement {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const flow = getComputedStyle(parent).overflowY;
    if ((flow === "auto" || flow === "scroll") && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return (element.ownerDocument.scrollingElement as HTMLElement | null) ?? element.ownerDocument.documentElement;
}

/**
 * The map of a change and its tour, at the top of the Overview. The map drawn from the files is
 * there at once. Where this T3 Code can have a model write one, it is asked for here, and the
 * line under the map says how that is going.
 */
export default function Tour(props: {
  readonly host: PullRequestCodeViewProps;
  readonly digest: Digest;
  /** The changed files' text read so far, by path. */
  readonly texts: ReadonlyMap<string, string>;
  readonly review: StoryReview;
  /** Shows a file in the list under the map. */
  readonly onFile: (path: string) => void;
}) {
  const { host, digest, review } = props;
  const fromFiles = useMemo(() => {
    const parsed = safeParseGraphDoc(digestGraphDoc(digest, review));
    return parsed.ok ? parsed.value : null;
  }, [digest, review]);
  const changed = useMemo(() => new Set(host.files.map((file) => file.path)), [host.files]);

  const scope = JSON.stringify([host.environmentId, host.url, review.headOid, review.baseOid]);
  const can = canWriteMap(host);
  const [held, dispatch] = useReducer(mapStep<Arrived>, null, () => mapOpen<Arrived>(scope, can));
  // Another review in the same mounted screen starts over, and asks again.
  const state = mapStep(held, { type: "open", scope, can });
  if (state !== held) dispatch({ type: "open", scope, can });

  const section = useRef<HTMLElement>(null);
  // The review the reader last did something with the map in.
  const touched = useRef<string | null>(null);
  const engaged = () => {
    const element = section.current;
    return touched.current === scope || (element !== null && scroller(element).scrollTop > 8);
  };
  // Where the map ended on screen when news arrived that the reader did not ask for.
  const before = useRef<number | null>(null);
  const client = useMapClient();
  const ask = useEffectEvent((signal: AbortSignal, again: boolean) =>
    requestWrittenMap({
      props: host,
      digest,
      texts: props.texts,
      review,
      signal,
      // T3's way to start a writing. Without one, a map stored earlier is still read.
      client,
      ...(again && { again }),
    }),
  );
  const { asking, phase, again } = state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the host for the written map once per review and per retry, and stops listening when either changes.
  useEffect(() => {
    if (phase !== "asking") return;
    const controller = new AbortController();
    const tell = (answer: ReturnType<typeof heard>) => {
      // A request this screen gave up on has nothing to say to it.
      if (controller.signal.aborted) return;
      before.current = section.current?.getBoundingClientRect().bottom ?? null;
      dispatch({ type: "answer", asking, answer, engaged: engaged() });
    };
    ask(controller.signal, again).then(
      (result) => tell(heard(result)),
      () =>
        tell({
          failure: {
            message: "A written map could not be made. This one is drawn from the files.",
            retryable: true,
          },
        }),
    );
    return () => controller.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- One asking is one request; what it reads is the review as it stands when it is sent.
  }, [asking, phase, again]);

  // News that changes the map's height must not push the list along under a reader who is in it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds the reader's place in the list, which only the laid-out page can measure.
  useLayoutEffect(() => {
    const element = section.current;
    const was = before.current;
    before.current = null;
    if (!element || was === null) return;
    // Measured, not worked out: some browsers have already put the list back by now.
    const pushed = element.getBoundingClientRect().bottom - was;
    if (pushed === 0) return;
    const around = scroller(element);
    const frame =
      around === element.ownerDocument.scrollingElement
        ? { top: 0, height: element.ownerDocument.defaultView?.innerHeight ?? 0 }
        : around.getBoundingClientRect();
    // A reader at the top has the map in front of them, and it stays. One who has scrolled keeps
    // whichever they see more of where it is: the map, or what follows it.
    if (around.scrollTop > 8 && was < frame.top + frame.height / 2) around.scrollTop += pushed;
  });

  const written = state.shown === "written" ? state.written : null;
  const doc = written?.doc ?? fromFiles;
  const line = mapLine(state);
  const pick = (source: MapSource) => {
    touched.current = scope;
    dispatch({ type: "pick", source });
  };
  if (!doc && line.kind === "none") return null;

  return (
    <section ref={section} className={styles.tour} aria-label="Map of this change">
      {doc && (
        <Player
          // Another map starts its own tour from the whole change.
          key={`${scope}\u0000${written ? "written" : "files"}`}
          doc={doc}
          changed={changed}
          onFile={props.onFile}
          onTouch={() => {
            touched.current = scope;
          }}
        />
      )}
      {line.kind !== "none" && (
        <div className={styles.foot}>
          <div className={styles.source} role="status">
            {line.kind === "writing" && (
              <p>A written map of this change is being made. Until then, this one is drawn from the files.</p>
            )}
            {line.kind === "failed" && <p>{line.message}</p>}
            {line.kind === "offered" && <p>A written map is ready. This one is drawn from the files.</p>}
            {line.kind === "written" && written && (
              <>
                <p>
                  {written.writer ? `Written by ${written.writer}.` : "Written by a model."}
                  {written.uncovered.length === 0 && " Every changed file is on it."}
                </p>
                {written.uncovered.length > 0 && (
                  <details className={styles.missing}>
                    <summary>
                      {plural(written.uncovered.length, "changed file")}{" "}
                      {written.uncovered.length === 1 ? "is" : "are"} not on it
                    </summary>
                    <ul>
                      {written.uncovered.map((path) => (
                        <li key={path}>
                          <a
                            className={styles.place}
                            href="#files"
                            title={path}
                            onClick={(event) => {
                              event.preventDefault();
                              touched.current = scope;
                              props.onFile(path);
                            }}
                          >
                            {baseName(path)}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )}
          </div>
          {line.kind === "failed" && line.retry && (
            <button type="button" className={styles.button} onClick={() => dispatch({ type: "retry" })}>
              Try again
            </button>
          )}
          {state.written && fromFiles && (
            <div className={styles.switch} role="group" aria-label="Which map">
              <button type="button" aria-pressed={state.shown === "written"} onClick={() => pick("written")}>
                Written
              </button>
              <button type="button" aria-pressed={state.shown === "files"} onClick={() => pick("files")}>
                From the files
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
