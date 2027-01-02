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

You need Node 26, pnpm, and Git. You don't need a T3 Code checkout or a running T3 Code.

```sh
pnpm install
pnpm run build out
```

This builds each plugin and packages it with `t3 plugins pack`. To build only some, name them: `pnpm run build out follow cpa`. The output directory must be new.

`T3_API_URL` chooses the plugin API, `t3_api`. Every command here uses it.

| `T3_API_URL` | API |
| --- | --- |
| Not set | The T3 Code that is running on this machine, or the latest nightly if none serves the API |
| `https://scriptedalchemy.github.io/t3code/t3_api/nightly.json` | The latest nightly on GitHub Pages |
| `https://scriptedalchemy.github.io/t3code/t3_api/v<version>` | One release |

Packaging uses the `t3` release with the same version as the API, and downloads it if needed. To use your own, set `T3_BIN`.

[The workflow](.github/workflows/publish.yml) runs on every push to `main` and every six hours, and publishes any plugin that changed. CI reads the nightly API from a single commit on T3 Code's `gh-pages` branch because the public site can lag behind the release. To build against another version, run it by hand with `t3_api_url`.

## Test

```sh
pnpm typecheck
pnpm test
```

`pnpm install` downloads the types of `t3_api`, and fails if it can't reach the API. A repeat install may skip that step, so run `pnpm types` to refresh them for your editor. `pnpm typecheck` downloads them first.

`pnpm test` runs the plugin tests with [Rstest](https://rstest.rs), which loads `t3_api` as a Module Federation remote.

When GitHub hosts the API, each command downloads it once with Git and serves it from this machine. That covers the public site, such as `nightly.json`, and a commit on GitHub's file host, as in CI.

`pnpm test:app` installs every plugin from `out` into a temporary T3 Code and checks that each one works. Run `pnpm exec playwright install chromium --only-shell` once first. It never touches your own T3 Code, and it uses no paid model. CI runs these tests before it publishes.

Follow the [pstack versioning instructions](plugins/pstack/README.md#change-the-pack) when the pack changes.

## Write a plugin

Start with the action in T3 Code that the user wants to improve. Check its current upstream implementation and history first. A renamed or removed upstream feature alone is no reason to publish a plugin. Follow the [authoring skill](https://github.com/ScriptedAlchemy/t3code/blob/main/.agents/skills/author-t3-plugin/SKILL.md) to choose a host hook.

Reuse the existing action, permissions and data. For example, Linked Items arranges rows the thread already displays. CPA prepares a selected account while T3 reads hub usage. If you need a new hook, add a typed contract that other publishers can use. The host should discover your plugin through a configured registry or a selected remote without adding its ID to T3.

Verify the same action with the plugin absent, enabled and disabled. Check that refreshing a registry picks up a new release without rebuilding T3, and that a failed remote leaves the native action usable when it is safe to do so.

### Desktop and mobile

Every plugin works the same in the desktop app, the browser, and the iOS and Android apps, on a folded phone and an unfolded one. T3 Code shows each surface on all of them from the same release, so a plugin declares no mobile build of its own. Make sure the surfaces work there:

- Lay out from the width of the container, down to 320 CSS pixels, not from the window.
- Make every control at least 44 pixels under `@media (pointer: coarse)`, and never show information or a control only on hover.
- Navigate only through T3 Code's own actions. No `window.open`, new-window links, or "open on desktop" in place of a feature.

The build refuses a plugin that has a surface T3 Code cannot show on every platform, using `assertPluginSurfaceParity` from `t3_api/surface-parity`. `pnpm test` checks every plugin's release with it and looks for desk-only code in `src`. `pnpm test:app` runs each surface at a desktop size and with touch at a folded and an unfolded phone's size.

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
