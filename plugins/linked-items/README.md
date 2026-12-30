# Linked items

Adds search, status filters, and sorting by title or repository to a thread's **Linked items** panel. Earlier versions of T3 Code had these controls built in.

Install **Linked items** from **Settings → Plugins**, restart the server and reload the browser or desktop app. Open **Linked items** in a thread with links. Search by title, repository, URL or number, such as `#12` or `PR 12`. The button beside the search box opens a menu that sets the order and hides pull requests by status.

Choose **Default** to use the panel's own **Sort** menu. The plugin leaves T3 Code's preference unchanged. If you haven't chosen an order in the plugin, it honors **Title** or **Repository** saved by earlier versions of T3 Code.

Each thread keeps its search, order and filters on this device, also after a restart. A thread where you haven't chosen an order uses the one you chose last. The plugin remembers the 200 threads you changed most recently.

A stack stays together in every order.

To unlink an issue, open it from the panel and use its linked threads menu. A pull request has **Unlink** in its row menu.

The controls appear only for threads on servers that run this plugin. The mobile apps don't show them. To remove them, turn the plugin off and restart the server.
