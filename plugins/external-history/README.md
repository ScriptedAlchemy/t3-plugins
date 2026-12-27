# External history

Install **External history** in **Settings → Plugins** on the T3 Code server that holds the conversations. Restart the server and reload connected clients. Return to **Settings → Plugins** and select the environment name beside **External history** in the LCM section. On mobile, select the environment under **LCM: external history**. Turn on **Allow external history search**.

Search Claude Code, Pi, OpenCode and Codex conversations by literal text. Open a result to verify its original evidence. Connected agents use `t3_external_history`. Delegated agents cannot use the tool.

The host chooses the provider home, excludes managed sessions and verifies reads. The search hook receives only the selected source for one request. Like other Node plugins, this code runs with the server's privileges. Install only trusted builds.

To search from the plugin's own page on any client, open **External history** in **Settings → Plugins** and choose **Search external history**. **Continue search** opens the next page, and Back returns to the one before.

If you used this search before it became a plugin, your permission is still saved. Install the plugin and restart to continue.

Turning search off stops subsequent requests. Disabling the plugin and restarting also removes the tool and settings entry. Neither action deletes provider history.
