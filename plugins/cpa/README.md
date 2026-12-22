# CLIProxyAPI for T3 Code

This Module Federation remote prepares an existing Codex or Claude Code instance to use a CLIProxyAPI (CPA) server. The Node remote selects the endpoint and configures the driver. The web remote adds settings to the provider card. You can install it independently of TraceDecay.

The provider instance retains its identity in T3. Give a dedicated instance a recognizable name, such as **Office proxy**, so you can keep using a direct account in another instance. A proxy selection applies to the whole instance, including chat and provider-backed generation. Check the proxy operator's data handling and charges before sending prompts.

## Install

CPA 2.1.0 uses T3's format 2 provider preparations. To install or update an account that already uses CPA, register the versioned descriptor on the T3 server and restart the desktop app or server. Reload any web clients. Keep the existing server profiles and provider selections.

```sh
t3 plugins add <provider.json URL>
t3 plugins status
```

Copy the current URL from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). T3 loads the remote code from that location at startup. Use a trusted publisher and keep earlier versions available for rollback. Catalog labels require a T3 build with support for `catalog.displayNames`.

For a source build, use the Node version in the T3 checkout with its workspace dependencies already installed. Start in this package and set T3_ROOT to the absolute path of that checkout. The build links the host dependencies locally to share its Effect runtime.

```sh
node build.mjs "$T3_ROOT"
"$T3_ROOT/scripts/node_modules/.bin/tsc" -p .
```

Serve `dist/provider.json`, `dist/node/` and `dist/web/` together under a versioned URL. Serve JSON and JavaScript directly with their correct content types and allow cross-origin requests for the browser files. Keep private profiles outside this directory. T3 also accepts loopback HTTP for local tests.

### Legacy distributions

Only older T3 checkouts with the artifact store support the following packaging commands. They read `dist/release.json`, a copy of the descriptor.

```sh
node package.mjs "$T3_ROOT" ../cpa-only
node package.mjs "$T3_ROOT" ../cpa-with-tracedecay "$TD_DISTRIBUTION"
```

The last command is optional. For a byte comparison, keep the same T3 checkout and dependencies and compare the installed inventory digest after extracting this source archive at a different depth. TD_DISTRIBUTION names an installed TraceDecay distribution containing plugin-artifacts. Each packaging command requires a new output directory. It copies any base store, verifies the selection, then stages public web assets and a sealed plugin-artifacts store for the build machine. Keep both directories together. For a custom T3 build use T3CODE_PLUGIN_ARTIFACT_STORE pointing at the staged store and load the selection's environment entries for both the server and web build. Use T3CODE_PACKAGED_PLUGIN_ARTIFACT_STORE for a packaged store that T3 should copy into its own state directory at launch. Rebuild the web host when changing the selection. Avoid modifying a running installation.

## Configure the server

1. In the state directory of the T3 server that runs the provider, create a private directory named `cpa` (mode 0700 on Unix). The default server state directory is under the T3 home at `userdata`.
2. Copy [profiles.example.json](profiles.example.json) to `cpa/profiles.json` there. Set the file mode to 0600 on Unix. The plugin rejects group or world permissions on that file. On Windows restrict access to the server account.
3. Replace the example addresses with one to four trusted origins and fill in the CPA client key on the server. All origins in the profile must be trusted to receive that key. Keep the file private and outside this package. Choose public names for profiles and alternate orders. T3 sends those names to clients.
4. Start or restart that T3 server. Under **Settings → Providers**, open the intended unmanaged Codex or Claude Code instance. Choose **Setup → Provider preparation → CLIProxyAPI · office**. This uses the order in the example. Choosing **CLIProxyAPI · office-backup-first** instead checks the second address first. A single update selects the plugin and the order.
5. Enable the instance. **Endpoint 2 · Startup catalog (1)** means the second address in the selected order answered and supplied one model ID. Check provider status separately before sending a request. A successful catalog read does not establish driver readiness or verify billing.

## Choose and recover a route

The optional `orders` object maps public names to lists of positions starting at 1. For example, `[2, 1]` tries the backup then the primary, while `[2]` limits that choice to the backup. Neither requires copying the key or pasting a URL into T3. Add another profile for a different key. Use up to 64 unique names across the file. A name starts with a letter or digit and can include dots, hyphens and underscores, up to 64 characters. The complete file must fit in 64 KiB. An invalid file publishes no choices.

- If a catalog is temporarily unavailable, disable and re-enable the instance to probe again. Refresh checks the existing driver. Restart the server after editing the file to reload the choice list.
- If a selected profile or plugin disappears, the instance stays unavailable. Restore it or explicitly choose another route. Choose **Off** to return to the original account. Disable automated work before changing an instance's destination.
- A v1 development selection needs explicit reselection in v2. Old plain profile or URL variables are ignored and can be removed from the environment. The plugin does not migrate the fork's native proxy settings.

Use HTTPS. HTTP is allowed for loopback. A profile can explicitly set `allowInsecureHttp` to true for a trusted private HTTP deployment, which sends the key and traffic without TLS. An optional /v1 suffix is normalized. Credentials in URLs, other paths, query strings, fragments, redirects, and addresses outside the selected profile are rejected.

## How routing works

At instance creation the remote checks GET /v1/models in order. Each check has 1.5 seconds and a 1 MiB response limit. The first usable catalog supplies the exact model IDs to T3. Both drivers receive every valid ID from the selected endpoint, so a shared catalog can show multiple model families under Claude and Codex. A listing does not guarantee that a model accepts both protocols.

On hosts that support catalog display names, the picker uses the endpoint’s `display_name`, then the matching driver’s name, then a formatted or unchanged ID. Selections and requests always use the original ID. If the preparation exceeds T3’s 64 KiB limit, CPA retries without labels before trying the next address.

Catalog and driver metadata may reveal the selected endpoint host. The settings selector receives only public preset IDs and labels. Codex uses the selected origin's Responses endpoint, and Claude Code uses its Anthropic-compatible endpoint. The key reaches the CLI as a sensitive environment variable. The plugin does not start a proxy, migrate existing fork settings, switch endpoints during a request or retry a generation. The provider and proxy can still apply their own policies.

An unavailable selection, unusable catalog or conflicting CLI routing options prevent startup. For Codex, use an unmanaged instance. Avoid conflicting authentication variables or Claude settings that redefine the route. A pinned Claude route rejects conflicts on the settings paths checked by T3. Use trusted server-side plugins, provider executables and workspaces. T3's normal availability, installation, model and usage checks still apply. The dedicated editor is available in the web UI shared by desktop. Mobile has no dedicated editor.

## Use with TraceDecay

Open assisted decision review or opt into a completed-run summary. Choose **Connected T3 provider**, then the prepared instance and a model that its proxy serves. TraceDecay v6 receives the instance and model IDs and an opaque revision from T3. T3 runs the provider and returns structured output. There is no automatic switch to a separately configured HTTP generator. Hosted Scout does not call a model.

V5 follows the instance ID. With v6, select the provider again after upgrading from v5 or changing the account or provider settings. If the provider cannot identify its account, restarting T3 or recreating the instance also requires a new selection. The revision cannot detect changes behind the same proxy address. Check the proxy configuration separately.

Disable summaries and stop pending reviews before repurposing an instance, turning off CPA or downgrading. A stopped or interrupted request may already have incurred usage. Remove the preparation selection before uninstalling the remote. On a compatible host a missing selected remote leaves that instance unavailable. Older hosts may ignore the selection marker.

## Verify locally

```sh
T3_ROOT="$T3_ROOT" node --test test/*.test.mjs
T3_ROOT="$T3_ROOT" TRACEDECAY_ROOT="$TD_ROOT" node --test test/*.test.mjs
```

Run these commands after building CPA. The second uses a compatible TraceDecay checkout with its T3 plugin built. Without that checkout the composition test skips. For a legacy combined distribution, also set `CPA_TEST_DISTRIBUTION` to its extracted directory. The CLI and composition tests use Unix executable fixtures. The latter sends T3’s Claude generation requests to a local endpoint, checks a cited summary, and forces HTTP 503 to check that no second account is used. All checks use synthetic data and local catalogs. They do not prove a live proxy accepts a model, identify a subscription charge or verify external account quotas.
