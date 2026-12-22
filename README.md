# T3 Code plugins

The official plugins for the [ScriptedAlchemy fork of T3 Code](https://github.com/ScriptedAlchemy/t3code), built as Module Federation remotes and served over HTTPS.

**[See the plugins and their install commands](https://scriptedalchemy.github.io/t3-plugins/)**

Plugins run with full access to the machine that runs T3 Code. After you install one, restart T3 Code there and reload any browser clients.

## Which build to use

A plugin loads only in a T3 Code release with the same plugin API and Effect versions. The site lists builds for the latest nightly. Update T3 Code first if an install reports a version mismatch.

## What the site serves

[`registry.json`](https://scriptedalchemy.github.io/t3-plugins/registry.json) lists the current build of each plugin. Its format may change until [t3code#570](https://github.com/ScriptedAlchemy/t3code/issues/570) settles it. URLs in it are relative to the file.

Each build has its own address, `<plugin>/<release>/<digest>/`, and the files there never change. How `url` and `sha256` work depends on the `kind`:

| Kind | `url` | `sha256` |
| --- | --- | --- |
| `provider` | `provider.json`, which T3 Code loads at every start | All files in the build |
| `feature` | An archive to unpack and install. The remotes are also served unpacked, under `web/` and `node/`. | `lock.json` in the archive |
| `companion` | A directory that T3 Code downloads and verifies | `federation-artifacts.json` in that directory |
| `memory-planner` | A Node container to run from a local path | All files in the build |

Provider and feature builds stay online. Only the three newest builds of each companion do, because T3 Code keeps its own copy after an install.

## Build

[The workflow](.github/workflows/publish.yml) runs on every push to `main` and every six hours. It builds against the latest T3 Code release and publishes any plugin that changed. To build against another version, run it by hand with `t3code_ref`.

To build locally, use a T3 Code checkout with its dependencies installed.

```sh
node scripts/build.mjs ../t3code out
```

[`plugins.json`](plugins.json) lists what gets built. The CPA source is in [`plugins/cpa`](plugins/cpa). The other plugins still build from `packages/plugin-*` in T3 Code and will move here.
