import { createRoot } from "react-dom/client";
import { board16, board48, untouched } from "../src/examples.ts";
import { Foreman } from "../src/Foreman.tsx";
import css from "../src/foreman.module.css";
import type { Board } from "../src/model.ts";

/** Draws the real map without T3, to look at it. One of these is inlined into each page by build.ts. */
const cases: Readonly<Record<string, () => Board>> = {
  "16": () => board16,
  "16-selected": () => board16,
  "48": () => board48,
  "16-ready": () => {
    const { going: _, ...board } = untouched(board16);
    return board;
  },
  /** A stage that has no task yet. */
  "16-empty": () => ({
    ...board16,
    waves: [
      ...board16.waves.slice(0, 3),
      { id: "soak", title: "Soak test" },
      ...board16.waves.slice(3),
    ],
  }),
  "16-done": () => ({
    ...board16,
    tasks: board16.tasks.map(({ asked: _, ...task }) => ({
      ...task,
      progress: { is: "done", receipt: task.id, evidence: "Checklist complete." },
      decision: { by: "coordinator", accepted: true, at: "2027-01-01T12:00:00.000Z" },
    })),
  }),
};
const { dataset } = document.documentElement;
const name = dataset["case"]!;
/** The work started a few minutes before the page opened. */
const recent = (board: Board): Board => ({
  ...board,
  tasks: board.tasks.map((task, at) => ({
    ...task,
    since: new Date(Date.now() - (2 + (at % 5) * 3) * 60_000).toISOString(),
  })),
});
const host = document.querySelector<HTMLElement>("#root")!;
// No page unit: the tool that draws these gives the page the height of its content.
const width = Number(dataset["width"]);
const size = () => {
  host.style.height = `${host.clientWidth < 460 ? 844 : 900}px`;
  if (!width) return;
  // Exactly as wide as the plugin is in T3, and made smaller as a picture if it must be.
  const scale = Math.min(1, document.body.clientWidth / width);
  host.style.width = `${width}px`;
  host.style.transformOrigin = "0 0";
  host.style.transform = `scale(${scale})`;
  document.body.style.height = `${900 * scale}px`;
  document.body.style.overflow = "hidden";
};
size();
addEventListener("resize", size);
const root = createRoot(host);
const draw = (board: Board) =>
  root.render(
    <div className={css.shell}>
      <Foreman
        board={board}
        busy={false}
        send={async () => true}
        opener={{ can: () => true, open: () => {} }}
        threadId="preview"
      />
    </div>,
  );
const first = recent(cases[name]!());
draw(first);
/** To see how the map moves on: the work that runs is finished, and the question is answered. */
addEventListener("foreman-next", () =>
  draw({
    ...first,
    tasks: first.tasks.map(({ asked: _, ...task }) =>
      task.progress.is === "working"
        ? { ...task, progress: { is: "done", receipt: task.id, evidence: "Done." } }
        : task,
    ),
  }),
);
if (name === "16-selected") {
  const press = () => {
    const card = document.querySelector<HTMLElement>('[data-task="staging"]');
    if (card) card.click();
    else requestAnimationFrame(press);
  };
  press();
}
