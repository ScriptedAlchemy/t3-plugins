# T3 Code plugins

The official plugins for the [ScriptedAlchemy fork of T3 Code](https://github.com/ScriptedAlchemy/t3code), built as Module Federation remotes and served over HTTPS.

**[See the plugins and their install commands](https://scriptedalchemy.github.io/t3-plugins/)**

Plugins run with full access to the machine that runs T3 Code. After you install one, restart T3 Code there and reload any browser clients.

## Which build to use

A plugin loads only in a T3 Code release with the same plugin API and Effect versions. The site lists builds for the latest nightly. Update T3 Code first if an install reports a version mismatch.

## What the site serves

[`registry.json`](https://scriptedalchemy.github.io/t3-plugins/registry.json) lists the current build of each plugin. T3 Code reads it in **Settings → Plugins**. URLs in it are relative to the file.

Each build has its own address, `<plugin>/<release>/<digest>/`, and the files there never change. **When you change a plugin, change its `releaseId` too.** A changed plugin that keeps its ID is not published, unless it was rebuilt for a new plugin API or Effect version. `url` points at the file that pins every other file in the build, and `sha256` is its hash:

- `package/lock.json` for a plugin that is the same on every platform. `web/`, `node/`, and `provider.json` beside `package/` are the unpacked remotes, for Module Federation hosts that load from a URL.
- `federation-artifacts.json` for a plugin with a build for each platform.

The memory planner is listed for reference. T3 Code already includes it.

Builds stay online, except that only the three newest are kept for plugins with a build for each platform. T3 Code keeps its own copy after an install.

## Build

[The workflow](.github/workflows/publish.yml) runs on every push to `main` and every six hours. It builds against the latest T3 Code release and publishes any plugin that changed. To build against another version, run it by hand with `t3code_ref`.

To build locally, use a T3 Code checkout with its dependencies installed.

```sh
node scripts/build.mjs ../t3code out
```

## Test

After a build, run the plugin tests with [Rstest](https://rstest.rs).

```sh
pnpm install
T3_ROOT=../t3code pnpm test
```

The tests load `t3_api`, T3 Code's plugin API, as a Module Federation remote. It comes from `out/t3-api`. To test against another version, set `T3_API_URL` to its Node manifest, for example `https://scriptedalchemy.github.io/t3-plugins/t3-api/<tag>/node/mf-manifest.json`. [`latest.json`](https://scriptedalchemy.github.io/t3-plugins/t3-api/latest.json) names the newest tag.

`pnpm test:app` installs every plugin from `out` into a temporary T3 Code and checks that each one works. It downloads the T3 Code release that `out` was built for, or uses the matching `t3` at `T3_BIN`. Run `pnpm exec playwright install chromium --only-shell` once first. It never touches your own T3 Code, and it uses no paid model. CI runs these tests before it publishes.

This repo builds `t3_api` until T3 Code [publishes it](https://github.com/ScriptedAlchemy/t3code/issues/575).

## Where things are

[`plugins.json`](plugins.json) lists what gets built, and [`plugins`](plugins) has the source. Builds and tests copy each plugin into the T3 Code checkout as `packages/t3-plugins-<name>`, because the plugins still use its workspace packages. T3 Code's own files are left alone.

T3 Code still has a copy of each plugin until [t3code#576](https://github.com/ScriptedAlchemy/t3code/issues/576) removes it. Make changes here. `copiedFrom` in `plugins.json` records the version that was copied, and CI warns if the copy in T3 Code changes after that.

The memory planner still builds from T3 Code, because its server uses it directly.
