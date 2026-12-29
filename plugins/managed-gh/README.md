# Managed GitHub CLI

Agents that check a pull request with `gh` spend your GitHub quota on data T3 Code already has. This plugin refuses those reads and tells the agent which T3 Code tool to call instead: `pull_request_read` for status, checks and review comments, or `ci_logs` for failed checks. It also refuses shell loops that poll GitHub.

It replaces the **Send agents' GitHub reads through T3** setting of earlier T3 Code versions. If you had that setting on, install **Managed GitHub CLI** from **Settings → Plugins** and restart the server to keep it. It has no settings. To go back to plain `gh`, turn the plugin off and restart.

Writes, other reads, and commands for another GitHub host run in your own `gh`. An agent can prefix a command with `T3_GH_DIRECT=1` to read directly, except to poll.

The plugin covers agents that T3 Code starts on the machine that runs it. A command that names `gh` by its full path is covered only in Claude. This saves requests. It is not a security boundary.
