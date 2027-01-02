# Foreman

Foreman runs a plan of work across T3 agents. It asks you only about what needs you, and the map shows what each answer unlocks. One plan belongs to each T3 project. The Node and web modules load through Module Federation.

## Open it

- **Beside a chat:** open the right panel and choose **Foreman**. On a phone, choose **More**, then **Workspace panels**, or **Foreman** on a T3 Code that opens panels from there. This is the map, and its links open threads, pull requests and files.
- **As a page:** on web and desktop, choose **Foreman** in the sidebar or the command palette. The same map fills the window.
- **Away from a thread, on a phone:** filter **Chats** by the project, then choose **Foreman** in the same menu. T3 draws these screens with its own controls.

All three show the same records. Foreman adds nothing beside the message box. Its two commands are in the command palette, and in the message box's **+** menu on phones:

- **Plan with Foreman** turns what you typed into a goal. Send it, and the agent writes the plan without starting it.
- **Run Foreman** gets the plan going, or going again, in this thread. On a busy or new thread, or after a draft, the message waits in the box.

Both send a short message, such as `$foreman:run Run the plan.` T3 gives the agent the skill behind it, so the instructions stay out of the chat.

## Use it

1. Say what you want done and choose **Plan with Foreman**. The plan appears task by task. Change it by asking in the thread.
2. Press **Start the plan** in the panel, on the page or on the phone, or choose **Run Foreman** in the thread. That is the last click a plan needs.
3. The thread that wrote the plan runs it. It hands each task to an agent, answers that agent's questions, checks the result itself and starts what comes next, up to the number of agents you allow.
4. You are asked only what is yours to decide, on T3's own question card. It shows in the thread list, on the phone and in push notifications, with no panel open. Foreman shows each open question in full, with what it holds back and a button that opens it. Only the work that needs the answer waits for it.
5. At the end you see what was made, what was checked and what nobody tested. **Do it again** sends any result back with your reason.

### Read the map

Every task is a card, and a line leads from each task to the ones that need it. Work flows to the right, and on a phone or in a narrow panel it flows down. Stages are the bands behind the cards, each with its name and how far it is. Press a stage's name to fold it to check marks or to open it again. When room runs out, finished stages fold by themselves.

The lines say what holds a task back:

| Line | Meaning |
| --- | --- |
| Heavy | Part of the longest chain that is left. The plan cannot end before all of it is done |
| Normal | The task waits for the one before it |
| Dashed, in the colour of a warning | It waits for your answer |
| Thin | What it needed is done |

Point at a task, or press it, to light what it needs and what it unlocks. While you point, the map shows that task, and then the one you pressed again. Everything that has nothing to do with it fades, and nothing moves. A task that needs you never fades. Press it again, press an empty spot or press Escape to let go. **Find a task** fades what does not match, and the three tabs on a phone do the same. The arrow keys go to the nearest card and Enter opens it. The last of the three zoom buttons shows the whole plan. **List** shows the same tasks in rows.

Above the map you see how many tasks are done, how many need you, and one mark for each agent the plan may use. A dashed mark is an agent that has finished and whose result is not in yet.

### Read the overview

While no task is chosen, the details say what matters now. They are below the map, and beside it on a very wide screen. A part with nothing in it is left out.

- **Needs you:** each open question, the task it is about and the work it holds back.
- **Now:** one place for each agent, with what it works on, or what starts there next. Below them are the results that are being checked, which use no agent.
- **Next:** what starts when something that runs now ends, and what it still waits for.
- **The end:** how many steps are left, one after another, and which.

Press any task there to choose it on the map. **Overview** leads back.

| You see | Meaning |
| --- | --- |
| To do | Nobody has started it. The line below says what it waits for |
| Working | An agent has it. With an eye and a dashed border, Foreman is checking the result |
| Needs you | It asks you something |
| Done | Checked and accepted |

Work stops for you only in these cases:

- **A choice** that no evidence settles, such as taste or product direction.
- **A permission** for what cannot be undone or leaves this machine: a push, a merge, a release, deleted data, a message or money.
- **Stuck work**: a result that came back twice and is still not right, or that nobody can check.
- **A stop you asked for**, such as "let me see it first".
- **Every result**, if you choose **Check them myself** under **Options**. This is off unless you turn it on.
- **Foreman stopped with work left.** You stopped the thread, or three of its turns in a row changed nothing. One line says which, and **Continue** goes on from any screen.

**Options** pauses new work, sets how many agents run at once, sets a start time and says who checks the results.

Each agent that changes files works in a Git checkout of its own, made from your last commit. It sees neither your uncommitted files nor another agent's. The thread that runs the plan checks the work there and brings its commits into your checkout only when the result is accepted, always as a fast-forward, so nothing on your branch ever has to be undone. It then removes that agent's checkout and branch, if they are clean and every commit is in. A result that is sent back brings nothing in, and its checkout stays, so nothing of it is lost. A task keeps saying that a result came back and why. In a folder without Git, agents work in the folder itself, one at a time.

### Other machines

If T3 Code is [linked](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/user/remote-access.md) to your other machines, a worker can run on one of them. The plan only says what a task needs: a system (macOS, Linux or Windows), or that it is heavy, such as a build or a test suite. The machine is chosen when the task starts.

- **Here** is the default, and everything that needs nothing special runs here.
- **Elsewhere** only if this machine has not got the system, or the task is heavy, this machine is busy and another one has more room. A machine that is overloaded or does not answer never gets work.
- **A system is a must.** If the machines that have it have no room, the task waits and its card says so. Foreman looks again after three minutes, then less often, up to every half hour, and whenever one of its workers ends. Each look is a short turn of the thread. If no linked machine has the system, or none that can do the task, Foreman asks you. Everything that does not need that task goes on.
- **Heavy is a wish.** If no machine has more room, the task runs here.
- The [Machines](../machines/README.md) plugin says how busy each one is and which system it has. Without it, heavy tasks run here, and Foreman asks you about tasks that need a system.
- The number of agents that you allow counts for this machine. Each other one takes at most two more, also when no agent is free here.

The card names the machine behind the agent, and **Machine** in the details says why the task went there or stayed. **Open thread** opens its thread beside the chat that runs the plan. On a phone, or if your T3 Code cannot do that yet, the details say on which machine to open it.

The worker gets the code through the repository's shared remote, `origin`. Foreman pushes your last commit to a branch of the plan, `foreman/<plan>/plan`, and only when a task goes elsewhere. The worker pushes its commits to `foreman/<plan>/<task>-<attempt>`. They are fetched and checked here like any other result. Nothing is forced, and no branch of yours is pushed. If you have workflows that run on every push, these branches start them too. Branches of accepted work are deleted at the end. Without a shared remote, everything runs here, except what needs another system: about that, Foreman asks you.

If a machine stops answering or its link expires, its work counts as lost and is done again, here or on another machine. The thread that runs the plan looks for that in each of its turns. If nothing else gives it one, T3 Code wakes it once the machine has been silent for five minutes. An older T3 Code does not do that: there, **a plan with nothing else running waits until the machine is back**, or until you write to the thread.

T3 settles a worker's thread within about a minute after its result is in, so finished workers do not pile up in the thread list. They still open from the map. The thread that runs the plan stays open, and your own settings say when T3 settles it.

When you redo finished work, its commits stay, and the next attempt starts from them. What was built on it keeps its result and is checked again afterwards. Work that is still running goes on.

## One thread runs the plan

The first thread that writes to a plan coordinates it. Only that thread and you can change the board. T3 tells Foreman which thread calls, from the thread's own credential, so a worker cannot approve its own work. A subagent inside the coordinator's own session counts as the coordinator.

To move the plan, open Foreman beside another thread and choose **Run it here instead**, which is offered when the plan is ready or stopped. That thread then runs the plan, and the old one can no longer change it. A thread that did work for the plan cannot take over, because it would judge its own work. If the old thread is gone, this is how you continue.

T3 wakes the coordinator when one of its workers finishes or asks. When a run ends with work left, Foreman asks T3 for another turn, and the thread reads that the plugin sent it. After you press Stop, nothing goes on until you say so.

## Agent contract

- The `run` and `plan` skills are in [skills.ts](src/skills.ts). T3 expands them only in messages that a person sends. The board tool returns the same rules for input `{guide: true}`.
- At the start of each turn, T3 gives the coordinating thread its role, the state of the plan and its next steps from [coordinator.ts](src/coordinator.ts). Other threads get nothing.
- Call `t3_p_t3__foreman_board` with `input: {}`. Append subsequent pages of tasks using `input: { page: next, revision }`. Start over on a revision conflict.
- Call `t3_p_t3__foreman_change` with a unique `commandId` and `input: { revision, action }`. Reuse both for an uncertain reply. See [the actions](src/model.ts).
- Every reply lists `todo`, what the coordinator can do without waiting for anyone. It does that and reads the next list until nothing is left. Doing it twice is harmless.
- A turn that ends early is woken again while `todo` has work, from [wake.ts](src/wake.ts). Any write resets the count of turns that changed nothing. A plan that is not complete is finished only when the person asks.
- `dispatch` asks T3 for a checkout of its own (`isolation: "worktree"`), unless the task is `readOnly`. The coordinator checks the commits that `made` lists in the worker's checkout, brings them in, and sends `accept`, with any merge commit that this added. If the user accepts results themselves, the task is done once the coordinator has done the same.
- `dispatch` returns a T3 request. Send it unchanged, and record T3's answer with `link`. For the same thread and attempt it returns the same request, and T3 returns the same worker. So a launch that was cut short is repaired by doing it again, and `todo` offers it until it is linked. When the coordinator's turn ends, Foreman also reads from T3 which of its workers are over.
- A task with `system` or `heavy` takes `machines` with `dispatch`, the rows of the Machines plugin's `machine_load`. The choice is in [place.ts](src/place.ts). If it is another machine, the reply names the branch to push before anything starts. `link` refuses a worker that runs somewhere else than the board says.
- Questions live in T3. The coordinator calls `ask_user`, which does not stop its turn, and records the request with `ask` and the answer with `answered`. The two questions that `todo` words itself, a permission and the person's verdict on a result, are different: only T3's record that a person answered exactly that question counts. Foreman reads it when the run ends, in [answers.ts](src/answers.ts), so an agent cannot give itself permission.
- A worker never writes to the board. Its assignment says to ask the coordinator, with its question tool or by ending its turn with the question.

[lists.ts](src/lists.ts) has the two lists that everything else reads: `todo`, and `asks` for what only a person can do. What Foreman needs of T3 that no released plugin API has yet is in [host.ts](src/host.ts). Boards from earlier releases keep their saved form. [stored.ts](src/stored.ts) turns them into tasks with one kind of progress and back. A plan from an earlier release waits for its own go, even if some of its work has run.

To look at the map without T3 Code, run `node plugins/foreman/preview/build.ts out/preview`. It writes one page for each example plan. Nothing in `preview` ships.

The program fits in four 56,000-byte pages, including repeated wave metadata. Recent history keeps up to 200 events within 24,000 bytes. A write over budget fails atomically.

## Verify in a disposable T3 instance

From the repository root, follow the [build instructions](../../README.md) to select a matching T3 API and CLI. Use a fresh output directory and install Playwright Chromium.

```sh
pnpm types
pnpm exec tsc -p plugins/foreman --noEmit
pnpm exec rstest run plugins/foreman/src
pnpm run build out foreman
pnpm exec rstest run --config rstest.app.config.ts test/app/foreman.test.ts
```

The app test uses a temporary T3 home and an ACP fixture. Through the real T3 MCP bridge, the fixture plans, delegates to children, checks their results and finishes the plan, while each child tries to approve its own work. The tests also cover the panel and page at three sizes and the phone screens' data.

`test/app/foreman-journey.test.ts` says what a plan that runs by itself has to do, one check at a time. `test/app/foreman-elsewhere.test.ts` does the same for two linked T3 servers. This release declares `threadWake`, so these tests need a T3 Code that has it.

To try this checkout's Foreman with real models, start a T3 Code dev server from a T3 Code checkout whose dependencies are installed:

```sh
node test/app/dev-server.ts ../t3code /tmp/foreman-run foreman
```

It builds that checkout's plugin API and Foreman against it, installs Foreman into the new home folder and starts T3 Code there. Open the `pairingUrl` that it prints. It never reads or changes your own T3 Code, and the home folder must be new. Ctrl-C stops it.
