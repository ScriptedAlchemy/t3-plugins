# External history

Install **External history** in **Settings → Plugins** on the T3 Code server that holds the conversations. Restart the server and reload connected clients. Return to **Settings → Plugins** and select the environment name beside **External history** in the LCM section. On mobile, select the environment under **LCM: external history**. Turn on **Allow external history search**.

Search Claude Code, Pi, OpenCode and Codex conversations by literal text. Open a result to verify its original evidence. Connected agents use `t3_external_history`. Delegated agents cannot use the tool.

Codex cannot return the messages of conversations it saved in its older format, so a search skips them. If a Codex source has no other conversations, the search says that it cannot read the source.

The host chooses the provider home, excludes managed sessions and verifies reads. The search hook receives only the selected source for one request. Like other Node plugins, this code runs with the server's privileges. Install only trusted builds.

To search from the plugin's own page on any client, open **External history** in **Settings → Plugins** and choose **Search external history**. While it scans past conversations without a match, **Stop** ends the search and keeps the count, and **Resume** goes on from there. After a match, **Continue search** opens the next page, and Back returns to the one before. A message shows its thread and item IDs.

**Stop** and **Resume** need a T3 Code version that supports them, on the server and the client. With an older one, a search scans for up to 12 seconds and then offers **Continue search**.

The search page uses the language T3 Code is set to on that client, in the languages T3 Code supports. A T3 Code version that does not send its language gets English. Conversation text is never translated.

If you used this search before it became a plugin, your permission is still saved. Install the plugin and restart to continue.

Turning search off stops subsequent requests. Disabling the plugin and restarting also removes the tool and settings entry. Neither action deletes provider history.
