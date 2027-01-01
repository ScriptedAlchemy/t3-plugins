# Cua Driver for T3 Code

This server companion lets an agent observe a selected Mac window and click a control in it. It drives the window with [Cua Driver](https://github.com/trycua/cua/tree/main/libs/cua-driver), which it installs and runs itself. Enable it only on the Mac where T3 runs the agent. The companion exposes app names, window titles and screenshots to the agent. Use an account where the agent may see that information.

## What it installs

Enabling the plugin installs Cua Driver [0.91.1](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.91.1) as `/Applications/CuaDriver.app`, the location the driver supports. The plugin downloads the release archive from GitHub, checks it against the SHA-256 its publisher lists, and installs it only when macOS confirms the app is signed by Cua AI, Inc. (team `YCK386LBJ7`) as `com.trycua.driver`. An app at that path with another signature is left alone and the companion reports it as unsupported. A newer driver you installed yourself is kept. The plugin turns the driver's telemetry off.

To keep T3 Code from downloading the driver, for example on a Mac where an administrator installs it, set `T3_CUA_DRIVER_INSTALL=off` in the environment of the T3 Code server.

The plugin starts its own driver daemon when T3 Code loads it and stops it when T3 Code exits. The daemon listens on `~/Library/Caches/cua-driver/t3-code.sock`, apart from any daemon you run yourself. A policy file limits it to the five tools the companion calls: listing apps and windows, reading a window, clicking, and reading permissions. If the daemon stops answering, the next read restarts it. A click is never sent twice.

Uninstalling the plugin leaves `CuaDriver.app` in place. Delete it from `/Applications` to remove it, and remove its entries under **Privacy & Security** if you want the grants gone too.

## macOS permissions

The driver needs **Accessibility** and **Screen & System Audio Recording** for `CuaDriver.app`. Only you can grant them. macOS lists the app after it first asks, so run this once on the Mac and follow its window:

```sh
/Applications/CuaDriver.app/Contents/MacOS/cua-driver permissions grant
```

If CuaDriver is missing from a list in **System Settings → Privacy & Security**, choose **+** and select `/Applications/CuaDriver.app`. Accept **Quit & Reopen** if macOS offers it, and allow direct screen capture when asked. The grants belong to the signed app, so updates keep them. The companion reads the grants and never requests or changes them.

## Install or update

On the Mac that runs T3, run the command from the [plugin list](https://scriptedalchemy.github.io/t3-plugins/). It covers Intel and Apple silicon. To install your own build, follow the [build steps](../../README.md#build).

Restart T3. Installing grants nothing. To update, run the newest command. Updates keep the user's access choice. To turn the companion off, run `t3 plugins feature disable t3/cua-driver` and restart. Disabling keeps the files, and a rollback restores the entire previous selection and may re-enable the companion. To delete the files and rule that out, choose **Uninstall** in **Settings → Plugins** or run `t3 plugins feature uninstall t3/cua-driver`. Disabling, uninstalling or rolling back to a selection without the companion removes saved access first, so reinstalling grants nothing. A command cannot reach a running server, which keeps its current access until you restart it. To stop access at once, use Settings. See [companion management](https://github.com/ScriptedAlchemy/t3code/blob/main/docs/operations/federated-provider-pilot.md) for the shared lifecycle.

## Turn on access

Your T3 Code connection needs **Change environment settings** (`settings:write`) to manage the companion and **Control native previews** (`native:input`) to enable or restore full access. Default sessions omit `native:input`. With `settings:write` alone you can restrict or revoke access. These connection permissions are separate from the execution Mac's privacy grants.

In **Settings → Plugins**, open this plugin and choose **Manage access** on the execution Mac's environment. One action grants full access, which lets agents list apps and windows, capture the selected window and click in it. It lasts for that Mac and OS user across threads, reconnects, restarts and updates, until the user changes it. The same dialog restricts access to observation, turns it off and lists the missing macOS grants. **Recheck** reads them again.

Turning access off or changing its level takes effect at once and acts as Stop. It ends every session and request, and no earlier frame can authorize input, even after access returns. Thread permission modes, host policy, linked-caller denial and macOS privacy settings still apply. A copied or migrated profile gets no access on another Mac.

## Use from a thread

Ask explicitly for a Mac app UI task in a full-access thread in default interaction mode. A client must support T3 MCP and image results. External clients and forwarded peer reads cannot drive the window.

1. Use `cua_apps` and pass the desired `appId` to `cua_windows`. Ask the user if the target is ambiguous.
2. Pass one returned `windowId` to `cua_observe`. The choice expires after a minute, on a new listing, or when the request ends. Use the returned `handle` to refresh.
3. Use `t3_feature_preview_click` with the handle's session ID and incarnation, the observation's media ID and integer window-local points. Divide image pixels by `geometry.pixelScale`. Each agent observation permits one attempt within ten seconds.
4. Pass the handle to `cua_stop` or use Stop in a connected preview client. Either action stops every window of this companion in the thread.

The floating player over the chat shows the selected window as the agent last saw it, and the pointer marks the requested click. Clicks go to the window in the background, without bringing the app forward or moving your mouse. Closing the player hides it. Use **Stop** to end access for this request.

A click succeeds when the driver confirms it, or when the window looks different within about a second of it. Otherwise the result says how far it got:

| Result | Meaning |
| --- | --- |
| `stale-observation` | The frame was already used for a click, or is older than ten seconds. Nothing was sent. Observe again. |
| `background-click-refused` | The driver could not click there without bringing the window forward. Nothing was sent. |
| `input-dispatched-unverified` | The click was sent and the window did not change. Observe before deciding. |
| `input-timeout`, `input-unconfirmed` | The click may have been sent. Observe, and never repeat it automatically. |
| `window-lost` | The window closed, was minimized, or the selection expired. List windows again. |
| `screen-locked`, `capture-failed` | The driver could not take the image. Unlock the Mac or try again. |
| `screen-recording-denied`, `accessibility-denied` | A macOS grant is missing. See [macOS permissions](#macos-permissions). |
| `driver-not-installed` | The driver is not installed and could not be downloaded. |
| `driver-incompatible` | Another app is at the driver's path, or the driver answered in a form this release does not know. |
| `driver-unavailable` | The daemon did not start or answer, after one restart. |

Stop cancels pending work and invalidates every outstanding choice and observation. Finishing a run also ends its session. To use Cua Driver again after Stop or a server restart, send a new request from web, desktop or mobile in this thread. You can send it while the agent is still working. The agent must select the window again and get a fresh observation. A restart notice, scheduled task or message from another agent cannot reopen access.

## Integration and verification

The plugin ID is `t3/cua-driver`. The server loads `./feature` from the verified Node inventory. The preview ID is `window`. T3 Code keeps the user's grant in the server state directory, bound to the environment, OS user and hardware UUID, and checks it at feature dispatch, session open and immediately before native capture or input. The release's `readiness` reports macOS grants without requesting them.

`pnpm test` covers the adapter against a substitute driver. On a Mac with the grants, also prove a packaged build by hand: observe a disposable window at 1× and 2×, click a control that visibly changes, confirm the change in a fresh image, then test Stop, restart and disable.
