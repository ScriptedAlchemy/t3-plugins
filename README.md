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

For platform-specific plugins, the site keeps the current build and the most recent previous build. T3 Code keeps a local copy after installation. All other builds stay online because clients can load them by URL at startup.

## Build

You need Node 26, pnpm, and a T3 Code nightly that serves its plugin API. You don't need a T3 Code checkout.

```sh
pnpm install
pnpm run build out
```

This builds each plugin and packages it with `t3 plugins pack`. To build only some, name them: `pnpm run build out follow cpa`. The output directory must be new.

`T3_API_URL` chooses the plugin API, `t3_api`. Every command here uses it.

| `T3_API_URL` | API |
| --- | --- |
| Not set | The T3 Code that is running on this machine |
| `https://scriptedalchemy.github.io/t3code/t3_api/nightly.json` | The latest nightly on GitHub Pages |
| `https://scriptedalchemy.github.io/t3code/t3_api/v<version>` | One release |

Packaging uses the `t3` release with the same version as the API, and downloads it if needed. To use your own, set `T3_BIN`.

[The workflow](.github/workflows/publish.yml) runs on every push to `main` and every six hours, and publishes any plugin that changed. CI reads the nightly API from a single commit on T3 Code's `gh-pages` branch because the public site can lag behind the release. To build against another version, run it by hand with `t3_api_url`.

## Test

```sh
pnpm typecheck
pnpm test
```

`pnpm typecheck` downloads the types of `t3_api` first. To refresh them for your editor, run `pnpm types`. `pnpm test` runs the plugin tests with [Rstest](https://rstest.rs), which loads `t3_api` as a Module Federation remote. When `T3_API_URL` names a commit on GitHub's file host, as it does in CI, `pnpm test` and `pnpm run build` each download that API once with Git and load it from this machine.

`pnpm test:app` installs every plugin from `out` into a temporary T3 Code and checks that each one works. Run `pnpm exec playwright install chromium --only-shell` once first. It never touches your own T3 Code, and it uses no paid model. CI runs these tests before it publishes.

Follow the [pstack versioning instructions](plugins/pstack/README.md#change-the-pack) when the pack changes.

## Write a plugin

Import T3 Code's modules as `t3_api/<name>`, for example `t3_api/ui`. T3 Code supplies them when it loads the plugin, together with React and Effect.

Each plugin has an `rslib.config.ts` that passes its release and its remotes to [`definePlugin`](rslib.shared.ts). That uses the standard Module Federation plugin with the options from `t3_api/build`. Keep `src/release.ts` plain data, with only type imports from `t3_api`, because the build reads it outside T3 Code.

Then add the plugin to [`plugins.json`](plugins.json), which lists what gets built, and its icon to [`icons`](icons) as `<slug>.svg` or `<slug>.png`. Fill the whole square: T3 Code rounds the corners. The registry carries the icon as a data URL of at most 32 KB, so make a PNG 132 pixels wide. T3 Code versions without icons ignore it. A new icon needs no new `releaseId`.

## List a plugin from npm

A publisher can build a plugin elsewhere and ship it as one npm package per platform. Its entry in `plugins.json` has `npm` instead of source here:

- `packages` names the package for each platform, and `version` is their shared version.
- `sha256` is the hash of `federation-artifacts.json`, which is the same in every package and pins every other file. Take it from the publisher's own record, never from npm.
- `integrity` is optional. It holds the npm integrity of each package, from the same record.

The build downloads the packages, refuses any file that differs, and publishes a copy for T3 Code versions that cannot install from npm.

### TraceDecay releases

New TraceDecay releases need no change here. TraceDecay attaches `t3-companion.json` to a [release](https://github.com/ScriptedAlchemy/tracedecay/releases) after it has verified the npm packages. [A workflow](.github/workflows/companion.yml) checks for one every hour, and at once when TraceDecay sends the `tracedecay-companion-published` event with the release's `tag`. It builds and publishes the site only when the release is new.

Every build uses the newest public release that has this file, prereleases included. The file must name the release and the commit of its tag, and the npm packages must match its hashes. A build never goes back to an older version than the site lists, and it refuses a version whose hash changed. If a check fails, the site stays as it is.

The TraceDecay entry in `plugins.json` is only the oldest version to use, for when no release has the file. You don't need to update it. To point it at the newest release and build that, run

```sh
node scripts/companion-release.ts
T3_API_URL=https://scriptedalchemy.github.io/t3code/t3_api/nightly.json pnpm run build "$(mktemp -d)/out" tracedecay
```
