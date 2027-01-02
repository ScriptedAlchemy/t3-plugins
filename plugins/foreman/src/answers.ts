import { isOfficial, isOpen, permissionText } from "./lists.ts";
import type { Board, Task } from "./model.ts";
import { historyLimit } from "./outcome.ts";

/** What T3's own record says about a question that is no longer open. */
export type Heard =
  | {
      readonly is: "answered";
      /** T3 knows that a person signed in to it answered. */
      readonly byPerson: boolean;
      readonly replies: readonly { readonly question: string; readonly answer: string }[];
    }
  | { readonly is: "dismissed"; readonly byPerson: boolean }
  /** T3 has no such question. */
  | { readonly is: "unknown" };

const clip = (text: string) => text.trim().slice(0, 2048).trim();

/**
 * Takes over what T3 recorded for the questions that `threadId` asked. This is the only way a permission
 * or the person's verdict on a result gets onto the board: the question has to be Foreman's own, word for
 * word, and a person has to have answered it. Undefined when nothing changed.
 */
export function hear(
  board: Board,
  threadId: string,
  heard: ReadonlyMap<string, Heard>,
  now: string,
): Board | undefined {
  const notes: Board["history"][number][] = [];
  const tasks = board.tasks.map((task): Task => {
    const { asked, ...rest } = task;
    const record = asked && isOpen(task) && asked.threadId === threadId && heard.get(asked.requestId);
    if (!record) return task;
    const note = (message: string) => void notes.push({ at: now, message, taskId: task.id });
    const official = isOfficial(task, asked.text);
    if (record.is === "answered") {
      const exact = record.replies.find(({ question }) => question === asked.text);
      if (official && (!record.byPerson || !exact)) {
        note(`Only the user can answer this, so it is asked again: ${asked.text}`);
        return rest;
      }
      const answer = clip(exact?.answer ?? record.replies.map(({ answer }) => answer).join(" "));
      note(`The user answered ${task.id}: ${answer}`);
      const next: Task = { ...task, asked: { ...asked, choice: answer || "No words" }, returns: 0 };
      if (!official) return next;
      if (asked.text === (task.outside && permissionText(task.outside)))
        return answer === "Allow" ? { ...next, allowed: "Allowed" } : next;
      return answer === "Accept"
        ? { ...next, decision: { by: "user", accepted: true, at: now } }
        : next;
    }
    if ((official || task.place?.missing) && record.is === "dismissed" && record.byPerson) {
      note(`The user dismissed the question about ${task.id}.`);
      return { ...task, asked: { ...asked, choice: "Dismissed without an answer" } };
    }
    note(`No answer comes for ${task.id}: ${asked.text}`);
    return rest;
  });
  if (!notes.length) return undefined;
  return { ...board, tasks, history: [...board.history, ...notes].slice(-historyLimit) };
}
