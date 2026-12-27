# TraceDecay symbol search

Install **TraceDecay** and **Find symbol** from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/) on the T3 server. In **Settings → Plugins → TraceDecay**, enable **Code search in drafts and threads** and restart the server. Older hosts may only offer search in drafts.

Open **Find symbol** in the composer, enter a declaration name and press Enter. The dialog shows up to ten matches with relative paths and line numbers. Escape cancels the request.

Drafts search the project's current checkout, even when the first message will create a new worktree. Saved threads search their own checkout. Both use the server's project index and require filesystem read access. If the index is unavailable, check TraceDecay in **Settings → Plugins** on the selected server.

Version 6 no longer launches a second worker. If you saved a separate companion for Find symbol, you can remove that approval with `t3 plugins feature forget-companion example/tracedecay-search` after verifying search with the full TraceDecay plugin.
