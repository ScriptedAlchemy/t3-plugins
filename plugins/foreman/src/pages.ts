import type { StoredBoard } from "./stored.ts";

type StoredTask = StoredBoard["tasks"][number];

export const pageKeys = ["part0", "part1", "part2", "part3"] as const;

const pageBudget = 56_000;
const historyBudget = 24_000;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export function split(board: StoredBoard): StoredBoard[] | undefined {
  const { tasks, ...program } = board;
  let history = board.history;
  while (history.length > 1 && bytes(history) > historyBudget) history = history.slice(1);
  const first = { ...program, tasks: [], history };
  if (bytes(first) > pageBudget) return;
  const pages: StoredBoard[] = [];
  let page: StoredTask[] = [];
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

/** Puts the tasks of every page, saved or read, behind the first page's program. */
export function join<Task, Page extends { readonly tasks: readonly Task[] }>(
  pages: readonly Page[],
): Page {
  const [first] = pages;
  if (!first) throw new Error("Missing first page");
  return { ...first, tasks: pages.flatMap((page) => page.tasks) };
}
