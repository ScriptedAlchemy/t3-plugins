# pstack

This plugin supplies the pstack skill files and role defaults. T3 Code manages your enabled skills, resolves model choices and writes the installed pack. Your saved model choices stay in the server profile.

1. On a T3 Code server with installed pstack support, install **pstack** in **Settings → Plugins**.
2. Start that server with `T3CODE_PSTACK_PLUGIN=t3/pstack`. Enable pstack in T3 Code and open a project.
3. Choose a skill such as `pstack:architect` in the composer.

If the selected plugin is missing or disabled, skills remain unavailable. Re-enable it and restart, or remove the environment variable and restart to restore the bundled pack.

The [runtime content](content) comes from the [T3 Code fork](https://github.com/ScriptedAlchemy/t3code/tree/c21c66557f50/packages/pstack). It includes the [original license](content/LICENSE) and [source revision](content/UPSTREAM.json). The test corpus stays out of the distribution. Bump the version in `pack.json` for every change to the pack so a server can distinguish it from a cached copy.
