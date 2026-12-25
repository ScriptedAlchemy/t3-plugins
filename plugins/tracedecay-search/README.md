# TraceDecay symbol search

**Find symbol** searches the Git checkout of the current thread in the web and desktop composer. The client sends only the search text. The server returns up to ten names, kinds and relative locations from a sample of files. An empty result can miss declarations outside that sample.

Before the first message, **Find symbol** uses the selected host's project code search if the host supports it and the connection has `filesystem:read`. A draft searches the project's current checkout, including when the first message will start on another branch or worktree. If the checkout is still being indexed, the dialog says so and shows the results once the index is ready, without another search.

The built-in search and code intelligence tools stay available.

## Set up the server

Use Node or the T3 Desktop backend, with Git installed. A single-executable Node build is not supported. The server needs a matching TraceDecay package for macOS on Apple silicon, Linux x64 with glibc, or Windows x64 with MSVC. Remote clients need no native files.

Keep the package outside the web root. Its directory must contain `federation-artifacts.json` and `plugin-artifacts/installed/`. Obtain the SHA-256 digest of `federation-artifacts.json` separately from a trusted build. Anyone who controls both the package and the digest can run code on the server.

The plugin selects one compatible Node-API variant. It verifies the inventory, worker script, compressed addon and expanded addon before launch. It stages `engine.mjs` and a read-only `engine.node` in a private directory. The package must include the expanded size and digest in the addon's `gzip` field.

## Install the feature

On the machine that runs T3, run the Find symbol commands from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). To save its native companion on a host with companion support, run

```sh
t3 plugins feature companion example/tracedecay-search /absolute/path/to/package --manifest-sha256 '<trusted SHA-256>'
```

T3 verifies the companion and keeps the approved copy across restarts. Leave `T3CODE_FEATURE_PLUGINS` unset.

Check `t3 plugins feature status` for a missing or damaged companion. Repeat the command above to repair or replace it. If search failed to start, choose **Try again** in **Settings → Plugins**. Restart after replacing a companion that is already running.

Disable or update search from the same source to keep its companion. Removing search, restoring it through rollback, or switching its source clears the saved approval. Run `t3 plugins feature forget-companion example/tracedecay-search` to clear it yourself.

On older hosts, or to override the saved companion for a launch, set both variables where the server starts. Setting only one makes search unavailable.

```sh
export T3_TRACEDECAY_PACKAGE_DIR=/absolute/path/to/package
export T3_TRACEDECAY_PACKAGE_SHA256='<trusted SHA-256>'
```

To turn off the feature, run `t3 plugins feature disable example/tracedecay-search`, restart the server and reload the client. See [install a paired release](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/operations/federated-provider-pilot.md#install-a-paired-release) for upgrades and rollback.

### Use the full TraceDecay release

A companion saved for search runs only Find symbol. To also get TraceDecay's panels and agent tools, run the following command with the same package, then restart the server.

```sh
t3 plugins feature enable /absolute/path/to/package --manifest-sha256 '<trusted SHA-256>'
```

The source can also be the package's HTTPS URL. Search then uses the enabled release's files, and T3 calls TraceDecay's services directly, so you don't need the standalone TraceDecay MCP server. The plugin list also offers the full release as **TraceDecay**. Find symbol cannot use `tracedecay-v42` from that list, because it accepts only releases with one project worker.

A saved companion takes priority over the enabled release. If you saved one with another digest, run `t3 plugins feature forget-companion example/tracedecay-search` to use the enabled release. Disabling `tracedecay/workspace` also stops search unless you saved a companion for it.

## Check the result

Open a saved thread with `orchestration:read` and `filesystem:read` in a Git project. Choose **Find symbol**, enter a declaration name and press Enter. Escape closes the dialog and cancels the search. The plugin runs one worker at a time. A concurrent search, an unsupported checkout or a failed integrity check makes search unavailable.

To test that state, set only one companion variable and restart the server. The server log includes the reason and the repair command if search fails to start.

If a search fails, check the server's debug log for `TraceDecay search unavailable`. The reason distinguishes a busy worker or staging failure from a child process exit, an invalid reply or a worker reporting that it could not answer. After staging, `elapsed` shows how long the search ran. A killed process alone does not prove a timeout. The log omits queries, paths and worker output.
