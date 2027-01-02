import { expect } from "@rstest/core";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Page } from "playwright";
import type { Thread } from "./host.ts";
import { rpc } from "./rpc.ts";

const run = promisify(execFile);
/** Runs Git as the person, in their own checkout. */
export async function git({ workspaceRoot }: Pick<Thread, "workspaceRoot">, ...args: string[]) {
  const person = ["-c", "user.name=Person", "-c", "user.email=person@test"];
  return (await run("git", [...person, ...args], { cwd: workspaceRoot })).stdout.trim();
}
/** A worker's checkout starts from a commit. */
export const firstCommit = (thread: Pick<Thread, "workspaceRoot">) =>
  git(thread, "commit", "-q", "--allow-empty", "-m", "Start");

export async function say(page: Page, text: string) {
  await page.locator('[contenteditable="true"]').first().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}
let steps = 0;
/** Lets the chat's own agent do this on the board, and returns what the agent says about it. */
export async function attempt(
  { page, workspaceRoot }: Pick<Thread, "page" | "workspaceRoot">,
  ...actions: object[]
) {
  const step = ++steps;
  const errors = page.getByText(/^Error: /);
  const earlier = await errors.count();
  await writeFile(join(workspaceRoot, "stage.json"), JSON.stringify({ step, actions }));
  await say(page, "stage the board");
  const staged = page.getByText(`Staged ${step}`, { exact: true });
  await staged.or(errors.nth(earlier)).first().waitFor({ timeout: 30_000 });
  return (await staged.count()) ? "Staged" : errors.nth(earlier).innerText();
}
/** The same for what has to work. T3 names the chat's thread as the one that runs the plan. */
export async function stage(thread: Pick<Thread, "page" | "workspaceRoot">, ...actions: object[]) {
  expect(await attempt(thread, ...actions)).toBe("Staged");
}

export async function api(thread: Thread) {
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
