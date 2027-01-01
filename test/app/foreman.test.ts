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

/** Opens the map beside the chat, as people use it. */
async function beside({ page }: Thread) {
  await page.getByRole("button", { name: "Toggle right panel" }).click();
  await page.getByRole("button", { name: "Foreman", exact: true }).last().click();
  const panel = page.getByRole("region", { name: "Workspace panel: Foreman" });
  await panel.waitFor();
  return panel;
}

const task = (id: string, title: string, needs: string[] = []) => ({
  type: "task",
  id,
  title,
  waveId: "W1",
  owner: "Ada",
  needs,
  brief: "Build it",
});
/** One result to check, and one task that waits for it. */
const review = [
  { type: "configure", title: "Release", capacity: 2 },
  { type: "wave", id: "W1", title: "Build" },
  task("T1", "Package the remote"),
  task("T2", "Smoke test", ["T1"]),
  { type: "dispatch", taskId: "T1" },
  { type: "link", taskId: "T1", attempt: 1, receipt: "fixture-task" },
  { type: "report", taskId: "T1", attempt: 1, evidence: "All four checks passed." },
];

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
    show: async (screenId: string, parameters = {}) =>
      (
        await rpc(thread, "plugins.invoke", {
          ...target,
          requestId: randomUUID(),
          operationId: "screen",
          operationVersion: "1",
          input: { screenId, parameters },
        })
      ).value,
    press: (commandName: string, parameters: object, more = {}) =>
      rpc(thread, "plugins.command", {
        ...target,
        requestId: randomUUID(),
        domainId: "work",
        commandName,
        commandVersion: "1",
        commandId: randomUUID(),
        input: { screenId: "task", parameters },
        ...more,
      }),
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
    await palette.getByRole("combobox").fill("Run Foreman");
    await palette
      .getByRole("option", { name: /Run Foreman/ })
      .first()
      .click();
    // In the thread itself, since an unsent draft shows the same words.
    const chat = page.getByRole("region", { name: "Conversation" });
    await chat.getByText(/Start the next ready work/).waitFor();
    await page
      .getByText(/Foreman agent verified|^Error: /)
      .first()
      .waitFor({ timeout: 25_000 });
    // The thread shows the request, never the instructions behind it.
    expect(await page.getByText(/t3_p_t3__foreman_|claimSchedule|commandId/).count()).toBe(0);
    expect(await chat.getByText("foreman:run").count()).toBe(1);
    const { read } = await api(thread);
    const { board } = await read();
    expect(board.tasks[0]).toMatchObject({
      status: "review",
      receipt: expect.stringContaining("delegated-task"),
      evidence: expect.stringContaining("ACP fixture replied"),
    });
    expect(board.waves[0].title).toBe("From agent");
    expect(board.scheduleReceipt).toBeTruthy();
    const panel = await beside(thread);
    await panel.getByRole("button", { name: "Build log" }).waitFor();
    await panel.getByRole("button", { name: "fixture's thread" }).click();
    await page.getByText("Foreman assignment pack, attempt 1.").first().waitFor();
  } catch (error) {
    console.log((await thread.page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await thread.page.close();
  }
});

test.each(["desktop", "compact", "expanded"] as const)(
  "an answer needs two presses, says what it unlocked and survives a reload (%s)",
  async (layout) => {
    const thread = await app.open("foreman-" + layout, {}, layout);
    const { page } = thread;
    const button = (name: string | RegExp) =>
      page.getByRole("button", { name, exact: typeof name === "string" });
    const { read, edit } = await api(thread);
    try {
      await open(thread);
      await page.getByText("No plan yet").waitFor();
      let revision = 0;
      for (const action of review) revision = (await edit(revision, action)).value.revision;
      const map = page.getByRole("region", { name: "Work map" });
      await map.getByRole("button", { name: /Package the remote.*result to check/s }).waitFor();
      const sideways = () =>
        page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(await sideways()).toBeLessThanOrEqual(0);
      const details = page.getByRole("complementary", { name: "Details" });
      await details.getByText("All four checks passed.").waitFor();
      expect(await button("Confirm").count()).toBe(0);
      await button(/^Send back/).click();
      expect(await button("Confirm").isDisabled()).toBe(true);
      const accept = button(/^Accept/);
      expect(await accept.innerText()).toContain("Unlocks Smoke test.");
      await accept.click();
      expect((await read()).board.tasks[0].status).toBe("review");
      await button("Confirm").click();
      await details.getByText("Smoke test is queued now.").waitFor();
      expect((await read()).board.tasks[0]).toMatchObject({
        status: "accepted",
        verdict: { reviewer: "The user", decision: "accept" },
      });
      if (layout === "desktop") {
        const find = page.getByRole("searchbox", { name: "Find a task or agent" });
        await find.fill("smoke");
        await map
          .getByRole("button", { name: /Package the remote/ })
          .waitFor({ state: "detached" });
        await find.fill("");
        await button("Zoom in").click();
        await button("List").click();
        await page
          .getByRole("region", { name: "Work list" })
          .getByRole("button", { name: /Package the remote.*Done/s })
          .waitFor();
      }
      await button(/^Starting work/).click();
      await details.getByRole("button", { name: "Pause" }).click();
      await details.getByText("New work is paused", { exact: true }).waitFor();
      await button("More agents").click();
      await expect
        .poll(async () => (await read()).board)
        .toMatchObject({ paused: true, capacity: 3 });
      await page.reload();
      await button("Starting work: Paused").waitFor();
      await page.getByText(/1 of 2 done · paused/).waitFor();
      expect(await sideways()).toBeLessThanOrEqual(0);
    } catch (error) {
      console.log((await page.locator("body").ariaSnapshot()).slice(-2400));
      throw error;
    } finally {
      await page.close();
    }
  },
);

test("a live change neither loses a half-written answer nor lets it land on a newer attempt", async () => {
  const thread = await app.open("foreman-conflicts");
  const { page } = thread;
  page.setDefaultTimeout(7_000);
  try {
    const { edit, read } = await api(thread);
    for (const [revision, action] of review.entries()) await edit(revision, action);
    const panel = await beside(thread);
    const button = (name: string | RegExp) => panel.getByRole("button", { name });
    await button(/^Send back/).click();
    const reason = panel.getByRole("textbox");
    await reason.fill("The Linux build fails.");
    await edit(7, task("T3", "Write notes"));
    await panel.getByText("0 of 3 done").first().waitFor();
    expect(await reason.inputValue()).toBe("The Linux build fails.");
    await button("Confirm").click();
    await panel.getByText("Sent back.").waitFor();
    const id = randomUUID();
    const launch = { type: "dispatch", taskId: "T1", threadId: "coordinator-A" };
    const reserved = await edit(9, launch, id);
    const replay = await edit(9, launch, id);
    expect(replay.replayed).toBe(true);
    expect(replay.value.request).toEqual(reserved.value.request);
    expect(reserved.value.request.args.task).toContain("The Linux build fails.");
    await expect(
      edit(10, { type: "claim", taskId: "T1", attempt: 2, threadId: "coordinator-B" }),
    ).rejects.toThrow(/claimed/);
    await edit(10, { type: "link", taskId: "T1", attempt: 2, receipt: "second" });
    await edit(11, { type: "report", taskId: "T1", attempt: 2, evidence: "Linux passes now." });
    await panel
      .getByRole("button", { name: /Package the remote/ })
      .first()
      .click();
    await panel.getByText("Linux passes now.").waitFor();
    await button(/^Accept/).click();
    // Another agent takes the work back while the answer is on the screen.
    await edit(12, { type: "replace", taskId: "T1", attempt: 2, owner: "Bo", reason: "Stuck" });
    await button("Confirm").waitFor({ state: "detached" });
    expect((await read()).board.tasks[0]).toMatchObject({ status: "waiting", owner: "Bo" });
  } catch (error) {
    console.log((await page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await page.close();
  }
});

test("the panel starts the plan in its own chat, once", async () => {
  const thread = await app.open("foreman-start");
  const { page } = thread;
  page.setDefaultTimeout(7_000);
  try {
    await page
      .getByText("ACP fixture replied", { exact: true })
      .first()
      .waitFor({ timeout: 20_000 });
    const { edit } = await api(thread);
    await edit(0, { type: "wave", id: "first", title: "Build" });
    await edit(1, { ...task("T1", "Package the remote"), waveId: "first" });
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.click();
    await page.keyboard.type("half a thought");
    const panel = await beside(thread);
    await panel.getByText("Foreman will start “Package the remote”.").waitFor();
    await panel.getByRole("button", { name: "Start the plan" }).dblclick();
    const chat = page.getByRole("region", { name: "Conversation" });
    await chat.getByText(/Start the next ready work/).waitFor();
    await page
      .getByText(/Foreman agent verified|^Error: /)
      .first()
      .waitFor({ timeout: 25_000 });
    // The agent's own result is the next question, and nothing was sent twice or taken from the draft.
    await panel.getByText("fixture says this is finished. Accept it?").waitFor();
    expect(await chat.getByText(/Start the next ready work/).count()).toBe(1);
    expect(await composer.innerText()).toContain("half a thought");
  } catch (error) {
    console.log((await page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await page.close();
  }
});

test("Foreman stays out of the chat until someone asks for it", async () => {
  const thread = await app.open("foreman-composer");
  const { page } = thread;
  page.setDefaultTimeout(7_000);
  const choose = async (name: string) => {
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill(name);
    await palette
      .getByRole("option", { name: new RegExp(name) })
      .first()
      .click();
    await palette.waitFor({ state: "detached" });
  };
  try {
    await page.getByText("ACP fixture replied", { exact: true }).first().waitFor();
    // Thread details lists the board. Nothing sits by the message box.
    expect(await page.getByRole("button", { name: /Run Foreman/ }).count()).toBe(0);
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.click();
    await page.keyboard.type("Ship the release");
    await choose("Plan with Foreman");
    await expect.poll(() => composer.innerText()).toMatch(/foreman:plan\s+Ship the release/);
    expect(await page.getByText("ACP fixture replied", { exact: true }).count()).toBe(1);
  } catch (error) {
    console.log((await page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await page.close();
  }
});

test("a phone screen and the web page share one board", async () => {
  const thread = await app.open("foreman-phone");
  const { page } = thread;
  try {
    const { featurePlugins } = await rpc(thread, "server.getConfig", {});
    const { screens } = featurePlugins.find(
      (entry: { pluginId: string }) => entry.pluginId === "t3/foreman",
    );
    // Phones list only a screen with a placement. Without one they cannot open the plugin.
    expect(screens.find((screen: { localId: string }) => screen.localId === "map")).toMatchObject({
      title: "Foreman",
      placements: ["sidebar"],
    });
    const { show, press, read, edit } = await api(thread);
    expect(JSON.stringify(await show("map"))).toContain("No plan yet");
    for (const [revision, action] of review.entries()) await edit(revision, action);
    await open(thread);
    await page.getByText("All four checks passed.").waitFor();
    expect(JSON.stringify(await show("task", { task: "T1" }))).toContain("Unlocks Smoke test.");
    const answer = { do: "answer", task: "T1", attempt: "1", reason: "" };
    await expect(press("act", { ...answer, answer: "" })).rejects.toThrow(/Choose Accept/);
    const sent = await press("act", { ...answer, answer: "accept" });
    expect(sent.value).toEqual({ message: "Accepted. Smoke test is queued now." });
    // The question opened by itself, so it gives way once someone answers it elsewhere.
    await page.getByText("Nothing here waits on you").waitFor();
    expect((await read()).board.tasks[0].status).toBe("accepted");
  } finally {
    await page.close();
  }
});
