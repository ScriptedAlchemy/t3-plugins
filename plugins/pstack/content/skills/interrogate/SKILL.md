---
name: interrogate
description: "Use for \"interrogate\", \"adversarial review\", \"multi-model review\", \"challenge this\", \"stress test this code\", \"find blind spots\", or \"tear this apart\". Adversaries try to break a change or design, and only findings proven by a run survive."
disable-model-invocation: true
---

# Interrogate

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. A panel gets one child per `target.seat`. A pool gets one seat per task, with simultaneous children spread over its seats. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

Adversaries try to break a change or a design. A finding survives only when a run proves it. Report the findings. Do not apply fixes.

## Frame

The scope is what the user names. Otherwise it is the branch diff from its merge base with the base branch, through the working tree. State the intent with the **in-your-own-words** skill, from the user's message, the commits, and the PR description. Ask the user when the intent is unclear.

## Fan out

Run Phase A steps 3 and 4 and Phase B of the **arena** skill, with four changes. Use every seat of `t3/pstack/interrogate-reviewers` in place of `t3/pstack/arena-runners`. Each adversary uses `delegate_task`, `role: "review"`, and `isolation: "worktree"`. A worktree begins at the committed local HEAD. When the scope includes uncommitted changes, save a patch to an absolute shared path and ask each adversary to apply it in its own worktree before running the repro; report if the needed files cannot be made available. Do not commit, push, or alter the parent's checkout. In place of the arena task and rationale, give each adversary the scope, the intent, and this brief:

> Break this change. Prove each finding with a run against the real code, such as a failing test, a repro script, or command output that shows the wrong behavior. For a design or plan, run a prototype or probe the current tree. Keep repros in your own worktree. Report each finding with a title, the exact command, the output it printed, and the output the intent requires. Leave out anything you did not run. That covers style, naming, structure, and risks that need a future change to matter. No findings is a valid result.

## Verify

Verify each finding per arena Phase F by rerunning its command. Keep a finding when the output shows the failure and the failure breaks the intent. Drop the rest. Merge findings that share a root cause.

Skip arena Phases C, D, and E. Adversaries find different failures, so the verdict keeps every verified finding, not one adversary's list.

## Output

- **Intent**: the restatement.
- **Findings**: for each verified finding, the command, its output, how it breaks the intent, and the adversaries that found it. Say "no verified findings" when none survive.
- **Dropped**: for each adversary, the count of dropped findings and why.
