import * as Result from "effect/Result";
import * as S from "effect/Schema";
import type {
  PluginScreenItem,
  PluginScreenParameters,
  PluginScreenPresentation,
  PluginScreenRequest,
  PluginScreenView,
} from "t3_api/feature";
import {
  count,
  decidedBy,
  dependents,
  findTask,
  findWave,
  looks,
  madeBy,
  redoEffect,
  shortSha,
  statusLine,
  stopReason,
  survey,
  tasksIn,
  type State,
  type Survey,
} from "./board.ts";
import { Action, type Artifact, type Board, type Task } from "./model.ts";
import { placeWords } from "./place.ts";
import { act, domain, screens } from "./release.ts";

type Section = PluginScreenView["sections"][number];
type Request = Pick<PluginScreenRequest, "screenId" | "parameters">;
type Link = Extract<PluginScreenItem, { kind: "link" }>;
type Change = { readonly actions: readonly Action[]; readonly message: string };

const preview = 6;
const pageSize = 25;

const clip = (value: string, length: number) => {
  const flat = value.replace(/\s+/g, " ").trim();
  if (flat.length <= length) return flat;
  // Never end inside a surrogate pair.
  return `${flat
    .slice(0, length - 1)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
};
const text = (parameters: PluginScreenParameters, id: string) => {
  const value = parameters[id];
  return typeof value === "string" ? value.trim() : "";
};
const whole = (value: string) => (/^\d{1,6}$/.test(value) ? Number(value) : 0);

/** The server does not know the phone's time zone, so it names a distance instead of a clock time. */
export function distance(iso: string, now: string) {
  const minutes = Math.round((Date.parse(iso) - Date.parse(now)) / 60_000);
  const size = Math.abs(minutes);
  if (Number.isNaN(size)) return iso;
  if (size < 1) return "now";
  const amount =
    size < 60
      ? count(size, "minute")
      : size < 2880
        ? count(Math.round(size / 60), "hour")
        : count(Math.round(size / 1440), "day");
  return minutes > 0 ? `in ${amount}` : `${amount} ago`;
}

const say = (value: string, presentation?: PluginScreenPresentation): PluginScreenItem => ({
  kind: "text",
  text: value,
  ...(presentation ? { presentation } : { tone: "muted" }),
});
const link = (
  label: string,
  screenId: string,
  parameters: PluginScreenParameters,
  presentation: PluginScreenPresentation,
): Link => ({ kind: "link", label: clip(label, 200), screenId, parameters, presentation });
const command = (label: string, parameters: PluginScreenParameters): PluginScreenItem => ({
  kind: "command",
  label,
  domainId: domain.localId,
  commandId: act.localId,
  parameters,
});
const group = (title: string, items: readonly PluginScreenItem[], footer?: string): Section[] =>
  items.length ? [{ title, items: [...items], ...(footer && { footer }) }] : [];

const signs = {
  asks: { icon: "message", status: "warning" },
  working: { icon: "activity", status: "active" },
  todo: { icon: "clock", status: "neutral" },
  done: { icon: "check", status: "positive" },
} as const satisfies Readonly<Record<State, PluginScreenPresentation>>;

function row(view: Survey, task: Task, badge = true): Link {
  const state = view.state(task);
  const more = [view.who(task), view.story(task)].filter(Boolean).join(" · ");
  return link(
    task.title,
    screens.task,
    { task: task.id },
    {
      ...signs[state],
      ...(badge && { badge: looks[state].label }),
      ...((more || !badge) && { detail: clip(more || looks[state].label, 300) }),
    },
  );
}

const filters = ["asks", "working", "todo"] as const;
const isFilter = (id: string): id is (typeof filters)[number] => filters.some((one) => one === id);
/** What needs a person keeps the order the map uses. */
const filtered = (view: Survey, id: (typeof filters)[number]) =>
  id === "asks" ? view.questions : view.withState(id);

/** The one press that gets a plan going, or going again. */
const go = ({ board, phase }: Survey): PluginScreenItem[] =>
  board.coordinator && (phase === "ready" || phase === "stopped")
    ? [command(phase === "ready" ? "Start the plan" : "Continue", { do: "start" })]
    : [];

function home(view: Survey): PluginScreenView {
  const { board, now, phase } = view;
  if (!board.tasks.length) {
    const planning = phase === "planning";
    return {
      sections: [
        {
          items: [
            say(planning ? "Making a plan" : "No plan yet", {
              icon: planning ? "activity" : "branch",
              status: planning ? "active" : "neutral",
              detail: planning
                ? "Tasks appear here as the agent adds them. Nothing starts until you say so."
                : "Say what you want done in a thread. Choose Plan with Foreman from the + menu there. Nothing starts until you say so.",
            }),
          ],
        },
      ],
    };
  }
  const { text: how, need } = statusLine(view);
  const notes: Partial<Record<typeof phase, string>> = {
    planning: "A plan is being made. You can start once it is complete.",
    ready: "The plan is ready.",
    stopped: stopReason(board),
    running: view.needs ? "" : "Nothing waits on you.",
  };
  const note = board.going && board.planning ? "The plan is being changed." : notes[phase];
  const shown = (id: (typeof filters)[number]) => {
    const tasks = filtered(view, id);
    return group(looks[id].label, [
      ...tasks
        .slice(0, preview)
        .map((task) => (id === "asks" ? question(task) : row(view, task, false))),
      ...(tasks.length > preview
        ? [
            link(
              `Show all ${tasks.length}`,
              screens.tasks,
              { show: id },
              { icon: "group", status: "neutral" },
            ),
          ]
        : []),
    ]);
  };
  const done = phase === "done";
  const later = board.at !== null && Date.parse(board.at) > Date.parse(now) ? board.at : null;
  return {
    sections: [
      {
        items: [
          say(board.title, {
            icon: done ? "check" : "branch",
            status: done ? "positive" : need ? "warning" : "active",
            detail: [how, need].filter(Boolean).join(" · "),
          }),
          ...go(view),
        ],
        ...(note && { footer: note }),
      },
      ...filters.flatMap(shown),
      ...group(
        "Stages",
        board.waves.map((wave, index) => {
          const tasks = tasksIn(board, wave.id);
          const finished = tasks.filter((task) => view.state(task) === "done").length;
          const all = tasks.length > 0 && finished === tasks.length;
          return link(
            wave.title,
            screens.tasks,
            { stage: wave.id },
            {
              icon: all ? "check" : "group",
              status: all ? "positive" : "neutral",
              detail: `Stage ${index + 1} · ${finished} of ${tasks.length} done`,
            },
          );
        }),
      ),
      ...(done
        ? [
            ...group(
              "What was made",
              madeBy(board)
                .slice(0, 50)
                .map(({ item, task }) => made(view, item, task)),
            ),
            ...group(
              "Came back",
              board.tasks.filter(({ sentBack }) => sentBack).map((task) => row(view, task, false)),
            ),
          ]
        : [
            {
              items: [
                link(
                  "Options",
                  screens.pace,
                  {},
                  {
                    icon: "clock",
                    status: board.paused ? "warning" : "neutral",
                    detail: board.paused
                      ? "Paused"
                      : later
                        ? `Starts ${distance(later, now)}`
                        : `Up to ${count(board.capacity, "agent")} at once${view.most > board.capacity ? " here" : ""}`,
                  },
                ),
              ],
            },
          ]),
    ],
  };
}

function made(view: Survey, item: Artifact, task: Task): PluginScreenItem {
  const [title, detail] =
    item.kind === "pull-request"
      ? [`Pull request #${item.number}`, item.url]
      : item.kind === "commit"
        ? [item.title, shortSha(item)]
        : item.kind === "file"
          ? [item.path.split(/[\\/]/).at(-1) || item.path, item.path]
          : [item.title, item.url];
  return say(clip(title, 200), {
    icon: item.kind === "file" ? "group" : "branch",
    status: "neutral",
    detail: clip([view.who(task), detail].filter(Boolean).join(" · "), 500),
  });
}

function taskList(view: Survey, parameters: PluginScreenParameters): PluginScreenView | string {
  const wave = findWave(view.board, text(parameters, "stage"));
  const show = text(parameters, "show");
  if (!wave && !isFilter(show)) return "This stage is no longer in the plan.";
  const tasks = wave ? tasksIn(view.board, wave.id) : isFilter(show) ? filtered(view, show) : [];
  const last = Math.max(0, Math.ceil(tasks.length / pageSize) - 1);
  const page = Math.min(whole(text(parameters, "page")), last);
  const left = tasks.length - (page + 1) * pageSize;
  return {
    title: clip(wave?.title ?? (isFilter(show) ? looks[show].label : "Tasks"), 120),
    sections: [
      {
        items: [
          ...tasks
            .slice(page * pageSize, (page + 1) * pageSize)
            .map((task) => row(view, task, !!wave)),
          ...(tasks.length ? [] : [say("No tasks here.")]),
          ...(left > 0
            ? [
                link(
                  "More tasks",
                  screens.tasks,
                  { ...parameters, page: String(page + 1) },
                  { icon: "refresh", status: "neutral", detail: `${left} left` },
                ),
              ]
            : []),
        ],
      },
    ],
  };
}

const words = (title: string, content: string | undefined): Section[] =>
  content ? [{ title, items: [{ kind: "text", text: content }] }] : [];
const note = (label: string, placeholder: string): PluginScreenItem => ({
  ...{ kind: "text-input", id: "note", label, value: "", placeholder },
});

/**
 * An open question in one line. It opens T3's own card. A T3 Code that cannot do that follows the link to
 * the task, which says where to answer.
 */
function question(task: Task): Link {
  const { text, threadId, requestId } = task.asked!;
  const detail = clip(`About “${task.title}”. Answer it in the chat.`, 300);
  return {
    ...link(text, screens.task, { task: task.id }, { ...signs.asks, detail }),
    request: { threadId, requestId } as NonNullable<Link["request"]>,
  };
}

function taskDetail(view: Survey, task: Task): PluginScreenView {
  const { board } = view;
  const state = view.state(task);
  const { progress, decision } = task;
  const result = progress.is === "reported" || progress.is === "done" ? progress : undefined;
  const done = progress.is === "done" ? decision : undefined;
  const { asked } = task;
  const needs = board.tasks.filter(({ id }) => task.needs.includes(id));
  return {
    sections: [
      {
        items: [
          say(task.title, {
            ...signs[state],
            badge: looks[state].label,
            detail: clip(
              [view.detail(task), view.name(task), findWave(board, task.waveId)?.title]
                .filter(Boolean)
                .join(" · "),
              300,
            ),
          }),
        ],
      },
      ...group("Needs you", state === "asks" ? [question(task)] : []),
      ...words(done ? "Result" : "What the worker reports", result?.evidence),
      ...words("What was checked", done?.checked),
      ...words("Not tested", done?.untested),
      ...words("Accepted by", done && decidedBy(task)),
      ...words("Machine", task.place && placeWords(task.place)),
      ...words("You answered", asked?.choice && `${asked.text}\n${asked.choice}`),
      ...group(
        "Made",
        (result?.made ?? []).map((item) => made(view, item, task)),
      ),
      ...words(
        task.sentBack?.times === 1 ? "Came back once" : `Came back ${task.sentBack?.times} times`,
        task.sentBack?.reason,
      ),
      ...group(
        "Needs",
        needs.map((need) => row(view, need)),
      ),
      ...group(
        "Unlocks",
        dependents(board, task.id)
          .slice(0, pageSize)
          .map((next) => row(view, next)),
      ),
      ...(result && state !== "asks"
        ? [
            {
              title: "Not right?",
              items: [
                note("Reason", "What has to change"),
                command("Do it again", {
                  do: "redo",
                  task: task.id,
                  attempt: String(task.attempt),
                }),
              ],
              footer: clip(redoEffect(board, task), 500),
            },
          ]
        : []),
      ...group("Brief", [{ kind: "text", text: task.brief }]),
    ],
  };
}

const delays = { 30: "30 minutes", 60: "1 hour", 180: "3 hours", 480: "8 hours", 1440: "1 day" };

function pace({ board, now }: Survey): PluginScreenView {
  const times = Object.entries(delays).map(([value, label]) => ({ value, label: `In ${label}` }));
  const sizes = Array.from({ length: 32 }, (_, index) => ({
    value: String(index + 1),
    label: count(index + 1, "agent"),
  }));
  const later = board.at !== null && Date.parse(board.at) > Date.parse(now) ? board.at : null;
  return {
    sections: [
      {
        items: [
          say(board.paused ? "New work is paused" : "New work can start", {
            icon: board.paused ? "warning" : "activity",
            status: board.paused ? "warning" : "active",
            detail: "Agents that already started keep working.",
          }),
          board.paused
            ? command("Resume", { do: "resume" })
            : command("Pause new work", { do: "pause" }),
        ],
      },
      {
        title: "At once",
        items: [
          {
            kind: "choice",
            id: "capacity",
            label: "Agents",
            value: String(board.capacity),
            options: [sizes[0]!, ...sizes.slice(1)],
          },
          command("Save", { do: "capacity" }),
        ],
      },
      {
        title: "Checks",
        items: [
          say(board.reviews ? "You check every result" : "Foreman checks the results", {
            icon: "check",
            status: "neutral",
            detail: board.reviews
              ? "Each one waits for you."
              : "You are asked only what it cannot settle.",
          }),
          command(board.reviews ? "Let Foreman check" : "Check them myself", {
            do: "reviews",
            by: board.reviews ? "coordinator" : "user",
          }),
        ],
      },
      {
        title: "Start later",
        items: [
          ...(later
            ? [
                say(`Starts ${distance(later, now)}`, {
                  icon: "clock",
                  status: board.scheduleReceipt ? "positive" : "warning",
                  detail: board.scheduleReceipt
                    ? "T3 wakes the thread then."
                    : "T3 has no wake-up for it yet.",
                }),
                command("Clear start time", { do: "clear" }),
              ]
            : []),
          {
            kind: "choice",
            id: "delay",
            label: "Start",
            value: "60",
            options: [times[0]!, ...times.slice(1)],
          },
          command("Set start time", { do: "delay" }),
        ],
      },
    ],
  };
}

/** A string is a problem to show. */
export function screenView(
  { screenId, parameters }: Request,
  board: Board,
  now: string,
): PluginScreenView | string {
  // The server does not know the phone's time zone, so it names a distance instead of a clock time.
  const view = survey(board, now, distance);
  switch (screenId) {
    case screens.home:
      return home(view);
    case screens.tasks:
      return taskList(view, parameters);
    case screens.task: {
      const task = findTask(board, text(parameters, "task"));
      return task ? taskDetail(view, task) : "This task is no longer in the plan.";
    }
    case screens.pace:
      return pace(view);
    default:
      return "Foreman has no such screen.";
  }
}

const isAction = S.is(Action);
const goesOn = "Foreman goes on by itself.";

/** Turns a screen's entries into the actions the map and agents use, so one set of rules decides. */
export function screenActions(
  parameters: PluginScreenParameters,
  board: Board,
  now: string,
): Result.Result<Change, string> {
  const field = (id: string) => text(parameters, id);
  const change = (message: string, action: unknown) =>
    isAction(action)
      ? Result.succeed<Change>({ message, actions: [action] })
      : Result.fail("That entry is too long or out of range. Change it and try again.");

  switch (field("do")) {
    case "redo": {
      const task = findTask(board, field("task"));
      if (!task || String(task.attempt) !== field("attempt"))
        return Result.fail("This task has changed. Go back and open it again.");
      if (!field("note")) return Result.fail("Write what has to change first.");
      return change(`It goes back. ${goesOn}`, {
        ...{ type: "redo", taskId: task.id, attempt: task.attempt, reason: field("note") },
      });
    }
    case "start":
      return change(goesOn, { type: "start", threadId: board.coordinator?.threadId });
    case "reviews":
      return change(
        field("by") === "user" ? "You check every result." : "Foreman checks the results.",
        { type: "reviews", by: field("by") },
      );
    case "capacity":
      return change("Saved.", {
        type: "configure",
        title: board.title,
        capacity: whole(field("capacity")),
      });
    case "pause":
      return change("New work is paused.", { type: "pause", paused: true });
    case "resume":
      return change(`New work can start again. ${goesOn}`, { type: "pause", paused: false });
    case "clear":
      return change("Start time cleared.", { type: "schedule", at: null });
    case "delay": {
      const minutes = whole(field("delay"));
      if (!Object.hasOwn(delays, minutes)) return Result.fail("Choose a start time.");
      const at = new Date(Date.parse(now) + minutes * 60_000).toISOString();
      return change(`Start time set. ${goesOn}`, {
        type: "schedule",
        at,
      });
    }
    default:
      return Result.fail("Foreman cannot do that.");
  }
}
