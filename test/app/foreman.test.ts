import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { start, type Thread } from "./host.ts";
import { rpc } from "./rpc.ts";

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  app = await start();
});
afterAll(async () => {
  await app?.close();
});

async function open(thread: Thread) {
  const { page, scope } = thread;
  page.setDefaultTimeout(7_000);
  await page.goto("/extensions/t3/foreman/map?" + new URLSearchParams(scope));
}

async function api(thread: Thread) {
  const { featurePlugins } = await rpc(thread, "server.getConfig", {});
  const { pluginId, generation, releaseId, available } = featurePlugins.find(
    (entry: { pluginId: string }) => entry.pluginId === "t3/foreman",
  );
  expect(available).toBe(true);
  const { environmentId, projectId } = thread.scope;
  const target = {
    pluginId,
    generation,
    releaseId,
    scope: { type: "project", environmentId, projectId },
  };
  return {
    read: async () =>
      (
        await rpc(thread, "plugins.invoke", {
          ...target,
          requestId: randomUUID(),
          operationId: "board",
          operationVersion: "1",
          input: {},
        })
      ).value,
    edit: (revision: number, action: object, commandId = randomUUID()) =>
      rpc(thread, "plugins.command", {
        ...target,
        requestId: randomUUID(),
        domainId: "work",
        commandName: "change",
        commandVersion: "1",
        commandId,
        input: { revision, action },
      }),
  };
}

test("Foreman agent discovers the tools and records a disabled T3 schedule", async () => {
  const thread = await app.open("foreman-agent");
  try {
    const { page } = thread;
    page.setDefaultTimeout(7_000);
    await page.getByText("ACP fixture replied", { exact: true }).first().waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Foreman");
    await palette.getByRole("option", { name: /Run coordinator in this thread/ }).click();
    await page
      .getByText(/Coordinate the current project/)
      .first()
      .waitFor();
    await page
      .getByText(/Foreman agent verified|^Error: /)
      .first()
      .waitFor({ timeout: 25_000 });
    const { read } = await api(thread);
    const { board } = await read();
    expect(board.tasks[0]).toMatchObject({
      status: "review",
      receipt: expect.stringContaining("delegated-task"),
      evidence: expect.stringContaining("ACP fixture replied"),
    });
    expect(board.waves[0].title).toBe("From agent");
    expect(board.scheduleReceipt).toBeTruthy();
  } catch (error) {
    console.log((await thread.page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await thread.page.close();
  }
});

test.each(["desktop", "compact", "expanded"] as const)(
  "Foreman persists reviewed work and receives project changes (%s)",
  async (layout) => {
    const thread = await app.open("foreman-" + layout, {}, layout);
    const { page } = thread;
    const button = (name: string | RegExp) =>
      page.getByRole("button", { name, exact: typeof name === "string" });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const { read, edit } = await api(thread);
    try {
      await open(thread);
      await field("Wave name").fill("Build");
      await button("Add wave").click();
      await field("Task name").fill("Check remote");
      await field("Worker").fill("Builder");
      await field("Brief").fill("Check the packaged plugin");
      await page
        .getByRole("form", { name: "New task" })
        .getByRole("button", { name: "Add task" })
        .click();
      await field("Task name").waitFor({ state: "detached" });
      const { revision, board } = await read();
      expect(board.tasks[0].title).toBe("Check remote");
      const id = randomUUID();
      const pause = { type: "pause", paused: true };
      expect((await edit(revision, pause, id)).replayed).toBe(false);
      expect((await edit(revision, pause, id)).replayed).toBe(true);
      await expect(edit(revision, { type: "dispatch", taskId: "T1" })).rejects.toThrow(
        /changed|conflict/i,
      );
      await button("Resume dispatch").click();
      await button("Pause dispatch").waitFor();
      const map = page.getByRole("region", { name: "Work map" });
      await map.waitFor();
      expect(
        await map.evaluate((node) => node.getBoundingClientRect().right <= window.innerWidth + 1),
      ).toBe(true);
      const search = map.getByRole("searchbox", { name: "Find task or worker" });
      await search.fill("Check remote");
      await search.press("Enter");
      await button("Trace dependencies").click();
      await button("Back to waves").click();
      await button("Zoom in").click();
      await map.getByText("115%").waitFor();
      await button("Fit map").click();
      await map.getByText("100%").first().waitFor();
      await button("List").click();
      await button(/T1.*Check remote/).click();
      await button("Reserve launch").click();
      await page.getByText("Record a receipt", { exact: true }).click();
      await field("T3 receipt").fill("fixture-task");
      await button("Record receipt").click();
      await field("Evidence").fill("Pack passed");
      await button("Send to review").click();
      await field("Reviewer").fill("Verifier");
      await page.getByRole("combobox", { name: "Verdict" }).selectOption("accept");
      await page
        .getByRole("form", { name: "Review T1" })
        .getByLabel("Reason")
        .fill("Inspected pack");
      await button("Record verdict").click();
      await button(/T1.*Verified/).waitFor();
      await page.reload();
      await button("Agents").click();
      await page.getByText("No work is assigned to an agent right now.").waitFor();
      await button("List").click();
      await button(/T1.*Verified/).waitFor();
      await button("History").click();
      await page
        .getByText(/Inspected pack/)
        .first()
        .waitFor();
      expect((await read()).board.tasks[0]).toMatchObject({
        status: "accepted",
        evidence: "Pack passed",
        attempt: 1,
      });
    } catch (error) {
      console.log((await page.locator("body").ariaSnapshot()).slice(-2400));
      throw error;
    } finally {
      await page.close();
    }
  },
);

test("an agent cannot redirect a pending edit or dispatch in the browser", async () => {
  const thread = await app.open("foreman-conflicts");
  const { page } = thread;
  try {
    const { edit, read } = await api(thread);
    const task = {
      type: "task",
      id: "one",
      title: "Original",
      waveId: "first",
      owner: "A",
      needs: [],
      brief: "Build",
    };
    await edit(0, { type: "wave", id: "first", title: "Wave" });
    await edit(1, task);
    await edit(2, { ...task, id: "two", title: "Other" });
    await open(thread);
    const button = (name: string | RegExp) =>
      page.getByRole("button", { name, exact: typeof name === "string" });
    await button("List").click();
    await button(/one.*Original/).click();
    await page.getByText("Edit task", { exact: true }).click();
    const title = page.getByLabel("Task name", { exact: true });
    await title.fill("Local draft");
    await edit(3, { ...task, title: "Agent edit" });
    await button("Reset to current").waitFor();
    expect(await title.inputValue()).toBe("Local draft");
    expect(await button("Save task").isDisabled()).toBe(true);
    await button("Reset to current").click();
    expect(await title.inputValue()).toBe("Agent edit");
    await button("Dispatch").click();
    const form = page.getByRole("form", { name: "Dispatch work" });
    const select = form.getByRole("combobox");
    await select.selectOption("two");
    const id = randomUUID();
    const launch = { type: "dispatch", taskId: "two", threadId: "coordinator-A" };
    const reserved = await edit(4, launch, id);
    const replay = await edit(4, launch, id);
    expect(replay.replayed).toBe(true);
    expect(replay.value.request).toEqual(reserved.value.request);
    expect(replay.value.request.tool).toBe("delegate_task");
    await expect(
      edit(5, { type: "claim", taskId: "two", attempt: 1, threadId: "coordinator-B" }),
    ).rejects.toThrow(/claimed/);
    await form.getByText(/two is no longer available/).waitFor();
    expect(await select.inputValue()).toBe("");
    expect(await form.getByRole("button", { name: "Reserve launch" }).isDisabled()).toBe(true);
    expect((await read()).board.tasks[0].status).toBe("waiting");
  } finally {
    await page.close();
  }
});
