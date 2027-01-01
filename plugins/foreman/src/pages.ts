import type { Board, Task } from "./model.ts";

export const pageKeys = ["part0", "part1", "part2", "part3"] as const;

const pageBudget = 56_000;
const historyBudget = 24_000;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export function split(board: Board): Board[] | undefined {
  const { tasks, ...program } = board;
  let history = board.history;
  while (history.length > 1 && bytes(history) > historyBudget) history = history.slice(1);
  const first = { ...program, tasks: [], history };
  if (bytes(first) > pageBudget) return;
  const pages: Board[] = [];
  let page: Task[] = [];
  let size = bytes(first);
  for (const task of tasks) {
    const cost = bytes(task) + 1;
    if (size + cost > pageBudget) {
      pages.push({ ...first, tasks: page, history: pages.length ? [] : history });
      if (pages.length >= pageKeys.length) return;
      page = [];
      size = bytes({ ...first, history: [] });
    }
    if (size + cost > pageBudget) return;
    page.push(task);
    size += cost;
  }
  pages.push({ ...first, tasks: page, history: pages.length ? [] : history });
  return pages;
}

export function join(pages: readonly Board[]): Board {
  const [first] = pages;
  if (!first) throw new Error("Missing first page");
  return { ...first, tasks: pages.flatMap((page) => page.tasks) };
}
