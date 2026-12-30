# Tool output search

Finds text in what tools returned in a project's past threads: command output, tool results, file edits, and file and web searches. T3 Code's own search covers messages. Use this one for an error or a value that no message repeats.

Version 2 requires a T3 Code server that supports plugin actions in the thread menu. Install **Tool output search** in **Settings → Plugins** on the server that holds the threads, then restart that server. The first index of a long history takes a while. Results say so until it is complete.

- **Agents** get the `tool_output_search` tool. It searches the agent's own project and returns one result per thread, with the thread and item IDs that `t3_thread_read` takes.
- **You** can open **Search tool output** in the thread's **More** menu on web, desktop, and phones. This searches the current project. To choose another project, open the plugin in **Settings → Plugins**.

All words must be in the same tool result. Quote a phrase to keep its words together. Archived threads are left out unless you include them. A result that was rewound or deleted since is never shown.

T3 Code nightlies before 29 December 2026 had this search built in, as `source=tools` of `t3_thread_search`. Install the plugin to keep it. It reads the same threads, so old output is found again after the first index. Unlike the built-in search, it covers one project at a time, and it leaves out plans, subagent results and provider errors.

The index holds words and item IDs, not the text itself, and stays on the server in the plugin's cache folder. Every result is read again from the thread. Removing the plugin or the project removes the index and changes no thread.
