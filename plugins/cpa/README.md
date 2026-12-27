# CLIProxyAPI for T3 Code

This Module Federation remote prepares an existing Codex or Claude Code instance to use a CLIProxyAPI (CPA) server. The Node remote selects the endpoint and configures the driver. The web remote adds settings to the provider card. You can install it independently of TraceDecay.

The provider instance retains its identity in T3. Give a dedicated instance a recognizable name, such as **Office proxy**, so you can keep using a direct account in another instance. A proxy selection applies to the whole instance, including chat and provider-backed generation. Check the proxy operator's data handling and charges before sending prompts.

## Install

CPA 3.1 requires a T3 server with support for provider usage sources. Keep CPA 3.0 on servers that support profile settings only. To install or update an account that already uses CPA, register the versioned descriptor on the T3 server and restart the desktop app or server. Reload any web clients. Keep the existing server profiles and provider selections.

```sh
t3 plugins add <provider.json URL>
t3 plugins status
```

Copy the current URL from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). T3 loads the remote code from that location at startup. Use a trusted publisher and keep earlier versions available for rollback. Catalog labels require a T3 build with support for `catalog.displayNames`.

To build it from source, follow the [build steps](../../README.md#build).

Serve `provider.json`, `node/` and `web/` from the build together under a versioned URL. Serve JSON and JavaScript directly with their correct content types and allow cross-origin requests for the browser files. Keep private profiles outside this directory. T3 also accepts loopback HTTP for local tests.

## Read usage from a hub

T3 Code has no hub reader of its own, so hubs need CPA 3.1.3 or later. After an update by URL, allow CPA under **Settings → Plugins**, or its hubs stay held.

After restart, the Node remote reads configured CLIProxyAPI hubs. Use **Settings → Providers → Usage providers** to add a hub and its management key. The key belongs to the usage hub and is separate from an account's API key. Only install a build you trust to read that key and redeem reset credits.

Keep the plugin enabled to read existing hubs. If readings stop after an update, restore the previous compatible plugin release and restart T3. The hub settings stay in T3. Select Direct for affected accounts before removing CPA because removal also disables account preparation.

## Configure the server

1. Open **Settings → Plugins → CLIProxyAPI** on the environment that runs your accounts.
2. Add a server name, its URL and an API key or secret reference. Only add backup URLs you trust with the same key. Save and test the connection.
3. In **Settings → Providers**, choose that server under **Provider preparation** on an unmanaged Codex or Claude Code account. Enable the account and check its status before sending a request.

## Choose and recover a route

CPA tries the primary URL and up to three backups in order. A connection test checks the model catalog from the T3 server. It cannot verify billing or driver readiness. Saved edits take effect when the account has no active sessions. Renaming a server keeps existing account selections.

On upgrade, CPA imports a private `cpa/profiles.json` once, including a separate server for each alternate order. Keep Unix file permissions at 0600 for import. After import manage servers in Settings. Changes to the file are ignored, even after removing all servers. Keep a private backup if you plan to roll back.

- If a catalog is temporarily unavailable, disable and re-enable the instance to probe again.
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

`pnpm test cpa` in the repository root checks routing. The other tests call T3 server code, so they need a T3 checkout with its dependencies installed. Build CPA first, then run them here:

```sh
T3_ROOT="$T3_ROOT" node --import ./test/checkout.mjs --test test/*.test.mjs
T3_ROOT="$T3_ROOT" TRACEDECAY_ROOT="$TD_ROOT" node --import ./test/checkout.mjs --test test/*.test.mjs
```

The second uses a compatible TraceDecay checkout with its T3 plugin built. Without that checkout the composition test skips. The CLI and composition tests use Unix executable fixtures. The latter sends T3’s Claude generation requests to a local endpoint, checks a cited summary, and forces HTTP 503 to check that no second account is used. All checks use synthetic data and local catalogs. They do not prove a live proxy accepts a model, identify a subscription charge or verify external account quotas.
