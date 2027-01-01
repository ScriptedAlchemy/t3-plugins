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
  blockers,
  currentWave,
  dependents,
  findTask,
  findWave,
  nextId,
  stateLabel,
  statuses,
  tasksIn,
  waitingReason,
  withStatus,
} from "./board.ts";
import { Action, type Board, type Task } from "./model.ts";
import { act, domain, screens, swap } from "./release.ts";
import { ready } from "./rules.ts";

type Section = PluginScreenView["sections"][number];
type Request = Pick<PluginScreenRequest, "screenId" | "parameters">;
type Link = Extract<PluginScreenItem, { kind: "link" }>;
type Change = {
  readonly actions: readonly Action[];
  readonly message: string;
  /** Returns to the screen before, which then shows the result. */
  readonly close?: true;
};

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
const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? "" : "s"}`;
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

/** Detects an edit made while the form was open. It guards against accidents, not forgery. */
export function fingerprint({ title, brief, owner, waveId, needs }: Task) {
  let high = 0x811c9dc5;
  let low = 0x41c6ce57;
  for (const character of JSON.stringify([title, brief, owner, waveId, needs])) {
    const code = character.codePointAt(0) ?? 0;
    high = Math.imul(high ^ code, 0x01000193) >>> 0;
    low = Math.imul(low ^ code, 0x5f356495) >>> 0;
  }
  return `${high.toString(36)}-${low.toString(36)}`;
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
const command = (
  label: string,
  parameters: PluginScreenParameters,
  commandId: string = act.localId,
): PluginScreenItem => ({
  kind: "command",
  label,
  domainId: domain.localId,
  commandId,
  parameters,
});
const input = (id: string, label: string, value = "", placeholder?: string): PluginScreenItem => ({
  kind: "text-input",
  id,
  label,
  value,
  ...(placeholder && { placeholder }),
});

function look(board: Board, task: Task, now: string) {
  switch (task.status) {
    case "accepted":
      return { icon: "check", status: "positive" } as const;
    case "running":
      return { icon: "activity", status: "active" } as const;
    case "review":
      return { icon: "person", status: "active" } as const;
    case "unconfirmed":
      return { icon: "warning", status: "warning" } as const;
    case "waiting":
      return { icon: ready(board, task, now) ? "activity" : "clock", status: "neutral" } as const;
  }
}

function row(board: Board, task: Task, now: string, badge = true): Link {
  const { needs } = blockers(board, task);
  const place =
    task.status === "waiting" && needs.length
      ? `after ${needs.map(({ id }) => id).join(", ")}`
      : findWave(board, task.waveId)?.title;
  return link(
    task.title,
    screens.task,
    { task: task.id },
    {
      ...look(board, task, now),
      ...(badge && { badge: stateLabel(board, task, now) }),
      detail: clip([task.owner, place].filter(Boolean).join(" · "), 300),
    },
  );
}

const more = (total: number, parameters: PluginScreenParameters): PluginScreenItem[] =>
  total > preview
    ? [link(`Show all ${total}`, screens.tasks, parameters, { icon: "group", status: "neutral" })]
    : [];

function group(title: string, items: readonly PluginScreenItem[], footer?: string): Section[] {
  return items.length ? [{ title, items: [...items], ...(footer && { footer }) }] : [];
}

function home(board: Board, now: string): PluginScreenView {
  const addTask = link(
    "Add a task",
    screens.addTask,
    {},
    { icon: "message", status: "neutral", detail: "Give one agent a brief" },
  );
  const settings = link(
    "Settings",
    screens.settings,
    {},
    {
      icon: "group",
      status: "neutral",
      detail: `${count(board.capacity, "agent")} at once${board.paused ? " · paused" : ""}`,
    },
  );
  if (!board.tasks.length)
    return {
      sections: [
        {
          items: [
            say("Nothing planned yet", {
              icon: "branch",
              status: "active",
              detail:
                "Foreman splits a goal into tasks, runs a few agents at a time and holds every result until someone reviews it.",
            }),
          ],
        },
        {
          title: "Start from a thread",
          items: [
            say("Choose Plan with Foreman", {
              icon: "message",
              status: "neutral",
              detail: "It is in the message box's + menu. Then describe what you want done.",
            }),
          ],
        },
        { title: "Or do it yourself", items: [addTask, settings] },
      ],
    };

  const { tasks } = board;
  const running = withStatus(tasks, "running");
  const attention = [...withStatus(tasks, "review"), ...withStatus(tasks, "unconfirmed")];
  const waiting = withStatus(tasks, "waiting");
  const startable = waiting.filter((task) => ready(board, task, now));
  const blocked = waiting.filter((task) => !startable.includes(task));
  const verified = withStatus(tasks, "accepted").length;
  const used = running.length + withStatus(tasks, "unconfirmed").length;
  const future = board.at !== null && Date.parse(board.at) > Date.parse(now);
  const done = verified === tasks.length;
  const current = currentWave(board);
  const state = done
    ? "Every task is verified"
    : board.paused
      ? "New work is paused"
      : future && board.at
        ? `Starts ${distance(board.at, now)}`
        : `Now in ${current?.title ?? "the first wave"}`;
  const shown = (list: readonly Task[], badge: boolean) =>
    list.slice(0, preview).map((task) => row(board, task, now, badge));

  return {
    sections: [
      {
        items: [
          say(board.title, {
            icon: done ? "check" : board.paused ? "clock" : "activity",
            status: done ? "positive" : board.paused ? "warning" : "active",
            detail: clip(state, 300),
            metrics: [
              { label: "Verified", value: `${verified} of ${tasks.length}` },
              { label: "Agents busy", value: `${used} of ${board.capacity}` },
            ],
          }),
        ],
        ...(startable.length > 0 && {
          footer: `${count(startable.length, "task")} ready. In a thread, choose Run Foreman from the + menu.`,
        }),
      },
      ...group("Needs you", [
        ...shown(attention, true),
        ...more(attention.length, { status: "attention" }),
      ]),
      ...group("Running", [
        ...shown(running, false),
        ...more(running.length, { status: "running" }),
      ]),
      ...group("Ready", [
        ...shown(startable, false),
        ...more(startable.length, { status: "ready" }),
      ]),
      ...group("Waiting", [
        ...shown(blocked, false),
        ...more(blocked.length, { status: "blocked" }),
      ]),
      ...group(
        "Waves",
        board.waves.map((wave, index) => {
          const members = tasksIn(board, wave.id);
          const finished = withStatus(members, "accepted").length;
          const complete = members.length > 0 && finished === members.length;
          return link(
            `${index + 1}. ${wave.title}`,
            screens.tasks,
            { wave: wave.id },
            {
              icon: complete ? "check" : wave.id === current?.id ? "activity" : "clock",
              status: complete ? "positive" : wave.id === current?.id ? "active" : "neutral",
              detail: members.length ? `${finished} of ${members.length} verified` : "No tasks yet",
            },
          );
        }),
      ),
      {
        title: "Manage",
        items: [
          addTask,
          link("Add a wave", screens.addWave, {}, { icon: "branch", status: "neutral" }),
          settings,
          link("History", screens.history, {}, { icon: "clock", status: "neutral" }),
        ],
      },
    ],
  };
}

const filters: Readonly<
  Record<string, readonly [string, (board: Board, task: Task, now: string) => boolean]>
> = {
  attention: ["Needs you", (_, { status }) => status === "review" || status === "unconfirmed"],
  running: ["Running", (_, { status }) => status === "running"],
  ready: ["Ready", ready],
  blocked: ["Waiting", (board, task, now) => task.status === "waiting" && !ready(board, task, now)],
};

function pages<Item>(
  items: readonly Item[],
  screenId: string,
  parameters: PluginScreenParameters,
  label: string,
) {
  const page = Math.min(
    whole(text(parameters, "page")),
    Math.max(0, Math.ceil(items.length / pageSize) - 1),
  );
  const end = (page + 1) * pageSize;
  const next: PluginScreenItem[] =
    end < items.length
      ? [
          link(
            label,
            screenId,
            { ...parameters, page: String(page + 1) },
            { icon: "refresh", status: "neutral", detail: `${items.length - end} left` },
          ),
        ]
      : [];
  return { shown: items.slice(page * pageSize, end), next };
}

function taskList(
  board: Board,
  now: string,
  parameters: PluginScreenParameters,
): PluginScreenView | string {
  const wave = findWave(board, text(parameters, "wave"));
  const status = text(parameters, "status");
  const filter = Object.hasOwn(filters, status) ? filters[status] : undefined;
  if (!wave && !filter) return "This wave is no longer on the board.";
  const order = (task: Task) => statuses.toReversed().indexOf(task.status);
  const members = wave
    ? tasksIn(board, wave.id).toSorted((a, b) => order(a) - order(b))
    : board.tasks.filter((task) => filter?.[1](board, task, now));
  const { shown, next } = pages(members, screens.tasks, parameters, "More tasks");
  return {
    title: clip(wave?.title ?? filter?.[0] ?? "Tasks", 120),
    sections: [
      {
        items: members.length
          ? [...shown.map((task) => row(board, task, now)), ...next]
          : [say("No tasks here.")],
      },
      ...(wave
        ? [
            {
              items: [
                link(
                  "Add a task to this wave",
                  screens.addTask,
                  { wave: wave.id },
                  { icon: "message", status: "neutral" },
                ),
              ],
            },
          ]
        : []),
    ],
  };
}

/** Remembers who reviewed last, so accepting needs no typing. A worker cannot review their own task. */
function lastReviewer(board: Board, { owner }: Task) {
  const [last] = board.tasks
    .flatMap(({ verdict }) => verdict ?? [])
    .filter(({ reviewer }) => reviewer.toLowerCase() !== owner.toLowerCase())
    .toSorted((a, b) => b.at.localeCompare(a.at));
  return last?.reviewer ?? "Phone reviewer";
}

function taskDetail(board: Board, task: Task, now: string): PluginScreenView {
  const attempt = { task: task.id, attempt: String(task.attempt) };
  const needs = board.tasks.filter(({ id }) => task.needs.includes(id));
  const after = dependents(board, task.id);
  const { verdict } = task;
  const brief: PluginScreenItem = { kind: "text", text: task.brief };
  // The keyboard covers the lower half of a phone, so the review form comes before the brief.
  const reviewing = task.status === "review";
  const evidence = group("Reported result", [
    { kind: "text", text: task.evidence ?? "No result was recorded." },
  ]);
  const step = (): Section[] => {
    switch (task.status) {
      case "waiting":
        return ready(board, task, now)
          ? [
              {
                items: [command("Reserve launch", { ...attempt, do: "dispatch" })],
                footer:
                  "Holds a slot for this task. It starts when you choose Run Foreman in a thread.",
              },
            ]
          : [{ items: [say(waitingReason(board, task, (iso) => distance(iso, now)))] }];
      case "unconfirmed":
        return [
          {
            title: "Launch not confirmed",
            items: [
              say(
                task.claim
                  ? "A thread claimed this launch, so the agent may already be running. Check that thread before doing anything else."
                  : "A slot is reserved. Choose Run Foreman in a thread to launch it.",
              ),
              ...(task.claim ? [say(`Claimed by ${task.claim.threadId}`)] : []),
            ],
          },
          {
            title: "Already running?",
            items: [
              input("receipt", "T3 task ID", "", "From the thread that launched it"),
              command("Confirm launch", { ...attempt, do: "link" }),
            ],
          },
        ];
      case "running":
        return [
          {
            title: "Finished outside Foreman?",
            items: [
              input("evidence", "Result", "", "What changed and how it was checked"),
              command("Send to review", { ...attempt, do: "report" }),
            ],
            footer: "Foreman normally records this when the agent finishes.",
          },
        ];
      case "review":
        return [
          ...evidence,
          {
            title: "Your review",
            items: [
              // T3 draws every button alike, so one verdict beats two that are easy to mix up.
              {
                kind: "choice",
                id: "decision",
                label: "Verdict",
                value: "accept",
                options: [
                  { value: "accept", label: "Accept" },
                  { value: "reject", label: "Send back" },
                ],
              },
              input("reason", "Note", "", "Needed to send it back"),
              input("reviewer", "Your name", lastReviewer(board, task)),
              command("Submit review", { ...attempt, do: "review" }),
            ],
            footer: "Accepting unlocks the tasks that wait for this one.",
          },
        ];
      case "accepted":
        return evidence;
    }
  };
  const facts = [
    { label: "Task", value: clip(task.id, 48) },
    ...(task.attempt ? [{ label: "Attempt", value: String(task.attempt) }] : []),
    ...(after.length ? [{ label: "Unlocks", value: count(after.length, "task") }] : []),
  ];
  const manage: PluginScreenItem[] = [
    ...(task.status === "waiting"
      ? [
          link(
            "Edit task",
            screens.editTask,
            { task: task.id },
            { icon: "message", status: "neutral" },
          ),
        ]
      : []),
    ...(task.status !== "waiting" && task.status !== "accepted"
      ? [
          link("Replace worker", screens.replace, attempt, {
            icon: "refresh",
            status: "neutral",
            detail: "Hand the task to another agent",
          }),
        ]
      : []),
    link("History", screens.history, { task: task.id }, { icon: "clock", status: "neutral" }),
  ];
  return {
    sections: [
      {
        items: [
          say(task.title, {
            ...look(board, task, now),
            badge: stateLabel(board, task, now),
            detail: clip(
              [task.owner, findWave(board, task.waveId)?.title].filter(Boolean).join(" · "),
              300,
            ),
            metrics: [facts[0]!, ...facts.slice(1)],
          }),
          ...(reviewing ? [] : [brief]),
        ],
      },
      ...step(),
      ...(reviewing ? group("Brief", [brief]) : []),
      ...(verdict
        ? group("Last review", [
            say(
              `${verdict.reviewer} ${verdict.decision === "accept" ? "accepted" : "sent back"} it`,
              {
                icon: verdict.decision === "accept" ? "check" : "refresh",
                status: verdict.decision === "accept" ? "positive" : "warning",
                detail: clip(`${verdict.reason} · ${distance(verdict.at, now)}`, 500),
              },
            ),
          ])
        : []),
      ...group(
        "Waits for",
        needs.map((need) => row(board, need, now)),
      ),
      ...group("Manage", manage),
    ],
  };
}

const ownerHint = "Agent or model name";
const briefHint = "Scope, limits and how to check it";

function addTask(board: Board, parameters: PluginScreenParameters): PluginScreenView {
  const wave = findWave(board, text(parameters, "wave")) ?? currentWave(board);
  const recent = board.tasks.slice(-63).toReversed();
  const [first, ...rest] = board.waves.slice(0, 63).map(({ id, title }) => ({
    value: id,
    label: title,
  }));
  return {
    sections: [
      {
        items: [
          input("title", "Task"),
          input("owner", "Agent", board.tasks.at(-1)?.owner ?? "", ownerHint),
          input("brief", "Brief", "", briefHint),
        ],
      },
      {
        title: "Order",
        items: [
          ...(first
            ? [
                {
                  kind: "choice" as const,
                  id: "wave",
                  label: "Wave",
                  value: wave?.id ?? first.value,
                  options: [first, ...rest] as const,
                },
              ]
            : [input("newWave", "First wave", "Wave 1")]),
          ...(recent.length
            ? [
                {
                  kind: "choice" as const,
                  id: "after",
                  label: "Starts after",
                  value: "",
                  options: [
                    { value: "", label: "Nothing else" },
                    ...recent.map(({ id, title }) => ({ value: id, label: `${id} · ${title}` })),
                  ] as const,
                },
              ]
            : []),
        ],
        footer: "A wave starts when everything in the waves before it is verified.",
      },
      { items: [command("Add task", { do: "task" })], footer: "Adding a task does not start it." },
    ],
  };
}

const editTask = (task: Task): PluginScreenView => ({
  sections: [
    {
      items: [
        input("title", "Task", task.title),
        input("owner", "Agent", task.owner, ownerHint),
        input("brief", "Brief", task.brief, briefHint),
      ],
    },
    { items: [command("Save task", { do: "edit", task: task.id, was: fingerprint(task) })] },
  ],
});

const addWave = (board: Board): PluginScreenView => ({
  sections: [
    {
      items: [
        input("title", "Wave", "", `Wave ${board.waves.length + 1}`),
        command("Add wave", { do: "wave" }),
      ],
      footer: "Waves run in order. Each starts when everything before it is verified.",
    },
  ],
});

const replaceWorker = (task: Task): PluginScreenView => ({
  sections: [
    {
      items: [
        say(task.title, {
          icon: "person",
          status: "neutral",
          detail: clip(`${task.owner} has it now`, 300),
        }),
      ],
      footer: "Stop the current thread in T3 first. Foreman cannot stop it for you.",
    },
    {
      items: [
        input("owner", "Next agent", "", ownerHint),
        input("reason", "Reason"),
        command("Replace worker", { task: task.id, attempt: String(task.attempt) }, swap.localId),
      ],
    },
  ],
});

const delays = { 30: "30 minutes", 60: "1 hour", 180: "3 hours", 480: "8 hours", 1440: "1 day" };

function settings(board: Board, now: string): PluginScreenView {
  const later = Object.entries(delays).map(([value, label]) => ({ value, label: `In ${label}` }));
  const sizes = Array.from({ length: 32 }, (_, index) => ({
    value: String(index + 1),
    label: count(index + 1, "agent"),
  }));
  return {
    sections: [
      {
        items: [
          input("title", "Name", board.title),
          {
            kind: "choice",
            id: "capacity",
            label: "At once",
            value: String(board.capacity),
            options: [sizes[0]!, ...sizes.slice(1)],
          },
          command("Save", { do: "configure" }),
        ],
      },
      {
        title: "New work",
        items: [
          board.paused
            ? command("Resume new work", { do: "resume" })
            : command("Pause new work", { do: "pause" }),
        ],
        footer: board.paused
          ? "Paused. Agents that already started keep running."
          : "Pausing stops new launches. Agents that already started keep running.",
      },
      {
        title: "Start time",
        items: [
          ...(board.at
            ? [
                say(`Starts ${distance(board.at, now)}`, {
                  icon: "clock",
                  status: board.scheduleReceipt ? "positive" : "warning",
                  detail: board.scheduleReceipt
                    ? "A T3 schedule is recorded"
                    : "No T3 schedule yet. Ask Foreman in a thread to schedule it.",
                }),
                command("Clear start time", { do: "clear" }),
              ]
            : []),
          {
            kind: "choice",
            id: "delay",
            label: "Start",
            value: "60",
            options: [later[0]!, ...later.slice(1)],
          },
          command("Set start time", { do: "delay" }),
        ],
        footer: "No task starts before this time.",
      },
    ],
  };
}

function history(board: Board, now: string, parameters: PluginScreenParameters): PluginScreenView {
  const only = text(parameters, "task");
  const events = board.history.filter(({ taskId }) => !only || taskId === only).toReversed();
  const { shown, next } = pages(events, screens.history, parameters, "Earlier events");
  return {
    sections: [
      {
        items: events.length
          ? [
              ...shown.map(({ at, message, taskId }) =>
                say(clip((taskId && findTask(board, taskId)?.title) || board.title, 200), {
                  detail: clip(`${clip(message, 400)} · ${distance(at, now)}`, 500),
                }),
              ),
              ...next,
            ]
          : [say("Nothing has happened yet.")],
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
  const task = findTask(board, text(parameters, "task"));
  const gone = "This task is no longer on the board.";
  switch (screenId) {
    case screens.home:
      return home(board, now);
    case screens.tasks:
      return taskList(board, now, parameters);
    case screens.task:
      return task ? taskDetail(board, task, now) : gone;
    case screens.addTask:
      return addTask(board, parameters);
    case screens.editTask:
      return task ? editTask(task) : gone;
    case screens.addWave:
      return addWave(board);
    case screens.replace:
      return task ? replaceWorker(task) : gone;
    case screens.settings:
      return settings(board, now);
    case screens.history:
      return history(board, now, parameters);
    default:
      return "Foreman has no such screen.";
  }
}

const isAction = S.is(Action);

/** Turns a screen's entries into the actions the web page and agents use, so one set of rules decides. */
export function screenActions(
  parameters: PluginScreenParameters,
  board: Board,
  now: string,
): Result.Result<Change, string> {
  const field = (id: string) => text(parameters, id);
  const taskId = field("task");
  const attempt = { taskId, attempt: whole(field("attempt")) };
  const ask = (labels: Readonly<Record<string, string>>) => {
    const missing = Object.entries(labels).flatMap(([id, label]) => (field(id) ? [] : [label]));
    return missing.length ? `Fill in ${missing.join(" and ")}.` : undefined;
  };
  const change = (message: string, actions: readonly unknown[], close?: true) =>
    actions.every(isAction)
      ? Result.succeed<Change>({ message, actions, ...(close && { close }) })
      : Result.fail("One of the entries is too long. Shorten it and try again.");
  const details = { title: field("title"), owner: field("owner"), brief: field("brief") };
  const needed = ask(
    {
      task: { title: "Task", owner: "Agent", brief: "Brief" },
      edit: { title: "Task", owner: "Agent", brief: "Brief" },
      wave: { title: "Wave" },
      configure: { title: "Name" },
      link: { receipt: "T3 task ID" },
      report: { evidence: "Result" },
      review: { reviewer: "Your name" },
      replace: { owner: "Next agent", reason: "Reason" },
    }[field("do")] ?? {},
  );
  if (needed) return Result.fail(needed);

  switch (field("do")) {
    case "task": {
      const wave = findWave(board, field("wave"));
      if (!wave && board.waves.length) return Result.fail("Choose a wave.");
      const first = {
        type: "wave",
        id: nextId("W", board.waves),
        title: field("newWave") || "Wave 1",
      };
      const after = field("after");
      return change(
        "Task added.",
        [
          ...(wave ? [] : [first]),
          {
            type: "task",
            ...details,
            id: nextId("T", board.tasks),
            waveId: wave?.id ?? first.id,
            needs: after ? [after] : [],
          },
        ],
        true,
      );
    }
    case "edit": {
      const task = findTask(board, taskId);
      if (!task || fingerprint(task) !== field("was"))
        return Result.fail(
          "Someone changed this task while you were editing. Go back and open it again.",
        );
      const { waveId, needs } = task;
      return change("Task saved.", [{ type: "task", id: taskId, waveId, needs, ...details }], true);
    }
    case "wave":
      return change(
        "Wave added.",
        [{ type: "wave", id: nextId("W", board.waves), title: details.title }],
        true,
      );
    case "configure":
      return change("Saved.", [
        { type: "configure", title: details.title, capacity: whole(field("capacity")) },
      ]);
    case "pause":
      return change("New work is paused.", [{ type: "pause", paused: true }]);
    case "resume":
      return change("New work can start again.", [{ type: "pause", paused: false }]);
    case "clear":
      return change("Start time cleared. Cancel its schedule in T3 if there is one.", [
        { type: "schedule", at: null },
      ]);
    case "delay": {
      const minutes = whole(field("delay"));
      if (!Object.hasOwn(delays, minutes)) return Result.fail("Choose a start time.");
      const at = new Date(Date.parse(now) + minutes * 60_000).toISOString();
      return change("Start time set. Ask Foreman in a thread to schedule it.", [
        { type: "schedule", at },
      ]);
    }
    case "dispatch":
      return change("Slot reserved. Choose Run Foreman in a thread to launch it.", [
        { type: "dispatch", taskId },
      ]);
    case "link":
      return change("Launch confirmed.", [{ type: "link", ...attempt, receipt: field("receipt") }]);
    case "report":
      return change("Sent to review.", [
        { type: "report", ...attempt, evidence: field("evidence") },
      ]);
    case "review": {
      const accepted = field("decision") === "accept";
      if (!accepted && !field("reason"))
        return Result.fail("Add a note that says why it goes back.");
      return change(accepted ? "Accepted." : "Sent back.", [
        {
          type: "verify",
          ...attempt,
          reviewer: field("reviewer"),
          reason: field("reason") || "Accepted without a note.",
          decision: field("decision"),
        },
      ]);
    }
    case "replace":
      return change(
        "Worker replaced. The task is waiting again.",
        [{ type: "replace", ...attempt, owner: details.owner, reason: field("reason") }],
        true,
      );
    default:
      return Result.fail("Foreman cannot do that.");
  }
}
