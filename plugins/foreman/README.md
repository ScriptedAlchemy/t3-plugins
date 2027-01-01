# Foreman

Foreman coordinates one program per T3 project. Its React page and agent tools share the same project records. The Node and web modules load through Module Federation.

## Open it

- **Web and desktop:** choose **Foreman** in the sidebar, a thread's details or the command palette. The map opens as a full page.
- **Phones:** choose **Foreman** in the sidebar or a thread's **More** menu. T3 draws the screens with its own controls, from the same records.

Foreman adds nothing beside the message box. Its two commands are in the command palette, and in the message box's **+** menu on phones:

- **Plan with Foreman** turns what you typed into a goal. Send it, and the agent adds waves and tasks without starting them.
- **Run Foreman** starts the next ready work in this thread. On a busy or new thread, or after a draft, the message waits in the box.

Both send a short message, such as `$foreman:run Start the next ready work.` T3 gives the agent the skill behind it, so the instructions stay out of the chat.

## Run a wave

1. Plan the work with an agent, or add the first wave and its tasks yourself. Give each task a worker and a brief. A task can depend on tasks in the same wave or earlier waves. Up to 32 workers can run at once.
2. Choose **Run Foreman** in a project thread. The thread's selected agent launches the work. You can also reserve one task first and send the message its panel shows.
3. Follow the assignment in **Agents**. A reservation holds a slot. A receipt records the T3 task ID. A report frees the slot and puts the work in review.
4. Check the evidence. A reviewer with a different name can accept the attempt or send it back with a reason. Only accepted work unlocks downstream tasks. Run Foreman again to pick up newly ready work.

**Pause** prevents new reservations and claims. Existing T3 work continues. **Replace worker** retires an attempt in Foreman. Check or stop the original worker in its T3 thread first. Late reports go to recent history.

## Schedule and recover work

**Schedule** sets the earliest dispatch time. Ask the coordinator to schedule that start through T3. Check that it returns a schedule ID. If you change or clear the time, update or cancel the previous schedule in T3 too.

T3 scopes launch retries to the calling thread. Return to the claiming thread if a launch or schedule lacks a receipt. Check T3 before retrying, and reuse the original request there. A timeout alone cannot prove that work stopped. Foreman stores supplied thread IDs, receipts, reviewer names and evidence as project data. They are not identity checks or live T3 status.

## Agent contract

- The `run` and `plan` skills are in [skills.ts](src/skills.ts). T3 expands them only in messages a person sends. A scheduled wake reads the same instructions with `input: { guide: true }`.
- Call `t3_p_t3__foreman_board` with `input: {}`. Append subsequent pages of tasks using `input: { page: next, revision }`. Start over on a revision conflict.
- Call `t3_p_t3__foreman_change` with a unique `commandId` and `input: { revision, action }`. Reuse both for an uncertain reply. See [the action schema](src/model.ts).
- A direct `dispatch` with the coordinator's `threadId`, a `claim` on a reserved attempt or a `claimSchedule` returns the T3 request. Only the successful claimant should send it. Recheck the current claim before acting. Resolve the authorized target using T3 capabilities.
- The agent calls `delegate_task` or `schedule_task` with the supplied arguments and records the reply with `link` or `scheduled`. The host controls permissions, execution and scheduling. Without an agent, reservations remain on the board.

The program fits in four 56,000-byte pages, including repeated wave metadata. Recent history keeps up to 200 events within 24,000 bytes. Long evidence is best stored as a short summary with a reference. The current verdict and prior receipt IDs stay on the task when old events expire. A write over budget fails atomically.

## Verify in a disposable T3 instance

From the repository root, follow the [build instructions](../../README.md) to select a matching T3 API and CLI. Use a fresh output directory and install Playwright Chromium.

```sh
pnpm types
pnpm exec tsc -p plugins/foreman --noEmit
pnpm exec rstest run plugins/foreman/src
pnpm run build out foreman
pnpm exec rstest run --config rstest.app.config.ts test/app/foreman.test.ts
```

The app test uses a temporary T3 home and an ACP fixture. It exercises the installed web page, the phone screens' data and the real T3 MCP bridge, delegates to a fixture child and creates a disabled one-time schedule.
