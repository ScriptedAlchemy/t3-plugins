import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { modelRoles } from "../../plugins/pstack/src/roles.ts";
import type { CDPSession, Locator, Page } from "playwright";
import { start, type Layout, type Thread } from "./host.ts";
import { review } from "./review.ts";
import { rpc } from "./rpc.ts";

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  app = await start();
});
afterAll(async () => {
  await app?.close();
});

async function withT3(
  title: string,
  run: (thread: Thread) => Promise<void>,
  files?: Record<string, string>,
  layout?: Layout,
) {
  const thread = await app.open(layout ? `${title}-${layout}` : title, files, layout);
  try {
    await run(thread);
  } catch (error) {
    // The page as an assistive tool reads it, to see what a layout offered instead.
    console.log(`${title} (${thread.layout})\n${await thread.page.locator("body").ariaSnapshot().catch(() => "")}`);
    throw error;
  } finally {
    await thread.page.close();
  }
}

/** Every plugin surface works on desktop, on a folded phone and on an unfolded one. */
const surfaceLayouts = ["desktop", "compact", "expanded"] as const satisfies Layout[];

/** A tap with touch, a click otherwise. */
const press = (layout: Layout, target: Locator) =>
  layout === "desktop" ? target.click() : target.tap();

/** With touch, a plugin's own controls are at least 44 px, and its surface fits its host box. */
async function expectTouchReady(layout: Layout, surface: Locator, controls: Locator[]) {
  if (layout === "desktop") return;
  for (const control of controls) {
    await control.waitFor();
    // What a finger can hit: the control, or the larger box an absolutely placed ::before or
    // ::after lays over it, as T3 Code's own buttons do for touch.
    const hit = await control.evaluate((element) => {
      // A label around the control takes the same tap.
      const { width, height } = (element.closest("label") ?? element).getBoundingClientRect();
      let w = width;
      let h = height;
      for (const pseudo of ["::before", "::after"]) {
        const style = getComputedStyle(element, pseudo);
        if (style.content === "none" || style.position !== "absolute" || style.pointerEvents === "none")
          continue;
        w = Math.max(w, parseFloat(style.width) || 0, parseFloat(style.minWidth) || 0);
        h = Math.max(h, parseFloat(style.height) || 0, parseFloat(style.minHeight) || 0);
      }
      return { width: w, height: h };
    });
    expect(Math.round(hit.height), String(control)).toBeGreaterThanOrEqual(44);
    expect(Math.round(hit.width), String(control)).toBeGreaterThanOrEqual(44);
  }
  // The surface fits the box the host gives it, without scrolling sideways. Where that box sits is
  // the host's layout.
  const fit = await surface.evaluate((node) => ({
    width: node.getBoundingClientRect().width,
    // A modal dialog sits in the top layer, over the whole window.
    host: node.matches(":modal") ? window.innerWidth : node.parentElement!.getBoundingClientRect().width,
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
  }));
  expect(Math.round(fit.width), JSON.stringify(fit)).toBeLessThanOrEqual(Math.round(fit.host));
  expect(fit.scrollWidth, JSON.stringify(fit)).toBeLessThanOrEqual(fit.clientWidth + 1);
  // And the screen shows all of it: a host box wider than the screen hides the plugin as surely.
  const box = (await surface.boundingBox())!;
  const viewport = surface.page().viewportSize()!.width;
  const bounds = JSON.stringify({ x: box.x, width: box.width, viewport });
  expect(Math.round(box.x), bounds).toBeGreaterThanOrEqual(0);
  expect(Math.round(box.x + box.width), bounds).toBeLessThanOrEqual(viewport);
}

test("every installed browser surface is listed where the mobile apps look for it", () =>
  withT3("browser-catalog", async ({ page }) => {
    // The phone apps load plugin pages from this list, as the browser does.
    const response = await page.request.get("/federation/feature-plugins.json");
    expect(response.status()).toBe(200);
    const { plugins }: { plugins: { enabled: boolean; release: { pluginId: string; format: number; artifacts: { web?: { entry: string } } } }[] } =
      await response.json();
    const listed = new Map(plugins.map(({ enabled, release }) => [release.pluginId, { enabled, release }]));
    for (const pluginId of ["community/pr-lens", "t3/follow", "t3/linked-items"]) {
      const entry = listed.get(pluginId);
      expect(entry, `${pluginId} in ${[...listed.keys()].join(", ")}`).toBeDefined();
      expect(entry!.enabled).toBe(true);
      expect((await page.request.get(entry!.release.artifacts.web!.entry)).status(), pluginId).toBe(200);
    }
  }));

test.each(surfaceLayouts)("Follow pauses on the agent's work, attaches it and opens the file it changed (%s)", (layout) =>
  withT3(
    "follow",
    async ({ page }) => {
      await press(layout, page.getByRole("button", { name: "Toggle right panel" }));
      await press(layout, page.getByRole("button", { name: "Follow", exact: true }));
      const panel = page.getByTestId("federated-follow-panel");
      const attach = panel.getByTestId("follow-attach");
      const open = panel.getByTestId("follow-open");

      // Pause on the agent's read, then follow again.
      const read = panel.getByRole("button", { name: /Read .*notes\.ts/ });
      await expectTouchReady(layout, panel, [read]);
      await press(layout, read);
      await panel.getByTestId("follow-status").filter({ hasText: "Paused" }).waitFor();
      await press(layout, panel.getByRole("button", { name: "Resume" }));
      await panel.getByTestId("follow-status").filter({ hasText: "Following" }).waitFor();

      // A tool call that touched no file has nothing to open.
      await press(layout, panel.getByRole("button", { name: "Plan the note" }));
      await panel.getByRole("region", { name: "Plan the note" }).waitFor();
      expect(await open.isDisabled()).toBe(true);

      // A file change: its file attaches to the draft once, then opens in a viewer outside Follow.
      // Only the file on disk has this line, not the change the conversation shows.
      const marker = "export const marker = 'opened';";
      // Neither inside Follow nor a container around it: Follow may show the same file inline.
      const viewer = page
        .locator(
          ":is([role=region], [role=dialog], [role=tabpanel], pre, code):not([data-testid='federated-follow-panel'] *)",
        )
        .filter({ hasText: marker })
        .filter({ hasNot: page.getByTestId("federated-follow-panel") });
      // Choosing the change alone must select its file: Follow picks the target the host can open.
      await press(layout, panel.getByRole("button", { name: "Changed files" }));
      // The composer shows each attached file as a chip in the message box. On a phone the panel
      // covers the composer, which then sits behind it, so hidden chips count too.
      const attachments = page
        .getByRole("textbox", { name: /^Message /, includeHidden: true })
        .getByRole("button", { name: /^File attachment, /, includeHidden: true });
      const before = await attachments.count();
      await expect.poll(() => attach.isEnabled(), { timeout: 15_000 }).toBe(true);
      await expect.poll(() => open.isEnabled(), { timeout: 15_000 }).toBe(true);
      await expectTouchReady(layout, panel, [attach, open]);
      await press(layout, attach);
      await expect.poll(async () => (await panel.getByTestId("follow-attachment-status").textContent()) ?? "").toMatch(/attached/i);
      await expect.poll(() => attachments.count()).toBe(before + 1);
      // Neither choosing the change nor attaching it opened the file; only Open may.
      expect(await viewer.count()).toBe(0);
      await press(layout, open);
      await expect.poll(() => viewer.first().isVisible(), { timeout: 15_000 }).toBe(true);
      // Opening adds nothing to the draft.
      expect(await attachments.count()).toBe(before + 1);
    },
    { "notes.ts": "export const note = 22;\nexport const marker = 'opened';\n" },
    layout,
  ));

test.each(surfaceLayouts)("TraceDecay Agents opens as a workspace panel with touch-sized controls (%s)", (layout) =>
  withT3(
    "tracedecay-agents",
    async ({ page }) => {
      await press(layout, page.getByRole("button", { name: "Toggle right panel" }));
      await press(layout, page.getByRole("button", { name: "TraceDecay Agents", exact: true }));
      const panel = page.getByRole("region", { name: "Workspace panel: TraceDecay Agents" });
      await panel.waitFor();
      // A placeholder, a refusal or an error where web works is a failure, not an empty panel.
      await expect
        .poll(async () => (await panel.innerText()).trim().length, { timeout: 30_000 })
        .toBeGreaterThan(0);
      const text = await panel.innerText();
      console.log(`TraceDecay Agents (${layout})\n${await panel.ariaSnapshot()}`);
      expect(text).not.toMatch(/unavailable|refused|not supported|open (it )?on (the )?desktop|something went wrong/i);
      // A disabled control takes no tap, so only the ones a finger can use are measured.
      const controls = [];
      for (const control of await panel.getByRole("button").filter({ visible: true }).all())
        if (await control.isEnabled()) controls.push(control);
      expect(controls.length).toBeGreaterThan(0);
      await expectTouchReady(layout, panel, controls.slice(0, 12));
    },
    undefined,
    layout,
  ));

test("Managed GitHub CLI answers an agent's gh reads and refuses to poll", () =>
  withT3("managed-gh", async ({ page }) => {
    await page.getByText('Call pull_request_read with {"number":12,"include":["checks"]}').first().waitFor();
    await page.getByText("Do not poll GitHub from a shell.").first().waitFor();
  }));

test.each(surfaceLayouts)("Linked items searches, filters and keeps a saved order (%s)", (layout) =>
  withT3("linked-items", async (thread) => {
    const { page, scope } = thread;
    for (const [repository, number] of [["demo/app", 12], ["demo/zebra", 2], ["demo/lib", 14]] as const)
      await rpc(thread, "orchestration.dispatchCommand", {
        type: "thread.pull-request.link",
        commandId: randomUUID(),
        threadId: scope.threadId,
        host: "github.com",
        repository,
        number,
        url: `https://github.com/${repository}/pull/${number}`,
        source: "manual",
      });
    await page.evaluate(() => localStorage.setItem("t3code.linkedPullRequestsSort", '"repository"'));
    await page.reload();
    await press(layout, page.getByRole("button", { name: "Toggle right panel" }));
    await press(layout, page.getByRole("button", { name: /^Linked items/ }));
    const panel = page.getByTestId("linked-items-plugin");
    const options = panel.getByRole("button", { name: "Sort and filter linked items" });
    // Touch has no Escape key: the button that opened the options closes them.
    const closeOptions = () =>
      layout === "desktop" ? page.keyboard.press("Escape") : press(layout, options);
    await expectTouchReady(layout, panel, [options, panel.getByRole("searchbox")]);
    await press(layout, options);
    await expectTouchReady(layout, panel, [panel.getByText("Repository", { exact: true })]);
    expect(await panel.getByRole("radio", { name: "Repository" }).isChecked()).toBe(true);
    await closeOptions();
    await panel.getByRole("radio", { name: "Repository" }).waitFor({ state: "hidden" });
    const numbers = () =>
      panel.locator('a[href*="/pull/"]:visible').evaluateAll((rows) =>
        rows
          .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map((row) => /#(\d+)/.exec(row.textContent)?.[1]),
      );
    await expect.poll(numbers).toEqual(["12", "14", "2"]);
    await panel.getByRole("searchbox").fill("pr 1");
    await expect.poll(numbers).toEqual(["12", "14"]);
    await panel.getByText("2 of 3 linked").waitFor();
    await press(layout, options);
    await panel.getByRole("radio", { name: "Default" }).check();
    await panel.getByRole("checkbox", { name: "Merged" }).check();
    await page.reload();
    // A phone's panel is a sheet. Open it again if the reload closed it.
    const toggle = page.getByRole("button", { name: "Toggle right panel" });
    if (!(await panel.waitFor({ timeout: 5000 }).then(() => true, () => false))) {
      await press(layout, toggle);
      await press(layout, page.getByRole("button", { name: /^Linked items/ }));
    }
    await panel.getByText("2 of 3 linked").waitFor();
    expect(await panel.getByRole("searchbox").inputValue()).toBe("pr 1");
    await press(layout, options);
    expect(await panel.getByRole("radio", { name: "Default" }).isChecked()).toBe(true);
    expect(await panel.getByRole("checkbox", { name: "Merged" }).isChecked()).toBe(true);
    await panel.getByRole("radio", { name: "Repository" }).check();
    await closeOptions();
    await panel.getByRole("searchbox").fill("nothing");
    await panel.getByText("No matching linked items").waitFor();
    await expect.poll(numbers).toEqual([]);
    const clear = panel.getByRole("button", { name: "Clear filters" });
    await expectTouchReady(layout, panel, [clear]);
    await press(layout, clear);
    await expect.poll(numbers).toEqual(["12", "14", "2"]);
  }, undefined, layout));

test.each(surfaceLayouts)(
  "Linked items keeps its saved filters when the list empties and refills (%s)",
  (layout) =>
    withT3(
      "linked-refill",
      async (thread) => {
        const { page, scope } = thread;
        const link = (repository: string, number: number) =>
          rpc(thread, "orchestration.dispatchCommand", {
            type: "thread.pull-request.link",
            commandId: randomUUID(),
            threadId: scope.threadId,
            host: "github.com",
            repository,
            number,
            url: `https://github.com/${repository}/pull/${number}`,
            source: "manual",
          });
        const unlink = (repository: string, number: number) =>
          rpc(thread, "orchestration.dispatchCommand", {
            type: "thread.pull-request.unlink",
            commandId: randomUUID(),
            threadId: scope.threadId,
            host: "github.com",
            repository,
            number,
          });
        await link("demo/app", 12);
        await link("demo/lib", 14);
        await press(layout, page.getByRole("button", { name: "Toggle right panel" }));
        await press(layout, page.getByRole("button", { name: /^Linked items/ }));
        const panel = page.getByTestId("linked-items-plugin");
        const rows = panel.locator('a[href*="/pull/"]:visible');
        const numbers = () =>
          rows.evaluateAll((found) => found.map((row) => /#(\d+)/.exec(row.textContent)?.[1]));
        await press(layout, panel.getByRole("searchbox"));
        await panel.getByRole("searchbox").fill("app");
        await expect.poll(numbers).toEqual(["12"]);
        await panel.getByText("1 of 2 linked").waitFor();

        await unlink("demo/app", 12);
        await unlink("demo/lib", 14);
        await panel.waitFor({ state: "detached" });

        // New links arrive while the list was empty. The saved search still applies to them.
        await link("demo/zebra", 2);
        await link("demo/app", 30);
        await panel.getByText("1 of 2 linked").waitFor();
        expect(await panel.getByRole("searchbox").inputValue()).toBe("app");
        await expect.poll(numbers).toEqual(["30"]);

        // The filtered row opens its own pull request.
        await expectTouchReady(layout, panel, [rows.first()]);
        await press(layout, rows.first());
        await page.getByRole("region", { name: /#30/ }).waitFor();
      },
      undefined,
      layout,
    ),
);

test.each(surfaceLayouts)("Linked items unlinks a filtered row from its Actions menu (%s)", (layout) =>
  withT3(
    "linked-unlink",
    async (thread) => {
      const { page, scope } = thread;
      for (const [repository, number] of [["demo/app", 12], ["demo/lib", 14]] as const)
        await rpc(thread, "orchestration.dispatchCommand", {
          type: "thread.pull-request.link",
          commandId: randomUUID(),
          threadId: scope.threadId,
          host: "github.com",
          repository,
          number,
          url: `https://github.com/${repository}/pull/${number}`,
          source: "manual",
        });
      await press(layout, page.getByRole("button", { name: "Toggle right panel" }));
      await press(layout, page.getByRole("button", { name: /^Linked items/ }));
      const panel = page.getByTestId("linked-items-plugin");
      await panel.getByRole("searchbox").fill("app");
      await panel.getByText("1 of 2 linked").waitFor();
      const row = panel.locator('a[href*="/pull/12"]');
      // A mouse finds the row's actions by pointing at it. Touch has nothing to point with.
      if (layout === "desktop") await row.hover();
      const actions = panel.getByRole("button", { name: "Actions for #12" });
      await expectTouchReady(layout, panel, [actions]);
      await press(layout, actions);
      await press(layout, page.getByRole("menuitem", { name: "Unlink from thread" }));
      await panel.getByText("No matching linked items").waitFor();
      expect(await panel.getByRole("searchbox").inputValue()).toBe("app");
    },
    undefined,
    layout,
  ));

test.each(surfaceLayouts)("PR Lens opens the selected file's diff from its map (%s)", (layout) =>
  withT3("pr-lens", async ({ page, scope, workspaceRoot }) => {
    await review(page, scope.projectId, workspaceRoot);
    await press(layout, page.getByRole("button", { name: "Code", exact: true }));
    await press(layout, page.getByRole("button", { name: "Review layout" }));
    await press(layout, page.getByText("PR Lens", { exact: true }));
    const lens = page.getByRole("dialog", { name: "PR Lens workspace" });
    const file = lens.getByRole("button", { name: /hello\.ts/ });
    await expectTouchReady(layout, lens, [
      lens.getByRole("tab", { name: "Overview" }),
      lens.getByRole("tab", { name: "Explore" }),
      lens.getByRole("tab", { name: "Narrative" }),
      lens.getByRole("button", { name: "Expand canvas" }),
      file,
    ]);
    // The expanded canvas fills the screen, down to a folded phone's 320 px.
    await press(layout, lens.getByRole("button", { name: "Expand canvas" }));
    const canvas = await lens.evaluate((node) => ({
      x: node.getBoundingClientRect().x,
      width: node.getBoundingClientRect().width,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      viewport: window.innerWidth,
    }));
    expect(canvas.x, JSON.stringify(canvas)).toBe(0);
    expect(Math.round(canvas.width), JSON.stringify(canvas)).toBe(canvas.viewport);
    expect(canvas.scrollWidth, JSON.stringify(canvas)).toBeLessThanOrEqual(canvas.clientWidth + 1);
    await expectTouchReady(layout, lens, [file, lens.getByRole("button", { name: "Return to sidebar" })]);
    await press(layout, lens.getByRole("button", { name: "Return to sidebar" }));
    await press(layout, file);
    const open = lens.getByRole("button", { name: "Open diff" });
    await expectTouchReady(layout, lens, [open]);
    await press(layout, open);
    await page.getByText("export const greeting = 'hello';", { exact: false }).first().waitFor();
    const back = lens.getByRole("button", { name: "Back to map" });
    await expectTouchReady(layout, lens, [back]);
    await press(layout, back);
    // The review map and its diagrams, from the graph the pull request carries.
    await press(layout, lens.getByRole("tab", { name: "Narrative" }));
    await lens.getByRole("heading", { name: "Greeting flow" }).waitFor();
    const diagram = lens.getByRole("region", { name: "Architecture diagram" });
    await diagram.getByRole("img").waitFor();
    await expectTouchReady(layout, lens, [
      lens.getByRole("button", { name: "Fit to width" }),
      lens.getByRole("button", { name: "Actual size" }),
    ]);
    await press(layout, lens.getByText("Source locations"));
    await press(layout, lens.getByRole("button", { name: /hello\.ts/ }).last());
    await page.getByText("export const greeting = 'hello';", { exact: false }).first().waitFor();
  }, undefined, layout));

test.each(surfaceLayouts)("PR Lens Overview tours the change on its map (%s)", (layout) =>
  withT3("lens-tour", async ({ page, scope, workspaceRoot }) => {
    await review(page, scope.projectId, workspaceRoot);
    await press(layout, page.getByRole("button", { name: "Code", exact: true }));
    await press(layout, page.getByRole("button", { name: "Review layout" }));
    await press(layout, page.getByText("PR Lens", { exact: true }));
    const lens = page.getByRole("dialog", { name: "PR Lens workspace" });
    const map = lens.getByRole("region", { name: "Map of this change" });
    await map.getByRole("heading", { name: "The whole change" }).waitFor();
    await map.getByRole("img").waitFor();
    const start = map.getByRole("button", { name: "Start the tour" });
    await expectTouchReady(layout, lens, [start]);
    await press(layout, start);
    await map.getByRole("heading", { name: /^Stop 1 of 2:/ }).waitFor();
    const back = map.getByRole("button", { name: "Back" });
    const next = map.getByRole("button", { name: "Next" });
    await expectTouchReady(layout, lens, [back, next]);
    // The camera has framed the stop: the picture is larger than the stage, and the stage clips it.
    const stage = map.locator("#pr-lens-map");
    await expect
      .poll(() =>
        stage.evaluate((node) => {
          const picture = node.querySelector("img")!.getBoundingClientRect();
          const box = node.getBoundingClientRect();
          return picture.width > box.width && getComputedStyle(node).overflowX === "hidden";
        }),
      )
      .toBe(true);
    // A card leads to its file in the list under the map.
    const file = lens.getByRole("button", { name: /hello\.ts/ });
    expect(await file.getAttribute("aria-expanded")).toBe("false");
    await press(layout, map.getByRole("link", { name: /hello\.ts/ }));
    await expect.poll(() => file.getAttribute("aria-expanded")).toBe("true");
    // The buttons stay where they are from stop to stop, whatever the words under them do.
    // Measured from the top of the map in one reading, so the page scrolling to the file does not count.
    const place = () =>
      back.evaluate((node) =>
        Math.round(node.getBoundingClientRect().top - node.closest("section")!.getBoundingClientRect().top),
      );
    const held = await place();
    await press(layout, next);
    await map.getByRole("heading", { name: /^Stop 2 of 2:/ }).waitFor();
    expect(await place()).toBe(held);
    const whole = map.getByRole("button", { name: "Whole change" });
    await expectTouchReady(layout, lens, [whole]);
    await press(layout, whole);
    await map.getByRole("heading", { name: "The whole change" }).waitFor();
    expect(await place()).toBe(held);
    // Only the page scrolls: nothing in the Overview is wider than it.
    const overview = await lens
      .getByRole("region", { name: "Overview" })
      .evaluate((node) => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }));
    expect(overview.scrollWidth, JSON.stringify(overview)).toBeLessThanOrEqual(overview.clientWidth + 1);
  }, undefined, layout));

test("CPA supplies the authenticated loopback model catalog", () =>
  withT3("cpa", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    const proxy = config.providers.find((p: { instanceId: string }) => p.instanceId === "proxy");
    expect(app.requests).toContain("Bearer test-key");
    expect(proxy.preparationCatalog).toEqual({
      selection: "scriptedalchemy/cpa#office",
      endpoint: 1,
      modelCount: 1,
    });
    expect(proxy.models).toContainEqual(expect.objectContaining({ slug: "suite-model" }));
  }));

test("External history searches a configured home and verifies the original text after opt-in", () =>
  withT3("external-history", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.environment.capabilities.externalHistory).toBe(1);
    const query = (input: object) => rpc(thread, "externalHistory.query", input);
    const sources = { operation: "sources", catalogVersion: 2 };
    expect(await query(sources)).toMatchObject({ enabled: false, sources: [] });
    await rpc(thread, "server.updateSettings", {
      patch: { externalHistory: { enabled: true } },
    });
    const catalog = await query(sources);
    expect(catalog.enabled).toBe(true);
    const source = catalog.sources.find((entry: { provider: string }) => entry.provider === "claudeAgent");
    expect(source).toMatchObject({ status: "ready" });
    const page = await query({ operation: "search", sourceId: source.id, query: "HISTORY FIXTURE" });
    expect(page.matches).toMatchObject([{ excerpt: "History fixture 🐦" }]);
    const evidence = await query({ operation: "read", ref: page.matches[0].ref });
    expect(evidence.text).toEqual("History fixture 🐦");

    const { pluginId, generation, releaseId } = config.featurePlugins.find(
      (plugin: { pluginId: string }) => plugin.pluginId === "t3/external-history",
    );
    const { value } = await rpc(thread, "plugins.invoke", {
      pluginId, generation, releaseId,
      operationId: "read-history",
      operationVersion: "1",
      scope: { type: "environment", environmentId: thread.scope.environmentId },
      requestId: randomUUID(),
      input: { screenId: "search", parameters: { source: source.id, query: "history fixture" } },
    });
    expect(JSON.stringify(value)).toContain("History fixture 🐦");
  }));

test("Cua Driver reports what the Mac is missing", () =>
  withT3("cua-driver", async (thread) => {
    if (process.platform === "linux") {
      expect(app.cuaDriverError).toContain("No companion variant supports linux/");
      return;
    }
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.featurePlugins).toContainEqual(
      expect.objectContaining({ pluginId: "t3/cua-driver", available: true }),
    );
    await thread.page.goto("/settings/plugins/t3/cua-driver");
    await thread.page.getByRole("button", { name: "Manage access" }).click();
    // The states are: no driver, a driver without its macOS grants, and a driver that is ready.
    await thread.page
      .getByText(/helper app is not installed|allow Cua Driver under|has the macOS permissions it needs/)
      .waitFor();
  }));

test("installing blind model evaluations exposes the judge without opting in", () =>
  withT3("model-evaluations", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.environment.capabilities.modelEvaluations).toBe(true);
    const report = await rpc(thread, "modelEvaluations.list", { projectId: thread.scope.projectId });
    expect(report).toMatchObject({ enabled: false, records: [], guidance: [] });
    await thread.page.goto("/settings/plugins");
    const toggle = thread.page.getByRole("switch", { name: "Blind model evaluations" });
    await toggle.waitFor();
    expect(await toggle.isChecked()).toBe(false);
  }));

test("pstack offers its model roles and serves its skill pack for this project", () =>
  withT3("pstack", async (thread) => {
    const { featurePlugins } = await rpc(thread, "server.getConfig", {});
    const pstack = featurePlugins.find(
      (plugin: { pluginId: string }) => plugin.pluginId === "t3/pstack",
    );
    expect(pstack, JSON.stringify(pstack?.startup)).toMatchObject({
      available: true,
      generation: expect.stringMatching(/\S/),
    });
    const { pluginId, generation, releaseId } = pstack;
    const seats = [
      { kind: "model", selection: { instanceId: "codex", model: "openai/gpt-6", options: [{ id: "effort", value: "high" }] } },
      { kind: "inherit" },
    ];
    const role = pluginId + "/architect-runners";
    await rpc(thread, "server.updateSettings", {
      patch: {
        setPluginModelPreferences: { [pluginId]: "Prefer my saved route" },
        setPluginModelRoles: { [role]: seats },
      },
    });
    const settings = await rpc(thread, "server.getSettings", {});
    expect(settings.pluginModelPreferences[pluginId]).toBe("Prefer my saved route");
    expect(settings.pluginModelRoles[role]).toEqual(seats);
    expect(pstack.modelRoles).toEqual(modelRoles);
    expect(pstack.skillPack).toEqual({
      prefix: "pstack",
      operationId: "pstack-pack",
      replacesNative: ["codex", "claude"],
    });
    const { environmentId, projectId } = thread.scope;
    const read = async (offset: number | null) => {
      const result = await rpc(thread, "plugins.invoke", {
        pluginId, generation, releaseId,
        operationId: "pstack-pack",
        operationVersion: "1",
        scope: { type: "project", environmentId, projectId },
        requestId: randomUUID(),
        input: { offset },
      });
      return result.value;
    };
    const { files, hash } = await read(null);
    expect(hash).toMatch(/^[a-f0-9]{16}$/);
    expect(files).toContainEqual(expect.objectContaining({ path: "skills/architect/SKILL.md" }));
    expect(files.at(-1).path).toBe("pack.json");
    const offset = files.slice(0, -1).reduce((n: number, file: { size: number }) => n + file.size, 0);
    const manifest = JSON.parse(Buffer.from((await read(offset)).data, "base64").toString());
    expect(releaseId).toBe("pstack-" + manifest.version);
  }));

test("TLA-ts reports the failed invariant and both actions", () =>
  withT3(
    "tla-ts",
    async (thread) => {
      const { featurePlugins } = await rpc(thread, "server.getConfig", {});
      const { pluginId, generation, releaseId } = featurePlugins.find(
        (p: { pluginId: string }) => p.pluginId === "t3/tla-ts",
      );
      const readModels = async () => {
        const result = await rpc(thread, "plugins.invoke", {
          pluginId,
          generation,
          releaseId,
          operationId: "tla-results",
          operationVersion: "1",
          scope: thread.scope,
          requestId: randomUUID(),
          input: {},
        });
        return result.value.models;
      };
      // A check that is still running is reported as pending.
      await expect
        .poll(async () => (await readModels())[0]?.status, { timeout: 60_000 })
        .not.toBe("pending");
      expect(await readModels()).toEqual([
        expect.objectContaining({
          name: "count.tla.ts",
          status: "violation",
          property: "small",
          steps: ["inc", "inc"],
        }),
      ]);
    },
    {
      "tla/count.tla.ts": `let n = 0;
export function inc() { if (n < 2) n++; }
export function small() { return n < 2; }`,
    },
  ));

test("Tool output search finds a command's output that no message repeats", () =>
  withT3("tool-output-search", async (thread) => {
    const { page, scope } = thread;
    const { featurePlugins } = await rpc(thread, "server.getConfig", {});
    const { pluginId, generation, releaseId } = featurePlugins.find(
      (plugin: { pluginId: string }) => plugin.pluginId === "t3/tool-output-search",
    );
    const { environmentId, projectId, threadId } = scope;
    const search = async (query: string) => {
      const result = await rpc(thread, "plugins.invoke", {
        pluginId, generation, releaseId,
        operationId: "search-tool-output",
        operationVersion: "1",
        scope: { type: "project", environmentId, projectId },
        requestId: randomUUID(),
        input: { query },
      });
      return result.value;
    };
    // A match can appear before indexing finishes. Check both on the same response.
    await expect.poll(() => search("captured orders"), { timeout: 30_000 }).toMatchObject({
      complete: true,
      matches: [{ threadId, toolType: "command_execution", snippet: expect.stringContaining("FAIL settles") }],
    });
    // The agent's message is not tool output.
    expect((await search("fixture replied")).matches).toEqual([]);

    await page.goto("/settings/plugins/t3/tool-output-search");
    // The picker is a menu, or a searchable list once there are many projects.
    await page.getByLabel(/^Project scope/).click();
    const project = { name: "tool-output-search" };
    // A long list shows only its first projects until it is searched.
    const searchProjects = page.getByRole("combobox", { name: "Search projects" });
    await searchProjects.or(page.getByRole("menu")).first().waitFor();
    if (await searchProjects.isVisible()) await searchProjects.fill(project.name);
    await page.getByRole("menuitemradio", project).or(page.getByRole("option", project)).click();
    await page.getByRole("button", { name: "Open Search tool output" }).click();
    await page.getByRole("textbox", { name: "Text" }).fill("captured orders");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByText(/FAIL settles captured orders/).first().click();
    await page.getByText("expected 'pending' to be 'settled'", { exact: false }).waitFor();
  }));

/** A one-finger drag from raw touch events, which the compositor scrolls like a real finger. */
async function drag(cdp: CDPSession, x: number, y: number, dx: number) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + (dx * i) / 10, y }],
    });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Eight modules in a chain, every one anchored to the changed file, so Actual size is wider than a phone. */
const wideGraph = {
  schemaVersion: "0.3.1",
  kind: "graph",
  title: "Greeting flow",
  summary: "The module exports the greeting that the app shows.",
  lenses: ["architecture"],
  provenance: {
    repo: { owner: "test", name: "repo" },
    base: { sha: "1".repeat(40) },
    head: { sha: "2".repeat(40) },
    pullRequest: { number: 1, url: "https://github.com/test/repo/pull/1" },
  },
  lanes: [{ id: "app", label: "App" }],
  nodes: Array.from({ length: 8 }, (_, i) => ({
    id: `m${i}`,
    label: `Greeting module ${i}`,
    kind: "module",
    lane: "app",
    delta: "added",
    files: [{ path: "hello.ts", startLine: 1 }],
  })),
  edges: Array.from({ length: 7 }, (_, i) => ({
    id: `e${i}`,
    from: `m${i}`,
    to: `m${i + 1}`,
    kind: "queue",
    delta: "added",
    label: `Step ${i}`,
  })),
};

async function openDiagram(layout: Layout, page: Page, projectId: string, root: string) {
  await review(page, projectId, root, wideGraph);
  await press(layout, page.getByRole("button", { name: "Code", exact: true }));
  await press(layout, page.getByRole("button", { name: "Review layout" }));
  await press(layout, page.getByText("PR Lens", { exact: true }));
  const lens = page.getByRole("dialog", { name: "PR Lens workspace" });
  await press(layout, lens.getByRole("tab", { name: "Narrative" }));
  await lens.getByRole("heading", { name: "Greeting flow" }).waitFor();
  const diagram = lens.getByRole("region", { name: "Architecture diagram" });
  await diagram.getByRole("img", { name: "Greeting flow (Architecture)" }).waitFor();
  return { lens, diagram };
}

const metrics = (node: Locator) =>
  node.evaluate((el) => ({
    scrollLeft: el.scrollLeft,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    width: el.getBoundingClientRect().width,
    height: el.getBoundingClientRect().height,
    modal: el.matches(":modal"),
    open: (el as HTMLDialogElement).open,
    viewport: window.innerWidth,
  }));

test.each(surfaceLayouts)("PR Lens diagram fits, then pans at actual size (%s)", (layout) =>
  withT3("lens-pan", async ({ page, scope, workspaceRoot }) => {
    const { lens, diagram } = await openDiagram(layout, page, scope.projectId, workspaceRoot);
    const fit = await metrics(diagram);
    expect(fit.scrollWidth, JSON.stringify(fit)).toBeLessThanOrEqual(fit.clientWidth + 1);
    await press(layout, lens.getByRole("button", { name: "Actual size" }));
    const actual = await metrics(diagram);
    const panel = await metrics(lens);
    expect(panel.scrollWidth, JSON.stringify(panel)).toBeLessThanOrEqual(panel.clientWidth + 1);
    if (layout === "desktop") return;
    expect(actual.scrollWidth, JSON.stringify(actual)).toBeGreaterThan(actual.clientWidth);
    await diagram.scrollIntoViewIfNeeded();
    const box = (await diagram.boundingBox())!;
    const px = Math.max(40, Math.round(box.x + box.width / 2));
    const py = Math.round(box.y + Math.min(box.height / 2, 60));
    await drag(await page.context().newCDPSession(page), px, py, -150);
    await expect.poll(async () => (await metrics(diagram)).scrollLeft).toBeGreaterThan(0);
    // The pan moved the diagram, not the workspace.
    expect((await metrics(lens)).scrollLeft).toBe(0);
  }, undefined, layout));

test.each(surfaceLayouts)("PR Lens keyboard pans the focused diagram (%s)", (layout) =>
  withT3("lens-keys", async ({ page, scope, workspaceRoot }) => {
    const { lens, diagram } = await openDiagram(layout, page, scope.projectId, workspaceRoot);
    await press(layout, lens.getByRole("button", { name: "Actual size" }));
    const actual = await metrics(diagram);
    if (actual.scrollWidth <= actual.clientWidth + 1) return;
    await diagram.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await metrics(diagram)).scrollLeft).toBeGreaterThan(0);
  }, undefined, layout));

test.each(surfaceLayouts)("PR Lens diagram shape opens its source, Escape walks back (%s)", (layout) =>
  withT3("lens-band", async ({ page, scope, workspaceRoot }) => {
    const { lens, diagram } = await openDiagram(layout, page, scope.projectId, workspaceRoot);
    const bands = diagram.getByRole("button");
    expect(await bands.count()).toBeGreaterThan(0);
    for (const name of await bands.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))))
      expect(name, "every hit area is named").toBeTruthy();
    await press(layout, lens.getByRole("button", { name: "Expand canvas" }));
    const full = await metrics(diagram);
    expect(full.height, JSON.stringify(full)).toBeGreaterThanOrEqual(150);
    await press(layout, lens.getByRole("button", { name: "Actual size" }));
    const band = bands.nth(3);
    await band.scrollIntoViewIfNeeded();
    await press(layout, band);
    await page.getByText("export const greeting = 'hello';", { exact: false }).first().waitFor();
    const back = lens.getByRole("button", { name: "Back to map" });
    await back.waitFor();
    await page.keyboard.press("Escape");
    await back.waitFor({ state: "hidden" });
    expect((await metrics(lens)).modal, "first Escape closes only the diff").toBe(true);
    await page.keyboard.press("Escape");
    await lens.getByRole("button", { name: "Expand canvas" }).waitFor();
    const after = await metrics(lens);
    expect(after.open && !after.modal, JSON.stringify(after)).toBe(true);
  }, undefined, layout));

test.each(surfaceLayouts)("PR Lens keeps its workspace through a close request it cannot cancel (%s)", (layout) =>
  withT3("lens-close", async ({ page, scope, workspaceRoot }) => {
    const { lens } = await openDiagram(layout, page, scope.projectId, workspaceRoot);
    await press(layout, lens.getByRole("button", { name: "Expand canvas" }));
    // Android's back gesture, twice without a tap between: the second cancel is not cancelable.
    await lens.evaluate((el) => {
      const dialog = el as HTMLDialogElement & { requestClose?: () => void };
      dialog.requestClose?.();
      dialog.requestClose?.();
    });
    const toggle = lens.getByRole("button", { name: /Expand canvas|Return to sidebar/ });
    await toggle.waitFor();
    const state = await metrics(lens);
    expect(state.open, JSON.stringify(state)).toBe(true);
    // Whatever happened, the button names what a press does.
    expect(await toggle.textContent()).toBe(state.modal ? "Return to sidebar" : "Expand canvas");
  }, undefined, layout));

test.each(surfaceLayouts)("PR Lens Explore lists the indexed relationships it draws (%s)", (layout) =>
  withT3(
    "lens-explore",
    async ({ page, scope, workspaceRoot }) => {
      await review(page, scope.projectId, workspaceRoot);
      await press(layout, page.getByRole("button", { name: "Code", exact: true }));
      await press(layout, page.getByRole("button", { name: "Review layout" }));
      await press(layout, page.getByText("PR Lens", { exact: true }));
      const lens = page.getByRole("dialog", { name: "PR Lens workspace" });
      await press(layout, lens.getByRole("tab", { name: "Explore" }));
      await press(layout, lens.getByRole("button", { name: /hello\.ts/ }));
      // The code search plugin indexes the project, then the changed file lists its symbols.
      const symbol = lens.getByRole("button", { name: /^greet function/ });
      await symbol.waitFor({ timeout: 60_000 });
      await press(layout, symbol);
      await press(layout, lens.getByRole("group", { name: "Relationship direction" }).getByRole("button", { name: "Callers" }));
      await lens.getByRole("region", { name: "Symbol relationship graph" }).waitFor({ timeout: 60_000 });
      const relationships = lens.getByText(/^Relationships \(\d+\)$/);
      await expectTouchReady(layout, lens, [relationships]);
      await press(layout, relationships);
      // The arrow's tooltip, readable without a pointer that hovers. The tooltip itself is never shown.
      await lens.getByRole("listitem").filter({ hasText: "show → greet" }).filter({ hasText: "calls" }).waitFor();
      // Each box's tooltip, its full name and location, is listed too, and a tap selects it.
      const graph = lens.getByRole("region", { name: "Symbol relationship graph" });
      const tooltips = await graph.locator("g[role=button] > title").allTextContents();
      expect(tooltips.length).toBeGreaterThan(1);
      const summary = lens.getByText(/^Symbols \(\d+\)$/);
      await expectTouchReady(layout, lens, [summary]);
      await press(layout, summary);
      // An inner locator is matched inside each <details>, so it must not start from the dialog.
      const symbols = lens
        .locator("details")
        .filter({ has: page.locator("summary", { hasText: /^Symbols \(\d+\)$/ }) })
        .getByRole("button");
      expect(await symbols.count()).toBe(tooltips.length);
      for (const tooltip of tooltips) {
        const cut = tooltip.lastIndexOf(" · ");
        const name = tooltip.slice(0, cut).trim();
        const location = tooltip.slice(cut + 3).trim();
        const entry = symbols.filter({ hasText: location }).filter({ hasText: name });
        expect(await entry.count(), tooltip).toBe(1);
      }
      const show = symbols.filter({ hasText: "show.ts:2" });
      await expectTouchReady(layout, lens, [show]);
      await press(layout, show);
      // Selecting it moves the map to it, so the inspector names it rather than the list marking it.
      await lens.getByRole("complementary", { name: "Source inspector" }).getByRole("heading", { name: "show", level: 3 }).waitFor();
    },
    {
      "hello.ts": "export function greet() {\n  return 'hello';\n}\n",
      "show.ts": "import { greet } from './hello';\nexport function show() {\n  return greet();\n}\n",
    },
    layout,
  ));

/** The page never scrolls sideways, and these controls are inside the screen. */
async function expectFitsScreen(page: Page, controls: Locator[] = []) {
  const page_ = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(page_.scrollWidth, JSON.stringify(page_)).toBeLessThanOrEqual(page_.viewport);
  for (const control of controls) {
    const box = (await control.boundingBox())!;
    expect(Math.round(box.x), String(control)).toBeGreaterThanOrEqual(0);
    expect(Math.round(box.x + box.width), String(control)).toBeLessThanOrEqual(page_.viewport);
  }
}

test.each(surfaceLayouts)("Tool output search opens from the thread and shows long output (%s)", (layout) =>
  withT3(
    "tool-output-search",
    async (thread) => {
      const { page, scope } = thread;
      const { featurePlugins } = await rpc(thread, "server.getConfig", {});
      const { pluginId, generation, releaseId } = featurePlugins.find(
        (plugin: { pluginId: string }) => plugin.pluginId === "t3/tool-output-search",
      );
      const search = async (query: string) =>
        (
          await rpc(thread, "plugins.invoke", {
            pluginId, generation, releaseId,
            operationId: "search-tool-output",
            operationVersion: "1",
            scope: { type: "project", environmentId: scope.environmentId, projectId: scope.projectId },
            requestId: randomUUID(),
            input: { query },
          })
        ).value;
      await expect.poll(async () => (await search("captured orders")).matches.length, { timeout: 30_000 }).toBe(1);
      // The thread-actions entry the plugin declares, not the Settings route.
      await press(layout, page.getByRole("button", { name: "Thread actions for Hello" }));
      await press(layout, page.getByRole("menuitem", { name: "Search tool output" }));
      const text = page.getByRole("textbox", { name: "Text" });
      await text.fill("captured orders");
      const submit = page.getByRole("button", { name: "Search", exact: true });
      await expectTouchReady(layout, submit, [submit]);
      await press(layout, submit);
      const hit = page.getByText(/FAIL settles captured orders/).first();
      await expectFitsScreen(page, [hit]);
      await press(layout, hit);
      await page.getByText("expected 'pending' to be 'settled'", { exact: false }).first().waitFor();
      await expectFitsScreen(page);
    },
    undefined,
    layout,
  ));

test.each(surfaceLayouts)("External history opts in, searches and shows the original from Settings (%s)", (layout) =>
  withT3(
    "external-history",
    async ({ page }) => {
      await page.goto("/settings/plugins/t3/external-history");
      const optIn = page.getByRole("switch").first();
      // Its touch area may reach past the drawn switch; the Settings page is what must fit.
      await expectTouchReady(layout, page.getByRole("dialog", { name: "Settings" }), [optIn]);
      // Turn it off first when an earlier test opted in, so this tap is the one that opts in.
      if (await optIn.isChecked()) {
        await press(layout, optIn);
        await expect.poll(() => optIn.isChecked()).toBe(false);
      }
      if (layout === "desktop") await press(layout, optIn);
      else {
        // A finger that lands just outside the drawn switch still toggles it, and nothing beside it
        // takes the tap.
        const box = (await optIn.boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height + 8);
      }
      await expect.poll(() => optIn.isChecked()).toBe(true);
      await press(layout, page.getByRole("button", { name: "Open Search external history" }));
      // The configured Claude Code home, not the proxy account the list starts with.
      const source = page.getByRole("combobox", { name: "Source" });
      await press(layout, source);
      await press(layout, page.getByRole("option", { name: /Claude/ }).first());
      await page.getByRole("textbox", { name: "Text" }).fill("history fixture");
      const submit = page.getByRole("button", { name: "Search", exact: true });
      await expectTouchReady(layout, submit, [submit]);
      await press(layout, submit);
      const match = page.getByText("History fixture 🐦").first();
      await expectFitsScreen(page, [match]);
      await press(layout, match);
      // The original message, read back from the conversation file with its place in it.
      const original = page.getByRole("dialog", { name: "History fixture 🐦" });
      await original.getByText("Thread demo/session.jsonl", { exact: false }).waitFor();
      await original.getByText("Characters 1–18 of 18").waitFor();
      await expectFitsScreen(page);
    },
    undefined,
    layout,
  ));
