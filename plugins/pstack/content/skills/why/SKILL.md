---
name: why
description: "Use for 'why does X work this way', 'why we picked Y', design rationale, regressions, postmortems, or data-backed thresholds. Returns a cited read on decisions and tradeoffs. Use how for runtime behavior."
disable-model-invocation: true
---

# Why

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. Spread simultaneous children over the role's seats with `target.seat`. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

Read the commits and PR discussions that introduced the target and each later change. Cite the authors' reasons, mark inferences, and say what the record leaves open. Use **how** for runtime behavior.

Anchor the work on the relevant symbols and files. If the git and PR record answers the question, report it directly. If it is thin, discover relevant sources such as project decisions, issues, docs, chat, or production evidence. For independent sources, delegate one investigation per source to `t3/pstack/why-investigators` seats. Give each child the user's question and the code and history anchors. Ask for cited evidence and any gaps. For a broad investigation, send the findings and original question to `t3/pstack/why-synthesizer` to check the citations and assemble the answer.

Set `role: "research"` and include "Do not edit files, commit, or push" in every brief. Check `git status` afterward.
