import { acceptEffect, redoEffect } from "./board.ts";
import { asksFor } from "./lists.ts";
import type { Action, Board, Task } from "./model.ts";

/** One answer that the person can give. */
export interface Choice {
  readonly label: string;
  /** What it leads to, read before anyone presses it. */
  readonly leads?: string | undefined;
  readonly recommended?: boolean;
  /** It means nothing without words, and this asks for them. */
  readonly needs?: string;
  /** What to call it once it is sent. */
  readonly past: string;
  readonly act: (note: string) => Action;
}
/** The one card for everything that is the person's to decide. */
interface Card {
  readonly title: string;
  /** Why nobody else could settle it. */
  readonly why: string;
  readonly context?: string | undefined;
  readonly choices: readonly Choice[];
}

export function cardFor(board: Board, task: Task): Card | undefined {
  const is = asksFor(board, task);
  const { question, outside, attempt } = task;
  const choice = (asked: string, label: string, more: Partial<Choice> = {}): Choice => ({
    ...{ label, past: "Answered" },
    ...more,
    act: (note) => ({
      ...{ type: "answer", taskId: task.id, asked, choice: label },
      ...(note.trim() && { note: note.trim() }),
    }),
  });
  switch (is) {
    case "question": {
      const { at, text, why, context, options, recommend } = question!;
      const given = options.map(({ label, leads }) =>
        choice(at, label, { leads, recommended: label === recommend }),
      );
      const other = choice(at, "Something else", { needs: "Say what you want instead" });
      return { title: text, why, context, choices: [...given, other] };
    }
    case "permission":
      return {
        title: `May an agent do this? ${outside}`,
        why: "It cannot be undone or leaves this machine.",
        choices: [
          choice("permission", "Allow", { leads: "Exactly this, once.", past: "Allowed" }),
          choice("permission", "Do not allow", {
            leads: "The coordinator drops it or finds another way.",
          }),
        ],
      };
    case "result":
      return {
        title: "Accept this result?",
        why: "You check every result of this plan.",
        choices: [
          choice(`result-${attempt}`, "Accept", {
            leads: acceptEffect(board, task),
            past: "Accepted",
          }),
          choice(`result-${attempt}`, "Send back", {
            leads: "The next attempt gets your reason.",
            needs: "What has to change",
            past: "Sent back",
          }),
        ],
      };
    default:
      return undefined;
  }
}

/** The person's way to step in: any result or finished task can be done again. */
export const redoCard = (board: Board, task: Task): Choice => ({
  label: "Do it again",
  leads: redoEffect(board, task),
  needs: "What has to change",
  past: "Goes back",
  act: (reason) => ({
    type: "redo",
    taskId: task.id,
    attempt: task.attempt,
    reason: reason.trim(),
  }),
});
