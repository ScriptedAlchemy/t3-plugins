# Approve each secret use

T3 Code keeps an answered secret for up to 24 hours, until an agent uses it once. With this plugin, a secret you pick from a vault such as 1Password works differently:

- Your approval lasts two minutes and covers one use by the agent run that asked.
- T3 Code reads the vault when the agent uses the secret, not when you answer.
- **Stop**, archiving the thread, signing out or changing the vault's settings ends the approval. So does a restart.

It also lets an agent ask to fill one field in the browser that T3 Code runs on the server. The card shows the website and the field, and the value is filled once without submitting the form.

Values you type for other cards are still kept for up to 24 hours, for one use.

## Install

Install **Approve each secret use** in **Settings → Plugins** on the T3 Code server that runs your agents, then restart it. There are no options.

If you used T3 Code before this became a plugin, approvals stay on after the update. They stay on until this plugin has run once, so install it whenever it suits you.

## Turn it off

Disable the plugin and restart. New requests then keep the secret for up to 24 hours again. The same happens if the plugin cannot start, for example after an update to a T3 Code version it was not built for. Each new card and **Settings → Plugins** then say that approval is off. A card that was already open keeps its approval.

The plugin can only make access stricter. T3 Code enforces the approval, and the plugin never sees a secret.
