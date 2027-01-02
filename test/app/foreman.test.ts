import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { api, firstCommit, say, stage } from "./foreman-board.ts";
import { names } from "./foreman-journey-agent.ts";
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
  await page.getByRole("button", { name: /^Foreman( [A-Z])?$/ }).last().click();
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
  await other.goto(`/${scope.environmentId}/${scope.threadId}`);
  return { page: other, close: () => context.close() };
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
  page.getByRole("region", { name: "Conversation" }).getByText(/Run the plan/);
/** How often the chat shows that Foreman asked T3 for another turn. */
const wakes = ({ page }: Pick<Thread, "page">) =>
  page.getByRole("region", { name: "Conversation" }).getByText("Foreman has work left").count();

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
const question = "Which name should it have?";
/** The chat's agent asks this in T3, as the guide says. */
const ask = (taskId: string, text = question) => ({
  ...{ type: "ask", taskId, text, options: ["Foreman", "Overseer"] },
});
const detailsOf = (part: Page | Locator) =>
  part.getByRole("complementary", { name: "Details" });
/** Where every card is on the map, wherever that is scrolled to. */
const placesOf = (map: Locator) =>
  map.evaluate((area) => {
    const canvas = area.firstElementChild!.getBoundingClientRect();
    return Object.fromEntries(
      [...area.querySelectorAll<HTMLElement>("[data-task]")].map((card) => {
        const { left, top, width, height } = card.getBoundingClientRect();
        const place = [left - canvas.left, top - canvas.top, width, height];
        return [card.dataset.task!, place.map(Math.round)];
      }),
    );
  });
/** T3's own card. Picking an answer sends it. */
const card = (page: Page) => page.getByRole("group", { name: question });
const choiceOf = async (thread: Thread) =>
  (await (await api(thread)).read()).board.tasks[0].asked?.choice;

/** Runs one story, and shows the page when it goes wrong. */
async function story(
  name: string,
  run: (thread: Thread) => Promise<void>,
  layout: keyof typeof layouts = "desktop",
) {
  const thread = await app.open(name, {}, layout);
  const { page } = thread;
  try {
    await firstCommit(thread);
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
    expect(await page.getByText(/t3_p_t3__foreman_|schedule_task|commandId/).count()).toBe(0);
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
    // This agent does nothing with a wake, so after the third one the chat is quiet.
    await expect.poll(() => wakes(thread), { timeout: 30_000 }).toBe(3);
    // The chat takes the message as a turn of its own only once the last wake's turn is over.
    const { threadId } = thread.scope;
    const atWork = async () =>
      (await rpc(thread, "orchestration.getThreadProjection", { threadId })).runs.filter(
        ({ status }: { status: string }) => status !== "completed",
      ).length;
    await expect.poll(atWork, { timeout: 30_000 }).toBe(0);
    await say(page, "repeat the context");
    await page
      .getByText(
        /^Context: \[Plugin context: t3\/foreman\/coordinator\/plan\] This thread coordinates/,
      )
      .waitFor({ timeout: 15_000 });
    await page.getByText(/Next: - Start T1 “Package the remote”/).waitFor();
  }));

test.each(["desktop", "compact", "expanded"] as const)(
  "a question on the full page opens T3's own card (%s)",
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
        const map = "/extensions/t3/foreman/map?" + new URLSearchParams(scope);
        await page.goto(map);
        const details = page.getByRole("complementary", { name: "Details" });
        await details.getByText(question).waitFor();
        expect(await inView(button("Open the chat"))).toBe(true);
        const sideways = () =>
          page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(await sideways()).toBeLessThanOrEqual(0);
        await button("Open the chat").click();
        await card(page).getByRole("button", { name: /Overseer/ }).click();
        // The agent writes nothing down. Foreman reads the answer from T3 when the turn it started ends.
        await expect.poll(() => choiceOf(thread), { timeout: 20_000 }).toBe("Overseer");
        await page.goto(map);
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

test("a question opens from the panel beside the chat, and goes once it is answered", () =>
  story("foreman-question", async (thread) => {
    const { page } = thread;
    await stage(thread, ...plan, { type: "start" }, ask("T1"));
    const panel = await beside(thread);
    await detailsOf(panel).getByText(question).waitFor();
    await panel.getByText("0 of 2 done · 1 needs you").waitFor();
    await panel.getByRole("button", { name: "Open the chat" }).click();
    await card(page).getByRole("button", { name: /Foreman/ }).click();
    await expect.poll(() => choiceOf(thread), { timeout: 20_000 }).toBe("Foreman");
    await detailsOf(panel).getByText(question).waitFor({ state: "detached" });
  }));

test("the map shows what belongs to a task and moves nothing, and the overview leads to each task", () =>
  story("foreman-map", async (thread) => {
    const { page, scope } = thread;
    const later = { waveId: "W2" };
    const asked = "iPhone  or\n  Android?";
    await stage(
      thread,
      ...plan.slice(0, 2),
      ...[{ type: "wave", id: "W2", title: "Ship" }, { type: "wave", id: "W3", title: "After" }],
      ...[task("T1", "Package the remote"), task("T2", "Smoke test", ["T1"])],
      task("T3", "Write notes"),
      task("T4", "Publish it", ["T2", "T3"], later),
      ...[task("T5", "Tell people", ["T4"], later), task("T6", "Clean up", ["T1"], later)],
      ...[complete, { type: "start" }, ...launch("T1"), ask("T3", asked)],
    );
    await page.goto("/extensions/t3/foreman/map?" + new URLSearchParams(scope));
    const map = page.getByRole("region", { name: "Work map" });
    const details = detailsOf(page);
    const card = (id: string) => map.locator(`[data-task="${id}"]`);
    const strengths = () =>
      map
        .locator("[data-task]")
        .evaluateAll((cards) =>
          Object.fromEntries(
            (cards as HTMLElement[]).map(({ dataset }) => [dataset.task!, dataset.strength]),
          ),
        );
    await page.getByText("1 of 2 agents in use").waitFor();
    await map.locator('[data-form="wide"]').waitFor();

    // Each part says its own, with the question in full and not only on the card.
    const part = (name: string) => details.getByRole("region", { name });
    const shown = part("Needs you").locator("[data-asked]");
    // As it was asked: nothing is made a capital, and its spaces and line break stay.
    expect(await shown.innerText()).toBe(asked);
    const drawn = (await card("T3").innerText()).replaceAll("\n", "");
    expect(drawn).toContain("iPhone  or");
    expect(drawn).toContain("  Android?");
    await part("Needs you").getByRole("button", { name: /^Publish it/ }).waitFor();
    await part("Now").getByRole("button", { name: /^Package the remote/ }).waitFor();
    await part("Now").getByRole("button", { name: /starts here once you answer/ }).waitFor();
    await part("Next").getByRole("button", { name: /^Smoke test/ }).waitFor();
    expect(await part("The end").getByRole("listitem").count()).toBe(4);

    const before = await placesOf(map);
    expect(Object.keys(before)).toHaveLength(6);
    await part("Next").getByRole("button", { name: /^Smoke test/ }).click();
    await details.getByRole("heading", { name: "Smoke test" }).waitFor();
    expect(await card("T2").getAttribute("aria-pressed")).toBe("true");
    // T3 has nothing to do with it, but it needs the person.
    const around = { T1: "lit", T2: "lit", T3: "plain", T4: "lit", T5: "plain", T6: "faded" };
    expect(await strengths()).toEqual(around);
    expect(await placesOf(map)).toEqual(before);
    await details.getByRole("button", { name: /^Overview/ }).click();
    await part("Needs you").waitFor();

    await card("T6").hover();
    await expect.poll(strengths).toMatchObject({ T1: "lit", T2: "faded", T6: "lit" });
    expect(await placesOf(map)).toEqual(before);
    await details.hover();

    const find = page.getByRole("searchbox", { name: "Find a task or agent" });
    await find.fill("publish");
    await expect.poll(strengths).toMatchObject({ T1: "faded", T3: "plain", T4: "plain" });
    expect(await placesOf(map)).toEqual(before);
    await find.fill("");

    const ship = map.getByRole("button", { name: /^Ship, 0 of 3 done/ });
    await ship.click();
    expect(await ship.getAttribute("aria-expanded")).toBe("false");
    // The cards slide for a moment.
    const width = async () => (await placesOf(map)).T4![2]!;
    await expect.poll(width).toBeLessThan(40);
    expect(await map.locator("[data-task]").count()).toBe(6);
    await ship.click();
    await expect.poll(() => placesOf(map)).toEqual(before);

    // A stage without a task has its place, and folds like any other.
    const empty = map.getByRole("button", { name: "After, 0 tasks" });
    await empty.click();
    expect(await empty.getAttribute("aria-expanded")).toBe("false");
    await empty.click();

    await card("T1").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    const [chosen] = await map
      .locator('[data-task][aria-pressed="true"]')
      .evaluateAll((cards) => (cards as HTMLElement[]).map(({ dataset }) => dataset.task!));
    expect(before[chosen!]![0]).toBeGreaterThan(before.T1![0]!);
    await page.keyboard.press("Escape");
    await part("Needs you").waitFor();
  }));

test("finished work goes back with a reason, and the thread is woken for it", () =>
  story("foreman-redo", async (thread) => {
    const done = { type: "accept", ...one("T1"), checked: "Opened it." };
    await stage(thread, ...plan, { type: "start" }, ...launch("T1"), report("T1", "It loads."), done);
    const panel = await beside(thread);
    const button = (name: string | RegExp) => panel.getByRole("button", { name });
    const before = await wakes(thread);
    await button(/^Package the remote/)
      .first()
      .click();
    await button("Do it again").click();
    expect(await button("Do it again").isDisabled()).toBe(true);
    await panel.getByRole("textbox").fill("It is too slow.");
    await button("Do it again").click();
    await panel.getByText(/came back once: “It is too slow/).first().waitFor();
    await expect.poll(() => wakes(thread), { timeout: 15_000 }).toBeGreaterThan(before);
  }));

test("one press starts the plan, and it runs to the end beside a half-written message", () =>
  story("foreman-start", async (thread) => {
    const { page, workspaceRoot } = thread;
    const brief = `Orders: ${JSON.stringify({ file: "T1.txt" })}`;
    const only = { ...task("T1", "Package the remote"), owner: "fixture", brief };
    await stage(thread, ...plan.slice(0, 2), only, complete);
    await writeFile(join(workspaceRoot, ".git", names.script), "{}");
    const composer = page.locator('[contenteditable="true"]').first();
    await composer.click();
    await page.keyboard.type("half a thought");
    const panel = await beside(thread);
    await panel.getByText("Plan ready").waitFor();
    await panel.getByRole("button", { name: "Start the plan" }).dblclick();
    await panel.getByText("Everything is done").waitFor({ timeout: 40_000 });
    expect(await wakes(thread)).toBe(1);
    expect(await composer.innerText()).toContain("half a thought");
  }));

test("a plan is being made until it is complete, and says so when its chat was stopped", () =>
  story("foreman-planning", async (thread) => {
    const { page } = thread;
    const panel = await beside(thread);
    await panel.getByText("No plan yet").waitFor();
    // Each of these turns ends before the plan is complete, and nobody is sent after it.
    await stage(thread, { type: "planning", on: true }, ...plan.slice(1, 3));
    await panel.getByText("The plan was not finished").waitFor();
    await panel.getByText("The thread ended its turn.").waitFor();
    expect(await panel.getByRole("button", { name: /^Start/ }).count()).toBe(0);
    expect(await wakes(thread)).toBe(0);
    await occupy(thread);
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    await panel.getByText("The plan was not finished").waitFor({ timeout: 15_000 });
    await panel.getByText("You stopped it.").waitFor();
    await panel.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => wakes(thread), { timeout: 15_000 }).toBe(1);
    // What is typed while the woken turn still runs would stay in the message box.
    const replies = page.getByText("ACP fixture replied", { exact: true });
    await expect.poll(() => replies.count(), { timeout: 15_000 }).toBe(2);
    await page.getByRole("button", { name: /^Stop/ }).first().waitFor({ state: "detached" });
    await stage(thread, complete);
    await panel.getByText("Plan ready").waitFor();
  }));

test("Foreman says that it stopped after three turns that changed nothing, and goes on when asked", () =>
  story("foreman-stopped", async (thread) => {
    const { page, scope } = thread;
    // This agent does nothing unless it is told what.
    await stage(thread, ...plan);
    const panel = await beside(thread);
    await panel.getByRole("button", { name: "Start the plan" }).click();
    await panel.getByText("Foreman stopped with work left").waitFor({ timeout: 60_000 });
    await panel.getByText("Three turns in a row changed nothing.").waitFor();
    await expect.poll(() => wakes(thread)).toBe(3);
    // The same press works on the page, where no chat is open.
    await page.goto("/extensions/t3/foreman/map?" + new URLSearchParams(scope));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("Nothing waits on you").waitFor();
    await page.goto(`/${scope.environmentId}/${scope.threadId}`);
    await expect.poll(() => wakes(thread), { timeout: 30_000 }).toBeGreaterThan(3);
  }));

test("a paused plan gets nobody going until the person resumes it", () =>
  story("foreman-paused", async (thread) => {
    await stage(thread, ...plan);
    const panel = await beside(thread);
    const button = (name: string) => panel.getByRole("button", { name, exact: true });
    await button("Options").click();
    await button("Pause").click();
    await button("Close").click();
    await button("Start the plan").click();
    await panel.getByText("New work is paused.").waitFor();
    await thread.page.waitForTimeout(5_000);
    expect(await wakes(thread)).toBe(0);
    await button("Paused").click();
    await button("Resume").click();
    await expect.poll(() => wakes(thread), { timeout: 15_000 }).toBeGreaterThan(0);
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
      const map = panel.getByRole("region", { name: "Work map" });
      await map.locator('[data-form="tall"]').waitFor();
      await stage(on, { type: "start" }, ...launch("T1"), ask("T3"));
      await chat.close();
      await button(/^Working/).click();
      // The tab points out its tasks. The others stay, and what needs the person does not even fade.
      const strength = (id: string) =>
        map.locator(`[data-task="${id}"]`).getAttribute("data-strength");
      await expect
        .poll(async () => [await strength("T1"), await strength("T2"), await strength("T3")])
        .toEqual(["plain", "faded", "plain"]);
      await button(/Package the remote/)
        .first()
        .click();
      const details = panel.getByRole("complementary", { name: "Details" });
      await details.getByRole("heading", { name: "Package the remote" }).waitFor();
      await button(/^Needs you/)
        .first()
        .click();
      await details.getByText(question).waitFor();
      expect(await inView(button("Open the chat"))).toBe(true);
      await button(/Write notes.*Needs you/s).first().click();
      await button("Show more").click();
      await details.getByText(question).waitFor();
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
    await stage(thread, ...plan, ask("T1"));
    const panel = await beside(thread);
    await detailsOf(panel).getByText(question).waitFor();
    // The line opens the question in T3. An older app follows it to the task.
    // The plan is ready once the turn that wrote it is over.
    await expect.poll(async () => JSON.stringify(await show("map"))).toContain("Start the plan");
    const home = await show("map");
    const { requestId } = (await read()).board.tasks[0].asked;
    expect(JSON.stringify(home)).toContain(JSON.stringify(requestId));
    expect(JSON.stringify(await show("task", { task: "T1" }))).toContain("Answer it in the chat");
    const before = await wakes(thread);
    expect((await press({ do: "start" })).value.message).toMatch(/goes on by itself/);
    expect((await read()).board.going).toBe(true);
    // T1 waits for the answer and T2 for T1, so there is nothing to wake the thread for.
    expect(await wakes(thread)).toBe(before);
  }));
