# pstack

pstack is a set of rigorous agent workflows for T3 Code, such as `architect`, `arena`, `how`, `why` and `poteto-mode`. Its steps can run on different providers, so one `$pstack:architect` can compare designs from two makers' models. It derives from [Lauren Tan's pstack](https://github.com/cursor/plugins/tree/main/pstack).

To work on the plugin itself, skip to [Change the pack](#change-the-pack).

## Install it

1. In T3 Code, open **Settings → Plugins** and pick the environment that runs your threads.
2. Select **Install** next to **pstack**, then **Restart**. The restart stops agents running there.

The `pstack:` skills then appear in the composer for every provider, on your phone too. If they don't, check that pstack is installed and enabled in that environment.

This release needs a T3 Code version that supports the skill pack's `replacesNative` declaration. An older version keeps the pstack release it has.

## Run a workflow

Type `$` or `/` in the composer and pick a skill, for example `$pstack:architect design the cache layer`. For rigorous work, start with `$pstack:poteto-mode`, which picks other skills as it goes. `$pstack:poteto-help` helps you choose. The [pstack guide](content/docs/guide/README.md) covers each workflow.

- Attach a skill to each new task. Mentioning pstack without one, as in "use pstack principles", only tells the agent where the skills are. It runs no workflow.
- Helper agents appear under the thread as tasks you can open, follow or stop.
- Long-running workflows can create scheduled tasks and watch pull requests. Remove schedules you no longer need.

### OpenCode

Workflows need T3 Code's agent tools. OpenCode does not get them when its **Server URL** is set, even to a localhost address. The skills still appear in the composer, but sending one reports that pstack is unavailable. Leave **Server URL** empty so that T3 Code manages the server.

## Choose models

This is optional. pstack has 17 model roles, such as the agent that fixes bugs. By default T3 Code picks their models from the providers you have now, so the picks change when you add or remove one.

To choose yourself, open **Settings → Plugins → pstack** on web or desktop. For suggestions, run `$pstack:setup-pstack`. It saves only the changes you accept. Changes apply to new tasks without a restart, and T3 Code keeps them when the plugin updates. To use a model for one task, name it in your message.

Arena runners, architect runners and interrogate reviewers are panels, which run all their models together. Every other role is a pool, which runs one model per task.

### When a model is unavailable

1. If you chose the model, T3 Code first tries the same model on another of your providers. It skips this step for a model that your **Never use** list rules out.
2. Otherwise, a pool uses the first model in its list that can run. A panel runs that seat on your thread's model.
3. If nothing in a pool can run, it uses your thread's model too.

The agent is told about each replacement and should pass it on to you. If your thread's provider cannot start the task either, the task fails with an error.

A panel left on its defaults uses a different maker for each seat, so it runs fewer seats when you have fewer makers. **Never use** does not stop a role from using your thread's model. See [Choose a plugin's models](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/user/plugins.md#choose-a-plugins-models) for all the options.

## Use linked environments

Skills run on the machine that runs the thread. Install pstack in each environment where you start pstack threads, and choose models there, because each environment has its own providers and choices.

Model roles work only for tasks on the thread's own machine. When an agent sends a task to a linked machine, it must name one of that machine's models, and your role choices and their fallbacks do not apply.

## Turn it off or on

Open **Settings → Plugins → pstack** in the environment that runs your threads. Select **Disable** or **Enable**, then **Restart**. Your model choices are kept while it is off.

## If you also have pstack for Codex, Claude Code or Cursor

- **Codex and Claude Code:** while this plugin runs, T3 Code turns the native pstack plugin off in the sessions it starts, so agents see one copy. Your other native plugins keep their settings, and sessions outside T3 Code keep native pstack. If you disable this plugin, new T3 Code sessions can use the native copy again.
- **Cursor:** T3 Code's skills replace the native ones in the composer only. The native plugin stays on, so remove it in Cursor if agents mix up the two.

## Move from the built-in pstack

T3 Code used to include pstack. After you update from such a release, install the plugin once in each environment to get the skills back.

- **If you turned the built-in pstack off,** a plugin you already have starts turned off too, also after a rollback. A plugin you install later starts on. To turn it back on, see [Turn it off or on](#turn-it-off-or-on).
- **Model choices saved in Settings** are kept.
- **Model choices in `pstack/models.md`** are no longer read. The file stays in T3 Code's data folder, by default `~/.t3/userdata/pstack/models.md`. An earlier release may have imported it already, so check **Settings → Plugins → pstack** first, then enter any choice that is missing.
- **Project notes** are copied when you ask `$pstack:setup-pstack` to copy your older notes. Run it in the environment that has them. The originals stay in place and nothing is replaced. If a project already has new notes, its older ones go into `previous-notes` inside that project's folder.

## Change the pack

This repository is the source of the pack. Edit [`content`](content) directly, and keep it written for T3 Code's composer, providers and delegation. [`pack.json`](pack.json) names the files that must stay executable.

**Bump the version in `pack.json`, `package.json` and `content/plugin.json` for every change to the pack**, so a server can distinguish it from a cached copy.

[`src/roles.ts`](src/roles.ts) defines the roles and their defaults. A role's ID comes from its title: lowercase, with `-` for everything else. The user's saved choice is stored under that ID, so do not rename one. Content names a role by its full ID, such as `t3/pstack/bug-fix`.

Never name a model in a default or in the content. People add and remove providers all the time, so a default says `auto`, and T3 Code picks from the models they have now. End a pool with `inherit`.

The pack derives from [Lauren Tan's pstack](https://github.com/cursor/plugins/tree/main/pstack) under the [MIT license](content/LICENSE). [`content/UPSTREAM.json`](content/UPSTREAM.json) records the last upstream revision that was reviewed. Compare against it, apply the changes that fit, and update it only after that review. The build uses the committed files and downloads nothing.

## Test

`pnpm test` in the repository root runs both sets:

- [`test`](test) checks the pack's files, that every role ID in the content exists, and that no instruction needs a Cursor-only feature.
- [`statechart-tests`](statechart-tests) holds the tests of the statechart skill and their models. They are not part of the pack. To run only these, use `pnpm test` in this directory.

Set `TLA2TOOLS` to the path of `tla2tools.jar` to include the tests that run TLC. Three property tests need `fast-check`, which this repository does not install. Two are skipped without it. The third also needs TLC, so run it by hand:

```sh
node --test statechart-tests/differential.fast-check.ts
```
