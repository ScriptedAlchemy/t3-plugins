# Set up pstack

[Guide](./README.md) · Next: [Poteto mode](./02-poteto-mode.md)

## Enable the pack

Install pstack in **Settings → Plugins** and restart T3 Code. Its skills then appear in the composer as `$pstack:` chips for every provider. Select `$pstack:poteto-mode` for a task.

## Choose your models

You can skip this step. pstack has 17 roles, such as the agent that fixes bugs or the panel that reviews a change, and T3 Code picks a model for each one from the providers you have now. When you add or remove a provider, the choice follows.

To decide yourself, open **Settings → Plugins → pstack** and choose a model and effort for each role. The same page has a list of providers and models that pstack must never use. A panel runs every seat, so more seats mean more subagents. A pool uses one seat per task. When a model is unavailable, a pool moves on to its next seat and a panel seat uses the chat's model.

For suggestions, run `$pstack:setup-pstack`. It looks at your current providers and the preferences you saved, proposes changes with a reason for each, and saves the ones you accept.

A change applies to the next subagent. Each environment keeps its own choices. To use a model for one task only, name it in the prompt.

## Bring your older project notes

T3 Code used to include pstack. If pstack kept notes for your projects then, ask `$pstack:setup-pstack` to copy them for this plugin. The originals stay where they are, and notes you already have are not replaced. If a project has both, look for the older ones in `previous-notes` inside that project's folder.

## Run your first task

Attach `$pstack:poteto-mode` and describe the outcome, for example `fix the stale project title after reconnect`. The parent selects a playbook, tracks its steps, delegates bounded work, and verifies the result. Attach the skill to each new task. There is no sticky mode to enable.

Use `$pstack:poteto-help` for routing. Read [understand](./03-understand.md), [design](./04-design.md), or [verify and ship](./06-verify-and-ship.md) for focused workflows.
