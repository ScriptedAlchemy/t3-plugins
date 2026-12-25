---
name: swarm
description: "Fan out N parallel workers, drain them, and return one report. Use for $pstack:swarm, 'swarm this', or parallel coverage, races, gauntlets, and exploration."
disable-model-invocation: true
---

# Swarm

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. Spread simultaneous children over the role's seats with `target.seat`. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

## Start

Open a plan using the harness plan tool, or a list in the reply with one entry per phase before launching anything.

1. Frame
2. Fan out
3. Aggregate
4. Report

## Phase A: Frame

1. State the done predicate and the artifact or report the swarm must return.
2. Choose the shape. Partition into slices, race N workers on identical briefs, or mix both. For a race or mixed shape, declare `first pass`, `rank all`, or `best-of` before spawning.
3. Use `t3/pstack/swarm-workers`. A race between models needs a model from the user for each arm; pass it as `target.providerInstanceId` and `target.model`, with IDs from `orchestrator_capabilities`.

## Phase B: Fan out

Spawn all N workers with `delegate_task`, `role: "test"`, `isolation: "worktree"`, `mode: "async"`, and the target from step 3. Use the shared checkout only when a worker needs local resources; give each worker explicit output ownership.

A worktree starts at the parent checkout's committed local HEAD. Arrange a needed committed base before spawning, within existing authorization. A branch name in a brief cannot select the initial checkout. If the requested base cannot be arranged, report that placement cannot be honored.

Every brief stands alone. Include the goal, scope, exact slice or race arm, how to verify, and what to report. Reports use `PASS`, `ISSUES`, or `BLOCKED` with evidence. A worker that can prove a defect reports `ISSUES` and lists every issue it can prove, not only the first.

If a worker drops out, proceed with N-1 and note it.

## Phase C: Aggregate

Read the terminal results. Drop a result that does not record the SHAs and method its brief names, and respawn that worker once. After a second miss, record a gap. A gap does not count as a pass. For coverage, every required slice needs a result. For a race, apply the selection rule declared up front. Use first pass, rank all, or best-of. Do not paste raw worker dumps.

## Phase D: Report

Return one consolidated in-chat report with a result table, issue one-liners, gaps or dropouts, and the race rule when used.
