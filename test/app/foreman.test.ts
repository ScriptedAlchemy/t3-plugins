import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { layouts, start, type Thread } from "./host.ts";
import { rpc } from "./rpc.ts";

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  app = await start();
});
afterAll(async () => {
  await app?.close();
});

/** Opens the map beside the chat, as people use it. */
async function beside({ page }: { readonly page: Page }) {
  await page.getByRole("button", { name: "Toggle right panel" }).click();
  await page.getByRole("button", { name: "Foreman", exact: true }).last().click();
  const panel = page.getByRole("region", { name: "Workspace panel: Foreman" });
  await panel.waitFor();
  return panel;
}

/** The same chat on a second, wide screen. */
async function second({ page, scope }: Thread) {
  const context = await page
    .context()
    .browser()!
    .newContext({
      baseURL: new URL(page.url()).origin,
      storageState: await page.context().storageState(),
      ...layouts.desktop,
    });
  const other = await context.newPage();
  other.setDefaultTimeout(7_000);
  await other.goto(`/${scope.environmentId}/${scope.threadId}`);
  return { page: other, close: () => context.close() };
}

async function say(page: Page, text: string) {
  await page.locator('[contenteditable="true"]').first().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}
let steps = 0;
/** Lets the chat's own agent do this on the board, so T3 names its thread as the one that runs the plan. */
async function stage(
  { page, workspaceRoot }: Pick<Thread, "page" | "workspaceRoot">,
  ...actions: object[]
) {
  const step = ++steps;
  await writeFile(join(workspaceRoot, "stage.json"), JSON.stringify({ step, actions }));
  await say(page, "stage the board");
  await page
    .getByText(new RegExp(`^(Staged ${step}|Error: .*)$`))
    .last()
    .waitFor({ timeout: 15_000 });
  await page.getByText(`Staged ${step}`, { exact: true }).waitFor();
}
/** Keeps the chat's agent at work until the returned function is called. */
async function occupy({ page, workspaceRoot }: Thread) {
  await say(page, "hold the chat");
  await page
    .getByText(/^Working/)
    .first()
    .waitFor();
  return () => writeFile(join(workspaceRoot, "free"), "");
}
const messages = (page: Page) =>
  page.getByRole("region", { name: "Conversation" }).getByText(/Go on with the plan/);
/** Longer than the panel waits between two tries. */
const twoTries = 7_000;

/** Whether a person can see and press it without scrolling. */
const inView = (part: Locator) =>
  part.evaluate((element) => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return bottom <= innerHeight && !!hit && (element.contains(hit) || hit.contains(element));
  });

const task = (id: string, title: string, needs: string[] = [], more = {}) => ({
  ...{ type: "task", id, title, waveId: "W1", owner: "Ada", needs, brief: "Build it" },
  ...more,
});
const complete = { type: "planning", on: false };
const plan = [
  { type: "configure", title: "Release", capacity: 2 },
  { type: "wave", id: "W1", title: "Build" },
  task("T1", "Package the remote"),
  task("T2", "Smoke test", ["T1"]),
  complete,
];
const one = (taskId: string, attempt = 1) => ({ taskId, attempt });
const launch = (id: string, receipt = `receipt-${id}`) => [
  { type: "dispatch", taskId: id },
  { type: "link", ...one(id), receipt, threadId: `worker-${id}` },
];
const report = (id: string, evidence: string) => ({ type: "report", ...one(id), evidence });
const ask = (taskId: string, text = "Which name should it have?") => ({
  ...{ type: "ask", taskId, because: "choice", text, why: "It is a matter of taste." },
  options: [{ label: "Foreman", leads: "Keeps the name." }, { label: "Overseer" }],
  recommend: "Foreman",
});

async function api(thread: Thread) {
  const { featurePlugins } = await rpc(thread, "server.getConfig", {});
  const { pluginId, generation, releaseId, available } = featurePlugins.find(
    (entry: { pluginId: string }) => entry.pluginId === "t3/foreman",
  );
  expect(available).toBe(true);
  const { environmentId, projectId } = thread.scope;
  const target = {
    ...{ pluginId, generation, releaseId },
    scope: { type: "project", environmentId, projectId },
  };
  const read = async (operationId: string, input: object) =>
    (
      await rpc(thread, "plugins.invoke", {
        ...target,
        ...{ requestId: randomUUID(), operationId, operationVersion: "1", input },
      })
    ).value;
  const command = (commandName: string, input: object) =>
    rpc(thread, "plugins.command", {
      ...target,
      ...{ requestId: randomUUID(), domainId: "work", commandName, commandVersion: "1" },
      ...{ commandId: randomUUID(), input },
    });
  return {
    read: () => read("board", {}),
    show: (screenId: string, parameters = {}) => read("screen", { screenId, parameters }),
    press: (parameters: object) => command("act", { screenId: "task", parameters }),
    edit: (action: object) => command("change", { action }),
  };
}

/** Runs one story, and shows the page when it goes wrong. */
async function story(
  name: string,
  run: (thread: Thread) => Promise<void>,
  layout: keyof typeof layouts = "desktop",
) {
  const thread = await app.open(name, {}, layout);
  const { page } = thread;
  page.setDefaultTimeout(7_000);
  try {
    await page
      .getByText("ACP fixture replied", { exact: true })
      .first()
      .waitFor({ timeout: 20_000 });
    await run(thread);
  } catch (error) {
    console.log((await page.locator("body").ariaSnapshot()).slice(-3500));
    throw error;
  } finally {
    await page.close();
  }
}

test("a plan runs from its first task to its last without a click, and only its own thread decides", () =>
  story("foreman-agent", async (thread) => {
    const { page, scope } = thread;
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Run Foreman");
    await palette
      .getByRole("option", { name: /Run Foreman/ })
      .first()
      .click();
    await messages(page).waitFor();
    await page
      .getByText(/Foreman agent verified|^Error: /)
      .first()
      .waitFor({ timeout: 40_000 });
    // The thread shows the request, never the instructions behind it.
    expect(await page.getByText(/t3_p_t3__foreman_|claimSchedule|commandId/).count()).toBe(0);
    const { read, edit } = await api(thread);
    const { board } = await read();
    expect(board.coordinator.threadId).toBe(scope.threadId);
    expect(board.scheduleReceipt).toBeTruthy();
    for (const done of board.tasks) {
      expect(done).toMatchObject({ progress: { is: "done" }, decision: { by: "coordinator" } });
      // Each worker tried to accept its own work. T3 told the board which thread that was.
      expect(done.progress.evidence).toMatch(/runs this plan|did work for the plan/);
      expect(done.progress.threadId).not.toBe(scope.threadId);
    }
    // A person's client steers, and does not stand in for the coordinator.
    await expect(edit({ type: "accept", ...one("pack"), checked: "x" })).rejects.toThrow(/thread/);
    const panel = await beside(thread);
    await panel.getByText("Everything is done").waitFor();
    await panel.getByRole("region", { name: "Not tested" }).getByText("Windows.").first().waitFor();
    await panel.getByRole("button", { name: /^Pack/ }).first().click();
    await panel.getByText("The coordinator", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Open thread" }).click();
    await page.getByText("Foreman task pack, attempt 1: Pack").first().waitFor();
  }));

test("the thread that runs the plan is told its role and what comes next, and no other text", () =>
  story("foreman-context", async (thread) => {
    const { page } = thread;
    await say(page, "repeat the context");
    await page.getByText("Context: none").waitFor({ timeout: 15_000 });
    await stage(thread, ...plan, { type: "start" });
    await say(page, "repeat the context");
    await page
      .getByText(
        /^Context: \[Plugin context: t3\/foreman\/coordinator\/plan\] This thread coordinates/,
      )
      .waitFor({ timeout: 15_000 });
    await page.getByText(/Next: - Start T1 “Package the remote”/).waitFor();
  }));

test.each(["desktop", "compact", "expanded"] as const)(
  "an answer needs two presses and survives a reload, also on the full page (%s)",
  (layout) =>
    story(
      "foreman-" + layout,
      async (thread) => {
        const { page, scope } = thread;
        const button = (name: string | RegExp) =>
          page.getByRole("button", { name, exact: typeof name === "string" });
        const chat = await second(thread);
        await stage({ ...thread, page: chat.page }, ...plan, { type: "start" }, ask("T1"));
        await chat.close();
        const { read } = await api(thread);
        await page.goto("/extensions/t3/foreman/map?" + new URLSearchParams(scope));
        const details = page.getByRole("complementary", { name: "Details" });
        await details.getByRole("heading", { name: "Which name should it have?" }).waitFor();
        if (layout === "compact") {
          // The map comes first. An answer is offered only where there is room to read the question.
          expect(await button(/^Foreman/).count()).toBe(0);
          await button("Read and answer").click();
          expect(await inView(details.getByText("It is a matter of taste."))).toBe(true);
          expect(await inView(button(/^Foreman.*Recommended/))).toBe(true);
        }
        const sideways = () =>
          page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(await sideways()).toBeLessThanOrEqual(0);
        expect(await button("Confirm").count()).toBe(0);
        await button(/^Something else/).click();
        expect(await button("Confirm").isDisabled()).toBe(true);
        // A phone shows only the picked answer, so that the question stays readable.
        if (layout === "compact") await button("Cancel").click();
        await button(/^Foreman/).click();
        expect((await read()).board.tasks[0].question).not.toHaveProperty("answer");
        await button("Confirm").click();
        await details.getByText("Answered: “Package the remote”.").waitFor();
        expect((await read()).board.tasks[0].question.answer).toMatchObject({ choice: "Foreman" });
        // No message can go out from here, and the person is told so at once.
        await details.getByText("Foreman stopped with work left").waitFor();
        await details.getByText(/in the thread that runs the plan/).waitFor();
        await button("Options").click();
        await details.getByRole("button", { name: "Pause" }).click();
        await details.getByText("New work is paused", { exact: true }).waitFor();
        await button("More agents").click();
        await expect
          .poll(async () => (await read()).board)
          .toMatchObject({ paused: true, capacity: 3 });
        await page.reload();
        await button("Paused").waitFor();
        await page.getByText("0 of 2 done · paused").waitFor();
        expect(await sideways()).toBeLessThanOrEqual(0);
      },
      layout,
    ),
);

test("a live change neither loses a half-written answer nor lets it land on a newer question", () =>
  story("foreman-conflicts", async (thread) => {
    await stage(thread, ...plan, { type: "start" }, ask("T1"));
    const other = await second(thread);
    try {
      const panel = await beside(other);
      const button = (name: string | RegExp) => panel.getByRole("button", { name });
      await button(/^Something else/).click();
      const words = panel.getByRole("textbox");
      await words.fill("Call it Bo.");
      await stage(thread, task("T3", "Write notes"), complete);
      await panel.getByText("0 of 3 done").first().waitFor();
      expect(await words.inputValue()).toBe("Call it Bo.");
      await stage(thread, ask("T1", "Which colour should it have?"));
      await panel.getByRole("heading", { name: "Which colour should it have?" }).waitFor();
      expect(await panel.getByRole("textbox").count()).toBe(0);
      expect((await (await api(thread)).read()).board.tasks[0].question).not.toHaveProperty(
        "answer",
      );
    } finally {
      await other.close();
    }
  }));

test("the panel starts the plan in its own chat, once, and it runs to the end", () =>
  story("foreman-start", async (thread) => {
    const { page } = thread;
    await stage(
      thread,
      ...plan.slice(0, 2),
      { ...task("T1", "Package the remote"), owner: "fixture" },
      complete,
    );
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.click();
    await page.keyboard.type("half a thought");
    const panel = await beside(thread);
    await panel.getByText("Plan ready").waitFor();
    await panel.getByRole("button", { name: "Start the plan" }).dblclick();
    await messages(page).waitFor();
    await page
      .getByText(/Foreman agent verified|^Error: /)
      .first()
      .waitFor({ timeout: 30_000 });
    await panel.getByText("Everything is done").waitFor();
    // Nothing was sent twice or taken from the draft.
    expect(await messages(page).count()).toBe(1);
    expect(await composer.innerText()).toContain("half a thought");
  }));

test("a plan is being made until it is complete, and says so when its chat was stopped", () =>
  story("foreman-planning", async (thread) => {
    const { page } = thread;
    const panel = await beside(thread);
    await panel.getByText("No plan yet").waitFor();
    await stage(thread, { type: "planning", on: true });
    await panel.getByText("Making a plan").waitFor();
    await stage(thread, ...plan.slice(1, 3));
    await panel.getByRole("button", { name: /Package the remote/ }).waitFor();
    await panel.getByText("1 task in 1 stage so far").waitFor();
    expect(await panel.getByRole("button", { name: /^(Start|Continue)/ }).count()).toBe(0);
    await occupy(thread);
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    await panel.getByText("The plan was not finished").waitFor({ timeout: 15_000 });
    await panel.getByText("You stopped it.").waitFor();
    await panel.getByRole("button", { name: "Continue" }).click();
    await page
      .getByText(/Finish the plan/)
      .first()
      .waitFor({ timeout: 15_000 });
    await stage(thread, complete);
    await panel.getByText("Plan ready").waitFor();
  }));

test("Foreman says that it stopped once nobody has been at the work for a while", () =>
  story("foreman-stopped", async (thread) => {
    await stage(thread, ...plan, { type: "start" }, ...launch("T1"), report("T1", "It loads."));
    const { page, scope } = thread;
    const map = "/extensions/t3/foreman/map?" + new URLSearchParams(scope);
    await page.goto(map);
    await page.getByText("Nothing waits on you").waitFor();
    await page
      .getByRole("button", { name: /Package the remote.*being checked/s })
      .first()
      .waitFor();
    // Three minutes on, T3 would have woken the thread if anything had.
    await page.clock.install({ time: new Date(Date.now() + 3 * 60_000) });
    await page.clock.resume();
    await page.goto(map);
    await page.getByText("Foreman stopped with work left").waitFor();
    await page.getByText("This T3 Code cannot wake the thread by itself.").waitFor();
    await page.getByText(/in the thread that runs the plan/).waitFor();
  }));

test("an answer gets the work going once the chat is free, once, from one of two panels", () =>
  story("foreman-carry", async (thread) => {
    const { page } = thread;
    await stage(thread, ...plan, { type: "start" }, ask("T1"));
    const free = await occupy(thread);
    const other = await second(thread);
    try {
      const [panel, twin] = [await beside(thread), await beside(other)];
      await twin.getByRole("heading", { name: "Which name should it have?" }).waitFor();
      await panel.getByRole("button", { name: /^Overseer/ }).click();
      await panel.getByText("Foreman goes on by itself.").waitFor();
      await panel.getByRole("button", { name: "Confirm" }).click();
      await panel
        .getByText("Goes on when this chat is free.")
        .or(panel.getByText("Foreman goes on when this chat is free."))
        .first()
        .waitFor();
      await twin.getByText("Nothing waits on you").waitFor();
      await page.waitForTimeout(twoTries);
      expect(await messages(page).count()).toBe(0);
      await free();
      await messages(page).waitFor({ timeout: 15_000 });
      // This agent starts nothing, so the work stays ready and would tempt either panel to ask again.
      await page.waitForTimeout(twoTries);
      expect(await messages(page).count()).toBe(1);
    } finally {
      await other.close();
    }
  }));

test("a paused plan gets nobody going until the person resumes it", () =>
  story("foreman-paused", async (thread) => {
    const { page } = thread;
    await stage(thread, ...plan, { type: "start" }, ask("T1"));
    const panel = await beside(thread);
    const button = (name: string | RegExp) =>
      panel.getByRole("button", { name, exact: typeof name === "string" });
    await button("Options").click();
    await button("Pause").click();
    await button("Close").click();
    await button(/^Overseer/).click();
    await panel.getByText("New work starts after you resume.").waitFor();
    await button("Confirm").click();
    await panel.getByText("Answered: “Package the remote”.").waitFor();
    await page.waitForTimeout(twoTries);
    expect(await messages(page).count()).toBe(0);
    await button("Paused").click();
    await button("Resume").click();
    await messages(page).waitFor();
  }));

test("on a phone the start button is in view, and a tab shows what it names", () =>
  story(
    "foreman-small",
    async (thread) => {
      const chat = await second(thread);
      const on = { ...thread, page: chat.page };
      await stage(on, ...plan, task("T3", "Write notes"), complete);
      const panel = await beside(thread);
      const button = (name: string | RegExp) => panel.getByRole("button", { name });
      await button("Start the plan").waitFor();
      expect(await inView(button("Start the plan"))).toBe(true);
      await stage(on, { type: "start" }, ...launch("T1"), ask("T3"));
      await chat.close();
      await button(/^Working/).click();
      await button(/Package the remote/)
        .first()
        .click();
      const details = panel.getByRole("complementary", { name: "Details" });
      await details.getByRole("heading", { name: "Package the remote" }).waitFor();
      await button(/^Needs you/)
        .first()
        .click();
      await details.getByRole("heading", { name: "Which name should it have?" }).waitFor();
      await button("Read and answer").click();
      expect(await inView(details.getByText("It is a matter of taste."))).toBe(true);
      await button("Map").click();
      await panel.getByRole("region", { name: "Work map" }).waitFor();
    },
    "compact",
  ));

test("Foreman stays out of the chat until someone asks for it", () =>
  story("foreman-composer", async ({ page }) => {
    // Thread details lists the board. Nothing sits by the message box.
    expect(await page.getByRole("button", { name: /Run Foreman/ }).count()).toBe(0);
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.click();
    await page.keyboard.type("Ship the release");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Plan with Foreman");
    await palette
      .getByRole("option", { name: /Plan with Foreman/ })
      .first()
      .click();
    await palette.waitFor({ state: "detached" });
    await expect.poll(() => composer.innerText()).toMatch(/foreman:plan\s+Ship the release/);
    expect(await page.getByText("ACP fixture replied", { exact: true }).count()).toBe(1);
  }));

test("a phone screen and the map share one board", () =>
  story("foreman-phone", async (thread) => {
    const { featurePlugins } = await rpc(thread, "server.getConfig", {});
    const { screens } = featurePlugins.find(
      (entry: { pluginId: string }) => entry.pluginId === "t3/foreman",
    );
    // Phones list only a screen with a placement. Without one they cannot open the plugin.
    expect(screens.find((screen: { localId: string }) => screen.localId === "map")).toMatchObject({
      title: "Foreman",
      placements: ["sidebar"],
    });
    const { show, press, read } = await api(thread);
    expect(JSON.stringify(await show("map"))).toContain("No plan yet");
    await stage(thread, ...plan, { type: "start" }, ask("T1"));
    const panel = await beside(thread);
    await panel.getByRole("heading", { name: "Which name should it have?" }).waitFor();
    expect(JSON.stringify(await show("task", { task: "T1" }))).toContain("Foreman (recommended)");
    const answer = { do: "answer", task: "T1", card: "Which name should it have?", note: "" };
    await expect(press({ ...answer, answer: "" })).rejects.toThrow(/Choose an answer/);
    const sent = await press({ ...answer, answer: "1" });
    expect(sent.value.message).toMatch(/^Answered\. It is saved/);
    // The question opened by itself, so it gives way once someone answers it elsewhere.
    await panel.getByText("Nothing waits on you").waitFor();
    expect((await read()).board.tasks[0].question.answer.choice).toBe("Foreman");
  }));
