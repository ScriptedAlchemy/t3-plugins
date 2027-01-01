# Codex Computer Use

Lets Codex accounts with their own home use the native Computer Use that is set up in `~/.codex` on the Mac that runs T3 Code. Codex's default home needs nothing from this plugin when Codex lists the skill itself.

Older versions of T3 Code did this without a plugin. To keep it after an update, install **Codex Computer Use** in **Settings → Plugins** on that Mac and restart T3 Code. There is nothing to move: homes that T3 Code set up before keep their `config.toml`, and an account or project where you turned Computer Use off stays off.

## What it does

- When a Codex session starts in a separate home, it adds the `computer-use@openai-bundled` plugin and the `node_repl` server to that home's `config.toml`. It copies only the tool's own settings from `~/.codex`, never credentials. It does nothing if the home already configures either one, turns plugins off or links to a shared `config.toml`.
- Before each turn it checks that Computer Use is set up and allowed, then tells Codex where the installed instructions are. If it is off or incomplete, it tells Codex not to use it.
- It lists the skill in Agent Tools when Codex doesn't, so you can turn it off for a project.

Ask in plain language, for example "Use Calculator to multiply 7 by 6". Computer Use controls the Mac that runs T3 Code, even from a remote client. macOS permissions, project restrictions and confirmations still apply.

To keep an account from using it, set `enabled = false` in the `[plugins."computer-use@openai-bundled"]` table of its `config.toml`.

While the Cua Driver plugin is installed, T3 Code uses that instead and does not call this one.

## Requirements

macOS, and a T3 Code release that calls the `codex-session` service. Older releases have the feature built in and ignore the plugin.
