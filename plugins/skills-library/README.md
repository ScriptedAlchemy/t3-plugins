# Skills library

Install **Skills library** from Settings → Plugins on the machine running your providers, then restart T3 Code. This requires a host with the skills library service adapter from [t3code #695](https://github.com/ScriptedAlchemy/t3code/issues/695).

Turn on **Skills library** in Settings to share skills between Claude, Codex and Antigravity. The plugin uses the existing switch, `~/.agents/skills` and the environment's existing ownership journal. If sharing was already on, installing the plugin resumes it. Review conflicts in Settings and use Refresh after resolving them.

**Turn sharing off before disabling or uninstalling the plugin.** Wait for separate folders to be restored. Codex already reads the library, so its links are removed. Uninstalling alone leaves files and links in place. To finish an interrupted restore, reinstall the plugin on the same environment with sharing off and restart.
