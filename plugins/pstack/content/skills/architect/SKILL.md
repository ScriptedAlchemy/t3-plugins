---
name: architect
description: "Sketch types, signatures, and module structure before code, then stay in the loop while implementation fills in. Use for $pstack:architect, 'architect this', 'design this', or non-trivial work where jumping to code would lock in the wrong shape."
disable-model-invocation: true
---

# Architect

Spawn with `delegate_task`, `target: {"role": "<role id>"}`, and a brief that starts with `Read <pstack>/skills/poteto-mode/worker.md before anything else.`, using the absolute path from `<t3_pstack>`. A panel gets one child per `target.seat`. A pool gets one seat per task, with simultaneous children spread over its seats. A model the user names replaces the role. Keep each `taskId`, and end the turn after an async wave.

Trace every system the change touches. Sketch two distinct shapes before writing code. Start each sketch with caller usage, then give the types, signatures, and module boundaries that support it. Choose the shape where every state has one owner and callers need to know least about the implementation.

For a large or contested design, run **arena** with every seat of `t3/pstack/architect-runners` in place of `t3/pstack/arena-runners`. Give each runner the grounding evidence and ask for the same sketch. Keep the panel size and the Arena lifecycle and isolation rules.

If the user asks to review the design before implementation, show the sketch and pause. If implementation keeps exposing the same workaround, trace the new constraint and redesign before continuing.
