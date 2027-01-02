# Machines

Shows an agent the load of its own machine and every linked one in a single call, so heavy work goes where there is room. It reports and advises. It never blocks or moves work.

Install **Machines** in **Settings → Plugins** on every linked machine, in the same version, then restart T3 Code there. Linked machines must already be [linked](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/user/remote-access.md). The plugin opens no connection of its own.

- **Agents** get the `machine_load` tool. Each turn also carries one short instruction to call it before builds, test suites or many workers, and to leave small tasks where they are.
- Each machine has a verdict with its reason, and the list starts with the most free one.

## Link a machine the first time

T3 Code lets a plugin read a linked machine only through a thread on that machine, and does not tell the plugin which threads exist. The first call therefore lists a new machine as `unknown` and asks for a thread. The agent finds one with `t3_thread_list` and passes it in `threads`. The plugin remembers it in `userdata/machines/threads.json`, and each answer names the newest thread that ran on that machine since its last restart, so later calls need no input.

## What the figures mean

Sizes are in GB of 1,000,000,000 bytes.

| Figure | Meaning |
| --- | --- |
| `cpuUsedPercent` | Use of all CPUs over half a second |
| `loadPerCpu` | One-minute load average divided by the CPU count. Windows has none |
| `memoryFreeGb` | Memory that programs can take without swapping, so file cache counts as free. Linux: `MemAvailable`. macOS: free, purgeable and file-backed pages, as T3 Code counts them. Windows: available memory |
| `memoryPressure` | Only on macOS, and only when the system reports `warning` or `critical` |
| `diskFreeGb` | Free space on the volume of T3 Code's data folder (`T3CODE_HOME`, or `~/.t3`), which also holds its worktrees |
| `gpus` | NVIDIA GPUs through `nvidia-smi`, and the GPU of a Mac. Other GPUs are left out. A GPU that shares the system's memory has no memory figure of its own |

A figure that cannot be read is left out and does not count against the machine. On Linux and Windows the only program started is `nvidia-smi`. On macOS they are `vm_stat`, `sysctl` and `ioreg`. Each one is stopped after a second.

The worst figure decides the verdict. GPU use does not count, because most work needs no GPU.

| | Busy | Overloaded |
| --- | --- | --- |
| CPU used | 70% | 90% |
| Load per CPU | 1 | 2 |
| Memory free | 15% or less | 5% or less |
| macOS memory pressure | warning | critical |
| Disk free | 20 GB or less | 5 GB or less |

## When a machine does not answer

It stays in the list as `unknown` with a reason, and the other machines are still reported. The plugin waits at most 5 seconds for each, all at once.

T3 Code gives a plugin the same refusal when a machine is unreachable, has no or another version of this plugin, or no longer has the remembered thread, so the reason names all three. `t3_environment_links` tells whether the machine is reachable. T3 Code leaves machines with an expired link out of the list it gives the plugin, so they are missing here. `t3_environment_links` shows them.

A linked machine that calls this one receives the same figures and the ID of a recent thread, and nothing else about your threads.
