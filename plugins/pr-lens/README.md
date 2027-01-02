# PR Lens

PR Lens is a trusted web and Electron review layout. It uses the existing **Pull requests** page and the live Code tab. The host knows only the `pull-request.code-view` contribution and its [public types](../pr-review-plugin-api/index.d.ts).

## Install on a stock host

PR Lens draws in the browser. Its server part only has a model write maps, and calls none until you choose one. You can install it on a self-hosted server or desktop without rebuilding T3. Provider plugins are unaffected.

On the machine that runs T3, run the PR Lens commands from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). To install your own build, follow the [build steps](../../README.md#build).

`add` installs or updates PR Lens by plugin ID and keeps any other installed feature, such as a paired thread-context release. Running it again updates PR Lens and re-enables it if it was disabled. `t3 plugins feature install` would replace the entire feature selection instead.

Leave `T3CODE_FEATURE_PLUGINS` unset. Restart the server and reload the browser, or fully quit and reopen the desktop app.

To turn off only PR Lens, run `t3 plugins feature disable community/pr-lens`. Without an ID, `disable` turns off every feature. `t3 plugins feature rollback` restores the entire previous feature selection. Restart after each change.

## Review a change

Open **Pull requests**, filter by **Project**, choose a PR and open **Code → Review layout → PR Lens**. **Default** in the layout menu restores the stock view.

PR Lens opens on **Overview**. At the top is a map of the change in PR Lens's own picture language, drawn for every pull request, whether or not it carries a graph: a lane per step, a card per changed file marked new, changed or removed, and an arrow from the file that adds a name to a file that uses it. **Start the tour** flies to one step at a time and says what it does in a line. Select a card to open its file in the list below.

Under the map, Overview lists the changed files as numbered steps, in the order the code depends on itself, so the first step is what the later ones build on. Tests sit under the file they exercise. Docs and settings come last.

- Each file says which names it adds and which names from other changed files it uses. Select a name to follow it: the list narrows to the files that mention it and shows the lines.
- A file that repeats another, such as the same change in two apps, is shown once with a count of the lines that match and differ.
- A step in which no test changed says so.
- Select a file for its largest block of added lines. **Open diff** goes to the host's review controls, and **Back to map** returns to PR Lens.

The overview needs no index and no linked thread. It reads the loaded changed files through the existing forge read, up to 80 of them, and fills in names and order as they arrive. Before that, and for any file it cannot read, it groups by folder and pairs tests by file name. It reads names from declarations in TypeScript, JavaScript, Python, Go, Rust, Swift, Kotlin, Java and C#. It follows imports between changed files in TypeScript, JavaScript and Python. A name is only credited to a file when its declaration is on an added line.

That map is generated from the changed files alone, so its cards are files and its captions are counted, not written. A pull request that carries `.github/pr-lens.graph.json` still shows its authored diagrams and walkthrough under **Narrative**.

### A written map

PR Lens can have a model write the map instead. Its cards are then the things a person would name when explaining the change, such as an API method, a screen or a table. Its arrows say what passes between them, and its tour says what each step means for behaviour. The map drawn from the files is shown until the written one arrives, and whenever none can be written.

Two settings turn it on, both on the machine that runs T3:

1. **Settings → Plugins → PR Lens → Written map**: choose the model, for each project. T3 lists the models it offers that project.
2. **Settings → Plugins → PR Lens → Model use → Background model calls**: let PR Lens call a model, up to a daily number of calls. **Plugin model use** on the Plugins page lists the same switch, and can pause every plugin at once.

A map takes one call, or two when the first answer is refused or too slow. PR Lens gives a call five minutes, and a whole map usually takes one or two. A model that needs longer is asked once more, for a shorter map. The map drawn from the files stays on the screen meanwhile, and a reader who leaves and comes back finds the written one without another call. The model gets the changed files, what each adds and uses, the lines the change added and the pull request's title and description, as far as 32,768 characters hold: every file is named, and a large change has its added lines cut, settings and lockfiles first. It gets no tools, no thread history and no access to the checkout.

PR Lens checks the answer before it shows it. A map is refused when it is not a PR Lens document, cites a file the change does not touch, has a card that cites no file, or cites fewer than half of the changed code files. Files that an accepted map does not cite are listed under it.

A written map is kept with the project for that head of the pull request, so it is written once and then shown in every thread of the project and on every device connected to that T3. **Try again** writes a new one. T3 runs a model only in a task of a thread, so a map can be written only for a pull request that is linked to a thread. A stored map is shown either way.

**Explore** asks the code index about one file or symbol: its symbols, what depends on it and what it depends on. **Callers and dependencies** on an overview file opens it there.

The index describes the project's checkout or the linked thread's checkout, which may differ from the PR. A linked thread can also supply the compatible TraceDecay `code-query` read through the scoped feature runtime. Without an index, changed files, diff navigation and **Narrative** still work. Source previews use the existing forge read for loaded changed files up to 1 MiB. Indexed line jumps require verified matching bytes.

**Narrative** reads a loaded changed `.github/pr-lens.graph.json` or a local GraphDoc from **Graph options → Open graph**. The [example](examples/review.graph.json) illustrates the format. A graph for another PR is rejected. Unverified revisions keep file navigation and omit line numbers.
