# Machines

Shows an agent the load of its own machine and every linked one in a single call, so heavy work goes where there is room. It reports and advises. It never blocks or moves work.

Install **Machines** in **Settings → Plugins** on every linked machine, in the same version, then restart T3 Code there. Linked machines must already be [linked](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/user/remote-access.md). The plugin opens no connection of its own.

- **Agents** get the `machine_load` tool. Each turn also carries one short instruction to call it before builds, test suites or many workers, and to leave small tasks where they are.
- Each machine has a verdict with its reason, and the list starts with the most free one.

## What the figures mean

Sizes are in GB of 1,000,000,000 bytes.

| Figure | Meaning |
| --- | --- |
| `cpus`, `cpuUsedPercent` | CPUs that T3 Code may use, and their use |
| `loadPerCpu` | One-minute load average divided by the CPU count. Windows has none |
| `memoryFreeGb`, `memoryTotalGb` | Memory. Free is what programs can take without swapping, so file cache counts as free |
| `diskFreeGb` | Free space on the fullest volume that holds T3 Code's data or worktrees |
| `pressure` | Where work is stalling: `memory`, `disk`, `cpu` or `io`, each `elevated` or `severe`. Calm ones are left out |
| `gpus` | NVIDIA GPUs through `nvidia-smi`, and the GPU of a Mac. Other GPUs are left out. A GPU that shares the system's memory has no memory figure of its own |

CPU count and use, memory, disk and pressure are T3 Code's own, the same as in `t3_environment_read`. The plugin adds the load average, the system and the GPUs. The only program it starts is `nvidia-smi`, or `ioreg` on macOS, and it stops it after a second.

A figure that cannot be read is left out and does not count against the machine.

The worst figure decides the verdict. GPU use does not count, because most work needs no GPU.

| | Busy | Overloaded |
| --- | --- | --- |
| CPU used | 70% | 90% |
| Load per CPU | 1 | 2 |
| Memory free | 15% or less | 5% or less |
| Pressure, including low disk space | elevated | severe |

## When a machine does not answer

It stays in the list as `unknown`, and the other machines are still reported. The plugin waits at most 5 seconds for each, all at once. The reason says what to do:

| Reason | What to do |
| --- | --- |
| Its link expired | Link it again |
| The plugin is not enabled there | Enable it in **Settings → Plugins** on that machine |
| Another version runs there | Update the plugin there |
| Unreachable | Check that the machine is on and T3 Code runs |
| It refused the read | Link it again |
| No answer in time | Try again later |

A linked machine that reads this one receives these figures and nothing else. That read uses a second tool, `own_load`, which agents do not need.
