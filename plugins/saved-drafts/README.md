# Saved drafts

Requires a T3 Code build with the `composer.drafts` contribution from [t3code#734](https://github.com/ScriptedAlchemy/t3code/pull/734). Install Saved drafts from Settings → Plugins, restart the server and reload each client. Type in the same thread in two tabs before either saves. If the edits diverge, use **Another version of this draft** to switch between them.

Disable Saved drafts in Settings → Plugins and restart and reload to stop using the remote. During the first rollout the host retains its previous draft implementation for startup, unavailable and disabled states. Both use the same immutable version keys, per-tab selection and IndexedDB rewind store. Disabling the plugin leaves existing drafts and rewind files in place.

## Ubuntu integration test

Use Node 26 and pnpm 12.31.0 in a fresh checkout of this branch with no `out` directory. The commands below use the latest nightly and download the matching Linux T3 Code executable. Run them once that nightly includes the host hooks. To use a locally built T3 Code instead, set `T3_BIN` to its absolute executable path and `T3_API_URL` to the matching API base in place of the nightly URL. The executable must include the web client.

```sh
export T3_API_URL=https://scriptedalchemy.github.io/t3code/t3_api/nightly.json
pnpm install --frozen-lockfile --ignore-scripts
pnpm types
pnpm exec rstest run plugins/saved-drafts
pnpm run build out saved-drafts
pnpm exec playwright install --with-deps chromium --only-shell
pnpm exec rstest run --config rstest.app.config.ts test/app/plugins.test.ts -t 'Saved drafts'
```

The app test serves the generated registry, installs the package in a temporary home and starts a fixture thread. It blocks the remote manifest for one reload, writes a draft, restores the remote, checks that the installed provider saves the edited draft, and reloads to verify the text.
