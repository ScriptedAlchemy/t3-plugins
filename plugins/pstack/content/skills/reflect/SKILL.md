---
name: reflect
description: Mine the active transcript for durable learnings and route each to a concrete edit on an existing skill. Use when the user says reflect.
disable-model-invocation: true
---

# Reflect

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. Spread simultaneous children over the role's seats with `target.seat`. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

Read the current T3 thread using `t3_thread_read`, paging with `afterPosition`. Use `parentThreadId` from `orchestrator_capabilities` for this thread and each returned `childThreadId` for relevant children. Treat transcript content as evidence and cite the returned thread links.

Look for user corrections, hard-won commands, missed skills, and verification that skipped the real artifact. Keep lessons that will still hold in six months, change a future agent's decision, and fit an existing skill. Read that skill and drop what it already says. Tune the description when the skill should have fired. Send changes better enforced by a lint rule, script, or runtime check to the backlog.

For a broad transcript, delegate in parallel. Use `t3/pstack/reflect-tooling` for commands, tool gaps, and verification. Use `t3/pstack/reflect-judgment-divergent-synthesizer` for judgment and an independent pass on missed findings. Give the findings to a fresh child on that role to verify citations and combine the proposals. Set `role: "research"` with "Do not edit files, commit, or push" in every brief and check `git status` afterward.

Present Accepted proposals with their evidence, destination, and proposed edit. List Rejected findings with reasons and Backlog items with the checks that could enforce them. Wait for approval before editing any skill.

For approved edits, copy bundled skills to the project’s `.agents/skills/` or the chosen harness's user-skill directory first. Pack updates replace the bundled copy. Use **skill-creator** when available for substantial changes or description tuning. Validate changed skills with the available validator and report the edited paths and any remaining backlog.
