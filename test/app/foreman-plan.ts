import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { api, firstCommit, say, stage } from "./foreman-board.ts";
import { names, type Orders, type Script } from "./foreman-journey-agent.ts";
import type { start, Thread } from "./host.ts";
import { firstEvent, rpc } from "./rpc.ts";

/** What the journeys share: a project whose chat runs a plan, and a way to wait for its end. */

export const make = (id: string, orders: Partial<Orders> = {}, needs: string[] = [], more = {}) => ({
  ...{ type: "task", id, title: `Make ${id}`, waveId: "W1", owner: "fixture", needs },
  brief: `Orders: ${JSON.stringify({ file: `${id}.txt`, ...orders })}`,
  ...more,
});

/** What the thread list, the phone's list and push say that a chat waits for. */
export async function waiting(thread: Thread) {
  const list = await firstEvent(thread, "orchestration.subscribeShell", {}, "snapshot");
  const row = list.threads.find(({ id }: { id: string }) => id === thread.scope.threadId);
  return row.pendingRuntimeRequest;
}
/** Answers it there, as a signed-in person, with no panel open. */
export async function answer(thread: Thread, choice: string) {
  const { threadId } = thread.scope;
  const { id: requestId } = await waiting(thread);
  await rpc(thread, "orchestration.dispatchCommand", {
    ...{ type: "runtime-request.respond", commandId: randomUUID(), threadId, requestId },
    answers: { "0": choice },
  });
}

type Progress = { is: string; threadId?: string; evidence?: string };
export type Task = { id: string; attempt: number; allowed?: string; progress: Progress; place?: { reason: string; machine?: { environmentId: string; label: string; branch: string } } };

export function planner(app: () => Awaited<ReturnType<typeof start>>) {
  let opened: Promise<unknown> = Promise.resolve();
  /** One after the other, because each chat is started by its own process on T3's database. */
  function open(title: string, files?: Record<string, string>) {
    const next = opened.then(() => app().open(title, files));
    opened = next.catch(() => {});
    return next;
  }
  /** A project with one commit, a file the person has not committed, and a chat that runs the plan. */
  async function begin(name: string | { name: string; files: Record<string, string> }, script: Script, ...tasks: object[]) {
    const { name: title, files } = typeof name === "string" ? { name, files: undefined } : name;
    const thread = await open("journey-" + title, files);
    const { page, workspaceRoot, scope } = thread;
    page.setDefaultTimeout(20_000);
    await firstCommit(thread);
    await writeFile(join(workspaceRoot, "draft.txt"), "half a thought\n");
    await page.getByText("ACP fixture replied", { exact: true }).first().waitFor();
    const configure = { type: "configure", title, capacity: 2 };
    const plan = [configure, { type: "wave", id: "W1", title: "Build" }, ...tasks];
    await stage(thread, ...plan, { type: "planning", on: false });
    await writeFile(join(workspaceRoot, ".git", names.script), JSON.stringify(script));

    // A restart gives the plugin a new address, so each read asks for it.
    const tasksNow = async (): Promise<Task[]> => (await (await api(thread)).read()).board.tasks;
    const runs = async (threadId = scope.threadId): Promise<{ status: string }[]> =>
      (await rpc(thread, "orchestration.getThreadProjection", { threadId })).runs;
    return {
      thread,
      tasks: tasksNow,
      runs,
      say: (text: string) => say(page, text),
      /** Waits until the work is done. It may take long, but something has to happen every minute. */
      async done(only?: string) {
        let last = "";
        let changed = Date.now();
        for (;;) {
          const tasks = (await tasksNow()).filter(({ id }) => !only || id === only);
          if (tasks.every(({ progress }) => progress.is === "done")) return tasks;
          const now = JSON.stringify(tasks);
          if (now !== last) [last, changed] = [now, Date.now()];
          if (Date.now() - changed > 60_000) {
            const how = tasks.map(({ id, progress }) => `${id} ${progress.is}`).join(", ");
            const text = await page.getByText(/^Error: /).allInnerTexts();
            const { board } = await (await api(thread)).read();
            const { runs, subagents } = await rpc(thread, "orchestration.getThreadProjection", {
              threadId: scope.threadId,
            });
            const turns = runs.map(
              ({ ordinal, status, userMessageId, completedAt, queueHeld }: Record<string, unknown>) =>
                ({ ordinal, status, userMessageId, completedAt, queueHeld }),
            );
            const state = { turns, subagents, tasks, woken: board.woken ?? null, coordinator: board.coordinator };
            throw new Error(
              `Nobody went on for a minute after a ${turns.at(-1)?.status} run: ${how}. ${text}\n` +
              JSON.stringify(state, null, 2),
            );
          }
          await sleep(1_000);
        }
      },
      /** Every prompt that any agent of this project got since the plan was written. */
      prompts: async (): Promise<string[]> =>
        (await readFile(join(workspaceRoot, ".git", names.prompts), "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
    };
  }
  return begin;
}
