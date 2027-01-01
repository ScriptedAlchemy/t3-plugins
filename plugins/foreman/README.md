# Foreman

Foreman runs a plan of work across T3 agents. It asks you only about what needs you, and the map shows what each answer unlocks. One plan belongs to each T3 project. The Node and web modules load through Module Federation.

## Open it

- **Beside a chat:** open the right panel and choose **Foreman**. On a phone, choose **More**, then **Workspace panels**, or **Foreman** on a T3 Code that opens panels from there. This is the map, and its links open threads, pull requests and files.
- **As a page:** on web and desktop, choose **Foreman** in the sidebar or the command palette. The same map fills the window.
- **Away from a thread, on a phone:** filter **Chats** by the project, then choose **Foreman** in the same menu. T3 draws these screens with its own controls.

All three show the same records. Foreman adds nothing beside the message box. Its two commands are in the command palette, and in the message box's **+** menu on phones:

- **Plan with Foreman** turns what you typed into a goal. Send it, and the agent adds stages and tasks without starting them.
- **Run Foreman** starts the next queued work from this thread. On a busy or new thread, or after a draft, the message waits in the box.

Both send a short message, such as `$foreman:run Start the next ready work.` T3 gives the agent the skill behind it, so the instructions stay out of the chat.

## Use it

1. Say what you want done and choose **Plan with Foreman**. Change the plan by asking in the thread.
2. Press **Start the plan** in the panel, or choose **Run Foreman**. The thread's agent starts queued work, up to the number of agents you allow.
3. Open Foreman when something needs you. The first question opens by itself. **Accept** says what it unlocks. **Send back** needs a reason, which the next attempt receives. Nothing is sent until you confirm.
4. The panel then offers to start what is now queued. **Check on** an agent asks T3 about a launch it never confirmed.

| Word | Meaning |
| --- | --- |
| Needs you | A result waits for your answer, or T3 has not confirmed a launch for two minutes |
| Working, Starting | An agent has the task |
| Queued | Nothing else blocks it. It starts when Foreman runs and an agent is free |
| Waiting | It needs other tasks, or an earlier stage is not done |
| Done | Accepted |

Working and unconfirmed tasks each use one agent's place. A result that waits for you does not.

**Starting work** pauses new launches, sets how many agents run at once and sets a start time. The start buttons send `$foreman:run` in the panel's own chat and leave your draft alone. They wait while that chat's agent is busy. An older T3 Code, or the full page, has no chat to send in and says what to choose instead.

## Schedule and recover work

**Start later** sets the earliest start. **Run Foreman** then asks T3 for the wake-up, and the panel says when T3 has one. If you change or clear the time, cancel the previous schedule in T3 too.

T3 scopes launch retries to the calling thread. Return to the claiming thread if a launch or schedule lacks a receipt. Check T3 before retrying, and reuse the original request there. A timeout alone cannot prove that work stopped. Foreman stores supplied thread IDs, receipts, reviewer names and evidence as project data. They are not identity checks or live T3 status.

## Agent contract

- The `run` and `plan` skills are in [skills.ts](src/skills.ts). T3 expands them only in messages a person sends. A scheduled wake reads the same instructions with `input: { guide: true }`.
- Call `t3_p_t3__foreman_board` with `input: {}`. Append subsequent pages of tasks using `input: { page: next, revision }`. Start over on a revision conflict.
- Call `t3_p_t3__foreman_change` with a unique `commandId` and `input: { revision, action }`. Reuse both for an uncertain reply. See [the action schema](src/model.ts).
- A direct `dispatch` with the coordinator's `threadId`, a `claim` on a reserved attempt or a `claimSchedule` returns the T3 request. Only the successful claimant should send it. Recheck the current claim before acting. Resolve the authorized target using T3 capabilities.
- The agent calls `delegate_task` or `schedule_task` with the supplied arguments and records the reply with `link` or `scheduled`. `link` also takes the worker's `threadId`, and `report` takes up to eight things it `made`, so the map can open them. The host controls permissions, execution and scheduling. Without an agent, reservations remain on the board.

The program fits in four 56,000-byte pages, including repeated wave metadata. Recent history keeps up to 200 events within 24,000 bytes. Long evidence is best stored as a short summary with a reference. The current answer and prior receipt IDs stay on the task when old events expire. A write over budget fails atomically.

## Verify in a disposable T3 instance

From the repository root, follow the [build instructions](../../README.md) to select a matching T3 API and CLI. Use a fresh output directory and install Playwright Chromium.

```sh
pnpm types
pnpm exec tsc -p plugins/foreman --noEmit
pnpm exec rstest run plugins/foreman/src
pnpm run build out foreman
pnpm exec rstest run --config rstest.app.config.ts test/app/foreman.test.ts
```

The app test uses a temporary T3 home and an ACP fixture. It exercises the installed panel and page at three sizes, the phone screens' data and the real T3 MCP bridge, delegates to a fixture child and creates a disabled one-time schedule.
