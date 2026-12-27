# Verify a scoped change

Choose a specific outcome and the smallest check that proves it. Give each worker a scope, an isolated workspace and a clear stopping point. When a check fails, preserve the failure and try the same check after the fix. Stop once the result is clear.

## Review the evidence

Use [show-me-your-work](../../skills/show-me-your-work/SKILL.md) to record each decision and its evidence. A reviewer should be able to tell which revision passed and which cases remain unverified.

## Verify a queue

Use [Autopilot-stack](../../skills/poteto-mode/playbooks/autopilot-stack.md) when you want to review and merge the changes yourself. Use [Autopilot-full](../../skills/poteto-mode/playbooks/autopilot-full.md) when you have authorized merges. Verify each change against its intended base.

## Run many projects in parallel

A T3 thread gives a coordinator durable history on its environment. It directs isolated workers through `delegate_task`. Work continues while that environment remains running; a worktree does not provide another machine. Start each task with `$pstack:poteto-mode`. The coordinator gives each worker the [worker brief](../../skills/poteto-mode/worker.md), the model role, and the acceptance criteria.

A few habits help:

- Give each body of work its own Project, such as a feature, a migration, a perf push, or a tech-debt cleanup. Several can run side by side.
- Drag related chats into the Project, finished ones included. They become context for every agent in it.
- Give each PR a verification swarm before it merges, and let Autopilot-stack or Autopilot-full carry the queue.
- Ask the coordinator for a plan backed by data, and have it answer open questions with prototypes before it asks you.

One prompt can carry a whole Project, from research through execution:

```text
$pstack:poteto-mode refactor this repo so its architecture is more agent friendly. use $pstack:correct and $pstack:architect on past commits and review comments to find the mistakes agents make most here. use $pstack:recall for context from past chats. answer open questions with prototypes instead of asking me. come back with a plan backed by real data. once i approve it, run it with autopilot-stack or autopilot-full, and ask me which.
```

Next: [Steer with principle names](./08-principles.md).
