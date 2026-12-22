# PR Lens

PR Lens is a trusted web and Electron review layout. It uses the existing **Pull requests** page and the live Code tab. The host knows only the `pull-request.code-view` contribution and its [public types](../pr-review-plugin-api/index.d.ts).

## Install on a stock host

PR Lens runs in the browser. You can install it on a self-hosted server or desktop without rebuilding T3. Provider plugins are unaffected.

On the machine that runs T3, run the PR Lens commands from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). To install your own build, follow the [build steps](../../README.md#build).

`add` installs or updates PR Lens by plugin ID and keeps any other installed feature, such as a paired thread-context release. Running it again updates PR Lens and re-enables it if it was disabled. `t3 plugins feature install` would replace the entire feature selection instead.

Leave `T3CODE_FEATURE_PLUGINS` unset. Restart the server and reload the browser, or fully quit and reopen the desktop app.

To turn off only PR Lens, run `t3 plugins feature disable community/pr-lens`. Without an ID, `disable` turns off every feature. `t3 plugins feature rollback` restores the entire previous feature selection. Restart after each change.

## Review a change

Open **Pull requests**, filter by **Project**, choose a PR and open **Code → Review layout → PR Lens**. Select a file or search for a symbol in **Explore**. **Open diff** goes to the host's review controls. **Back to map** returns to the explorer. **Default** in the layout menu restores the stock view.

The index describes the project's checkout or the linked thread's checkout, which may differ from the PR. A linked thread can also supply the compatible TraceDecay `code-query` read through the scoped feature runtime. Without an index, changed files, diff navigation and **Narrative** still work. Source previews use the existing forge read for loaded changed files up to 1 MiB. Indexed line jumps require verified matching bytes.

**Narrative** reads a loaded changed `.github/pr-lens.graph.json` or a local GraphDoc from **Graph options → Open graph**. The [example](examples/review.graph.json) illustrates the format. A graph for another PR is rejected. Unverified revisions keep file navigation and omit line numbers.
