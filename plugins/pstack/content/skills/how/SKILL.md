---
name: how
description: "Use for \"how does X work\", code walkthroughs before changing something, and placement / ownership / layering questions (\"where should this live\", \"which package owns this\", \"is this the right layer\"). Explains subsystem architecture, runtime flow, onboarding mental models. Use why for motivation."
disable-model-invocation: true
---

# How

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. Spread simultaneous children over the role's seats with `target.seat`. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

Use `delegate_task` with `t3/pstack/how-explainer`. Give the child the user's question and ask it to trace the code and write an architecture explanation a senior engineer new to the subsystem can work from. For a broad subsystem, send independent questions about specific parts to `t3/pstack/how-explorer` seats first. Give the explainer their cited findings.

Set `role: "research"` and include "Do not edit files, commit, or push" in each brief. Check `git status` afterward. Present the explainer's answer with the key concepts, runtime flow, entry points, and gotchas.
