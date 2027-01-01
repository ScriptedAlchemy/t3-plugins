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
  acceptEffect,
  count,
  dependents,
  findTask,
  findWave,
  looks,
  madeBy,
  receiptFor,
  sentBack,
  statusLine,
  survey,
  tasksIn,
  verdict,
  waitingReason,
  type State,
  type Survey,
} from "./board.ts";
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
  result: { icon: "message", status: "warning" },
  unsure: { icon: "warning", status: "warning" },
  working: { icon: "activity", status: "active" },
  starting: { icon: "activity", status: "active" },
  queued: { icon: "clock", status: "neutral" },
  waiting: { icon: "clock", status: "neutral" },
  done: { icon: "check", status: "positive" },
} as const satisfies Readonly<Record<State, PluginScreenPresentation>>;

const since = (view: Survey, task: Task) => (task.since ? distance(task.since, view.now) : "");

function row(view: Survey, task: Task, badge = true): Link {
  const state = view.state(task);
  const look = looks[state];
  return link(
    task.title,
    screens.task,
    { task: task.id },
    {
      ...signs[state],
      ...(badge && { badge: look.label }),
      detail: clip(
        [task.owner, "why" in look ? look.why : since(view, task)].filter(Boolean).join(" · "),
        300,
      ),
    },
  );
}

/** Only a message in a thread can start an agent, so the phone says where to send one. */
const runFooter = (view: Survey) =>
  view.startable.length && !view.board.paused
    ? `${count(view.startable.length, "task")} can start now. In a thread, choose ${runTitle} from the + menu.`
    : undefined;

const filters = {
  needs: ["Needs you", ["result", "unsure"]],
  running: ["Running", ["working", "starting"]],
  queued: ["Queued", ["queued"]],
} as const satisfies Readonly<Record<string, readonly [string, readonly State[]]>>;
const filterOf = (id: string) =>
  Object.hasOwn(filters, id) ? filters[id as keyof typeof filters] : undefined;
/** What needs a person keeps the order the map uses. */
const filtered = (view: Survey, id: keyof typeof filters) =>
  id === "needs" ? view.needs : view.withState(...filters[id][1]);

function home(view: Survey): PluginScreenView {
  const { board, now, phase, later } = view;
  if (phase === "empty")
    return {
      sections: [
        {
          items: [
            say("No plan yet", {
              icon: "branch",
              status: "neutral",
              detail:
                "Say what you want done in a thread. Choose Plan with Foreman from the + menu there. Nothing starts until you say so.",
            }),
          ],
        },
      ],
    };
  const { text: progress, need } = statusLine(view);
  const shown = (id: keyof typeof filters, footer?: string) => {
    const tasks = filtered(view, id);
    return group(
      filters[id][0],
      [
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
      ],
      footer,
    );
  };
  const done = phase === "done";
  return {
    sections: [
      {
        items: [
          say(board.title, {
            icon: done ? "check" : "branch",
            status: done ? "positive" : need ? "warning" : "active",
            detail: [progress, need].filter(Boolean).join(" · "),
          }),
        ],
        ...(phase === "active" &&
          !view.needs.length && { footer: "Nothing here waits on you right now." }),
      },
      ...shown("needs"),
      ...shown("running"),
      ...shown("queued", runFooter(view)),
      ...group(
        "Stages",
        board.waves.map((wave, index) => {
          const tasks = tasksIn(board, wave.id);
          const finished = tasks.filter(({ status }) => status === "accepted").length;
          return link(
            wave.title,
            screens.tasks,
            { stage: wave.id },
            {
              icon: tasks.length > 0 && finished === tasks.length ? "check" : "group",
              status: tasks.length > 0 && finished === tasks.length ? "positive" : "neutral",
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
              .map(({ item, task }) => made(item, task)),
          )
        : [
            {
              items: [
                link(
                  "Starting work",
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

function made(item: Artifact, task: Task): PluginScreenItem {
  const [title, detail] =
    item.kind === "pull-request"
      ? [`Pull request #${item.number}`, item.url]
      : item.kind === "file"
        ? [item.path.split(/[\\/]/).at(-1) || item.path, item.path]
        : [item.title, item.url];
  return say(clip(title, 200), {
    icon: item.kind === "file" ? "group" : "branch",
    status: "neutral",
    detail: clip(`${task.owner} · ${detail}`, 500),
  });
}

function taskList(view: Survey, parameters: PluginScreenParameters): PluginScreenView | string {
  const wave = findWave(view.board, text(parameters, "stage"));
  const show = text(parameters, "show");
  const filter = filterOf(show);
  if (!wave && !filter) return "This stage is no longer in the plan.";
  const tasks = wave ? tasksIn(view.board, wave.id) : filtered(view, show as keyof typeof filters);
  const last = Math.max(0, Math.ceil(tasks.length / pageSize) - 1);
  const page = Math.min(whole(text(parameters, "page")), last);
  const left = tasks.length - (page + 1) * pageSize;
  return {
    title: clip(wave?.title ?? filter?.[0] ?? "Tasks", 120),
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

function taskDetail(view: Survey, task: Task): PluginScreenView {
  const { board, now } = view;
  const state = view.state(task);
  const look = looks[state];
  const returned = sentBack(task);
  const others = view.needs.filter(({ id }) => id !== task.id);
  const needs = board.tasks.filter(({ id }) => task.needs.includes(id));
  const ask = (): Section[] => {
    switch (state) {
      case "result":
        return [
          {
            title: "Accept it?",
            items: [
              // T3 draws every button alike, so one answer to pick beats two that are easy to mix up.
              {
                kind: "choice",
                id: "answer",
                label: "Answer",
                value: "",
                options: [
                  { value: "", label: "Choose" },
                  { value: "accept", label: "Accept" },
                  { value: "reject", label: "Send back" },
                ],
              },
              {
                kind: "text-input",
                id: "reason",
                label: "Reason",
                value: "",
                placeholder: "Needed to send it back",
              },
              command("Confirm", {
                do: "answer",
                task: task.id,
                attempt: String(task.attempt),
              }),
            ],
            footer: `Accept: ${acceptEffect(board, task)} Send back: ${task.owner} gets your reason with the next attempt.`,
          },
        ];
      case "unsure":
        return [
          {
            items: [
              say(
                task.claim
                  ? `T3 never confirmed that ${task.owner} started, so the agent may or may not be working.`
                  : `A place is held for ${task.owner}, but nobody has started the agent.`,
              ),
            ],
            footer: `Choose ${runTitle} from the + menu in a thread to check.`,
          },
        ];
      case "queued":
      case "waiting":
        return [
          {
            items: [say(waitingReason(view, task, (iso) => distance(iso, now)))],
            ...(state === "queued" &&
              view.startable.includes(task) && { footer: runFooter(view)! }),
          },
        ];
      default:
        return [];
    }
  };
  return {
    sections: [
      {
        items: [
          say(task.title, {
            ...signs[state],
            badge: look.label,
            detail: clip(
              [
                task.owner,
                findWave(board, task.waveId)?.title,
                "why" in look ? look.why : since(view, task),
              ]
                .filter(Boolean)
                .join(" · "),
              300,
            ),
          }),
        ],
      },
      ...(task.evidence ? group("Result", [{ kind: "text", text: task.evidence }]) : []),
      ...ask(),
      ...group(
        "Backed by",
        (task.made ?? []).map((item) => made(item, task)),
      ),
      ...(returned
        ? group("Sent back", [
            say(clip(returned.reason, 500), {
              icon: "refresh",
              status: "warning",
              detail: distance(returned.at, now),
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
      ...(state === "done"
        ? group(
            "Needs you next",
            others.slice(0, preview).map((next) => row(view, next, false)),
          )
        : []),
      ...group("Brief", [{ kind: "text", text: task.brief }]),
    ],
  };
}

const delays = { 30: "30 minutes", 60: "1 hour", 180: "3 hours", 480: "8 hours", 1440: "1 day" };

function pace({ board, now, later }: Survey): PluginScreenView {
  const times = Object.entries(delays).map(([value, label]) => ({ value, label: `In ${label}` }));
  const sizes = Array.from({ length: 32 }, (_, index) => ({
    value: String(index + 1),
    label: count(index + 1, "agent"),
  }));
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
        title: "Start later",
        items: [
          ...(later
            ? [
                say(`Starts ${distance(later, now)}`, {
                  icon: "clock",
                  status: board.scheduleReceipt ? "positive" : "warning",
                  detail: board.scheduleReceipt
                    ? "T3 wakes Foreman then"
                    : `T3 has no wake-up for it yet. ${runTitle} in a thread sets one.`,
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
        footer: "Queued work waits until then.",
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
  const view = survey(board, now);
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
      if (!task || String(task.attempt) !== field("attempt"))
        return Result.fail("This result is no longer waiting. Go back and open the task again.");
      const answer = field("answer");
      if (answer !== "accept" && answer !== "reject")
        return Result.fail("Choose Accept or Send back first.");
      const accepted = answer === "accept";
      if (!accepted && !field("reason")) return Result.fail("Write what has to change first.");
      const receipt = receiptFor(board, task, accepted);
      return change(
        clip(`${receipt.title} ${receipt.text}`, 300),
        verdict(task, accepted, field("reason")),
      );
    }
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
      return change(`Start time set. ${runTitle} in a thread sets the wake-up.`, {
        type: "schedule",
        at,
      });
    }
    default:
      return Result.fail("Foreman cannot do that.");
  }
}
