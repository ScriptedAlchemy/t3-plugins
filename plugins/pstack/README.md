# pstack

This plugin supplies the pstack skill files and role defaults. T3 Code resolves your model choices and writes the installed pack. Your saved model choices stay in the server profile.

1. In T3 Code, install **pstack** in **Settings → Plugins** and restart.
2. Choose a skill such as `pstack:architect` in the composer.
3. Run `$pstack:setup-pstack` once to choose models.

If the plugin is missing or disabled, T3 Code offers no pstack skills. It has no copy of its own. Releases up to `0.1.17-nightly.20261224.441` do have one, and use it instead of this plugin.

## Change the pack

This repository is the source of the pack. Edit [`content`](content) directly, and keep it written for T3 Code's composer, providers and delegation. `content/roles.json` defines the role defaults. [`pack.json`](pack.json) names the files that must stay executable.

**Bump the version in `pack.json` and `package.json` for every change to the pack**, so a server can distinguish it from a cached copy.

The pack derives from [Lauren Tan's pstack](https://github.com/cursor/plugins/tree/main/pstack) under the [MIT license](content/LICENSE). [`content/UPSTREAM.json`](content/UPSTREAM.json) records the last upstream revision that was reviewed. Compare against it, apply the changes that fit, and update it only after that review. The build uses the committed files and downloads nothing.

## Test

`pnpm test` in the repository root runs both sets:

- [`test`](test) checks that T3 Code can read the pack, and that it has no instructions for Cursor-only features.
- [`statechart-tests`](statechart-tests) holds the tests of the statechart skill and their models. They are not part of the pack. To run only these, use `pnpm test` in this directory.

Set `TLA2TOOLS` to the path of `tla2tools.jar` to include the tests that run TLC. Three property tests need `fast-check`, which this repository does not install. Two are skipped without it. The third also needs TLC, so run it by hand:

```sh
node --test statechart-tests/differential.fast-check.ts
```
