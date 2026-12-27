# pstack

This plugin supplies the pstack skills and 17 model roles. A skill names a role when it starts a subagent, and T3 Code picks the model. Your choices are saved in T3 Code, so they survive updates of this plugin.

1. In T3 Code, install **pstack** in **Settings → Plugins** and restart.
2. Choose a skill such as `pstack:architect` in the composer.
3. To change the models, open **Settings → Plugins → pstack**, or run `$pstack:setup-pstack` for suggestions. This is optional.

If the plugin is missing or disabled, T3 Code offers no pstack skills. When the pack is active, T3 Code disables duplicate native pstack plugins for Codex and Claude at launch. Other native plugins keep their settings. This release needs a host that supports the skill pack’s `replacesNative` declaration. An older version keeps the pstack release it has.

If you used `pstack/models.md`, the pack imports your model choices and comments once. Your current settings take priority. The original file stays in place.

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
