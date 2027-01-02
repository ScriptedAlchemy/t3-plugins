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
import { cardFor, redoCard } from "./choices.ts";
import { runTitle } from "./coordinator.ts";
import { Action, type Artifact, type Board, type Task } from "./model.ts";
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
  const more = [view.who(task), view.detail(task)].filter(Boolean).join(" · ");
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

/** Only a message in a thread can get a plan going, so the phone says where to send one. */
const goHere = (view: Survey) =>
  `Choose ${runTitle} from the + menu in ${view.board.coordinator ? "the thread that runs the plan" : "a thread of this project"}.`;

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
    ready: `The plan is ready. ${goHere(view)}`,
    stopped: `${stopReason(board)} ${goHere(view)}`,
    running: view.needs ? "" : "Nothing waits on you.",
  };
  const note = board.going && board.planning ? "The plan is being changed." : notes[phase];
  const shown = (id: (typeof filters)[number]) => {
    const tasks = filtered(view, id);
    return group(looks[id].label, [
      ...tasks.slice(0, preview).map((task) => row(view, task, false)),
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
        ? group(
            "What was made",
            madeBy(board)
              .slice(0, 50)
              .map(({ item, task }) => made(view, item, task)),
          )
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
                        : `Up to ${count(board.capacity, "agent")} at once`,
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

/** The one card for everything that is the person's to decide, as a form. */
function question(view: Survey, task: Task): Section[] {
  const card = cardFor(view.board, task);
  if (!card) return [];
  const leads = card.choices.flatMap(({ label, leads: to }) => (to ? [`${label}: ${to}`] : []));
  return [
    {
      title: clip(card.title, 200),
      items: [
        ...(card.context ? [{ kind: "text" as const, text: card.context }] : []),
        // T3 draws every button alike, so one answer to pick beats several that are easy to mix up.
        {
          kind: "choice",
          id: "answer",
          label: "Answer",
          value: "",
          options: [
            { value: "", label: "Choose" },
            ...card.choices.map(({ label, recommended }, index) => ({
              value: String(index + 1),
              label: recommended ? `${label} (recommended)` : label,
            })),
          ],
        },
        note("Note", "Needed to send work back"),
        command("Confirm", { do: "answer", task: task.id, card: clip(card.title, 200) }),
      ],
      footer: clip([card.why, ...leads].join(" "), 500),
    },
  ];
}

function taskDetail(view: Survey, task: Task): PluginScreenView {
  const { board, now } = view;
  const state = view.state(task);
  const { progress, decision } = task;
  const result = progress.is === "reported" || progress.is === "done" ? progress : undefined;
  const done = progress.is === "done" ? decision : undefined;
  const answer = task.question?.answer;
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
      ...words(done ? "Result" : "What the worker reports", result?.evidence),
      ...question(view, task),
      ...words("What was checked", done?.checked),
      ...words("Not tested", done?.untested),
      ...words("Accepted by", done && decidedBy(task)),
      ...words(
        answer?.relayed ? "You said in the thread" : "You answered",
        answer && [answer.choice, answer.note].filter(Boolean).join(". "),
      ),
      ...group(
        "Made",
        (result?.made ?? []).map((item) => made(view, item, task)),
      ),
      ...(decision && !decision.accepted
        ? group("Came back", [
            say(clip(decision.reason ?? "", 500) || "No reason was written down.", {
              icon: "refresh",
              status: "warning",
              detail: distance(decision.at, now),
            }),
          ])
        : []),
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
/** No message can go out from here, and nobody else sends one yet. */
const saved = "It is saved for the thread that runs the plan.";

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
    case "answer": {
      const task = findTask(board, field("task"));
      const card = task && cardFor(board, task);
      if (!card || clip(card.title, 200) !== field("card"))
        return Result.fail("This question is no longer open. Go back and open the task again.");
      const choice = card.choices[whole(field("answer")) - 1];
      if (!choice) return Result.fail("Choose an answer first.");
      if (choice.needs && !field("note")) return Result.fail(`${choice.needs} first.`);
      return change(`${choice.past}. ${saved}`, choice.act(field("note")));
    }
    case "redo": {
      const task = findTask(board, field("task"));
      if (!task || String(task.attempt) !== field("attempt"))
        return Result.fail("This task has changed. Go back and open it again.");
      if (!field("note")) return Result.fail("Write what has to change first.");
      return change(`It goes back. ${saved}`, redoCard(board, task).act(field("note")));
    }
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
      return change("New work can start again.", { type: "pause", paused: false });
    case "clear":
      return change("Start time cleared.", { type: "schedule", at: null });
    case "delay": {
      const minutes = whole(field("delay"));
      if (!Object.hasOwn(delays, minutes)) return Result.fail("Choose a start time.");
      const at = new Date(Date.parse(now) + minutes * 60_000).toISOString();
      return change(`Start time set. ${saved}`, {
        type: "schedule",
        at,
      });
    }
    default:
      return Result.fail("Foreman cannot do that.");
  }
}
