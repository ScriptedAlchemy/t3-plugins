import * as S from "effect/Schema";
import sixteen from "./examples/board-16.json" with { type: "json" };
import fortyEight from "./examples/board-48.json" with { type: "json" };
import type { Measure } from "./graph.ts";
import type { Board, Task } from "./model.ts";
import { read, StoredBoard } from "./stored.ts";
import { noon } from "./testing.ts";

/** Plans to draw, for the unit tests. Nothing that ships imports them. */
const decode = S.decodeUnknownSync(StoredBoard);
export const board16: Board = read(decode(sixteen));
export const board48: Board = read(decode(fortyEight));

/** The same plan before anyone started on it. */
export const untouched = (board: Board): Board => ({
  ...board,
  tasks: board.tasks.map(({ id, waveId, title, brief, owner, needs }) => ({
    ...{ id, waveId, title, brief, owner, needs },
    ...{ attempt: 0, progress: { is: "todo" as const } },
  })),
});

/** Numbers that look random and are the same in every run. */
export function numbers(seed: number) {
  let at = seed;
  return (below: number) => {
    at = (at * 48271) % 2147483647;
    return at % below;
  };
}

/**
 * A plan made the way the 48 tasks were: stages of eight, one to three needs from the stage before, some
 * from two back and some inside the stage. The first two fifths are done and the next stage is at work.
 */
export function generated(amount: number, seed = 11): Board {
  const pick = numbers(seed);
  const tasks: Task[] = [];
  for (let at = 0; at < amount; at += 1) {
    const stage = Math.floor(at / 8);
    const needs = new Set<string>();
    const from = (back: number, below = 8) => `t${(stage - back) * 8 + pick(below)}`;
    if (stage > 0) for (let left = 1 + pick(3); left > 0; left -= 1) needs.add(from(1));
    if (stage > 1 && pick(4) === 0) needs.add(from(2));
    if (at % 8 && pick(4) === 0) needs.add(from(0, at % 8));
    const { title, brief, owner } = board48.tasks[at % 48]!;
    const run = { receipt: `r${at}`, evidence: "Did it." };
    const done = Math.floor((amount / 8) * 0.4);
    tasks.push({
      ...{ id: `t${at}`, waveId: `s${stage}`, title, brief, owner, needs: [...needs] },
      ...{ attempt: stage > done ? 0 : 1, since: noon },
      progress:
        stage < done
          ? { is: "done", ...run }
          : stage > done || at % 8 > 4
            ? { is: "todo" }
            : at % 8
              ? { is: "working", receipt: run.receipt }
              : { is: "reported", ...run },
    });
  }
  const waves = Array.from({ length: Math.ceil(amount / 8) }, (_, at) => ({
    ...{ id: `s${at}`, title: `Stage ${at + 1}` },
  }));
  return { ...board48, title: `${amount} tasks`, waves, tasks };
}
export const board200 = generated(200);

/** Every letter is as wide as the widest in a usual font is on average, so any machine gets the same map. */
export const fixed: Measure = (text, font) => [...text].length * (font === "title" ? 6.5 : 5.8);
