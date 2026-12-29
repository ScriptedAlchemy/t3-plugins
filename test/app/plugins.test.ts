import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { modelRoles } from "../../plugins/pstack/src/roles.ts";
import { start, type Thread } from "./host.ts";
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
) {
  const thread = await app.open(title, files);
  try {
    await run(thread);
  } finally {
    await thread.page.close();
  }
}

test("Saved drafts keeps edits while unavailable and resumes writing after reload", () =>
  withT3("saved-drafts", async ({ page }) => {
    const editor = page.getByTestId("composer-editor");
    const manifest = /\/federation\/installed\/[^/]+\/web\/mf-manifest\.json(?:\?.*)?$/;
    let blocked = false;
    await page.route(manifest, async (route) => {
      const response = await route.fetch();
      const metadata = await response.json();
      if (metadata.name === "t3_saved_drafts_web") {
        blocked = true;
        await route.abort();
      } else await route.fulfill({ response });
    });
    await page.reload();
    await editor.click();
    await page.keyboard.insertText("while unavailable");
    await page.waitForFunction(() =>
      Object.entries(localStorage).some(([key, value]) =>
        key.startsWith("t3code:composer-draft:v1:") && JSON.parse(value).content.prompt === "while unavailable",
      ),
    );
    expect(blocked).toBe(true);
    await page.unroute(manifest);
    await page.reload();
    await editor.filter({ hasText: "while unavailable" }).waitFor();
    await page.waitForFunction(() => "t3_saved_drafts_web" in globalThis);
    // Confirm the host calls the installed provider. The transitional fallback writes the same format.
    await page.evaluate(async () => {
      type Remote = typeof import("../../plugins/saved-drafts/src/client.tsx");
      const { t3_saved_drafts_web: container } = globalThis as typeof globalThis & {
        t3_saved_drafts_web: { get(key: "./ui"): Promise<() => Remote> };
      };
      const { uiPlugin } = (await container.get("./ui"))();
      const provider = uiPlugin.contributions[0].history;
      const save = provider.saveDraftVersion;
      provider.saveDraftVersion = (...args) => {
        const version = save(...args);
        sessionStorage.setItem("test:saved-draft", (version.content as { prompt: string }).prompt);
        return version;
      };
    });
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" and back");
    await page.waitForFunction(() =>
      sessionStorage.getItem("test:saved-draft") === "while unavailable and back",
    );
    await page.reload();
    await editor.filter({ hasText: "while unavailable and back" }).waitFor();
  }));

test("Draft action inserts text in the host editor", () =>
  withT3("draft-action", async ({ page }) => {
    await page.getByRole("button", { name: "Insert fixture draft" }).click();
    await page
      .getByTestId("composer-editor")
      .filter({ hasText: "Federated draft action" })
      .waitFor();
  }));

test("Composer layout counts edits in the host editor", () =>
  withT3("composer-layout", async ({ page }) => {
    await page.getByTestId("federated-composer-layout").waitFor();
    await page.getByTestId("composer-editor").click();
    await page.keyboard.insertText("Hello");
    await page
      .getByTestId("federated-composer-summary")
      .filter({ hasText: "5 characters · 0 attachments" })
      .waitFor();
  }));

test("Context meter shows the usage the agent reported", () =>
  withT3("context-meter", async ({ page }) => {
    await page.getByRole("button", { name: "Context window 25% used" }).click();
    await page
      .getByRole("group", { name: "Context Window" })
      .filter({ hasText: "50k/200k" })
      .waitFor();
  }));

test("Plan follow-ups loads and stays out of a thread without a plan", () =>
  withT3("plan-follow-ups", async ({ page }) => {
    await page.waitForFunction(() => "t3_plan_follow_ups_web" in globalThis);
    await page.getByTestId("composer-editor").waitFor();
    expect(await page.getByRole("group", { name: "Plan ready" }).count()).toBe(0);
  }));

test("Follow pauses on the agent's file read and resumes", () =>
  withT3(
    "follow",
    async ({ page }) => {
      await page.getByRole("button", { name: "Toggle right panel" }).click();
      await page.getByRole("button", { name: "Follow", exact: true }).click();
      const panel = page.getByTestId("federated-follow-panel");
      await panel.getByRole("button", { name: /Read .*notes\.ts/ }).click();
      await panel.getByRole("region", { name: /notes\.ts/ }).waitFor();
      await panel.getByRole("button", { name: "Resume" }).click();
      await panel.getByTestId("follow-status").filter({ hasText: "Following" }).waitFor();
    },
    { "notes.ts": "export const note = 22;" },
  ));

test("Managed GitHub CLI answers an agent's gh reads and refuses to poll", () =>
  withT3("managed-gh", async ({ page }) => {
    await page.getByText('Call pull_request_read with {"number":12,"include":["checks"]}').first().waitFor();
    await page.getByText("Do not poll GitHub from a shell.").first().waitFor();
  }));

test("Linked items searches, filters and keeps a saved order", () =>
  withT3("linked-items", async (thread) => {
    const { page, scope } = thread;
    for (const [repository, number] of [["demo/zebra", 2], ["demo/app", 12], ["demo/app", 14]] as const)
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
    await page.getByRole("button", { name: "Toggle right panel" }).click();
    await page.getByRole("button", { name: /^Linked items/ }).click();
    const panel = page.getByTestId("linked-items-plugin");
    const numbers = async () =>
      (await panel.locator('a[href*="/pull/"]').allInnerTexts()).map((text) => /#(\d+)/.exec(text)?.[1]);
    await expect.poll(async () => (await numbers()).at(-1)).toBe("2");
    await panel.getByRole("button", { name: "Sort and filter linked items" }).click();
    expect(await panel.getByRole("radio", { name: "Repository" }).isChecked()).toBe(true);
    await panel.getByRole("searchbox").fill("pr 1");
    await expect.poll(async () => (await numbers()).toSorted()).toEqual(["12", "14"]);
    await panel.getByText("2 of 3 linked").waitFor();
    await panel.getByRole("searchbox").fill("nothing");
    await panel.getByText("No matching linked items").waitFor();
    await panel.getByRole("button", { name: "Clear filters" }).click();
    await expect.poll(numbers).toHaveLength(3);
  }));

test("PR Lens opens the selected file's diff from its map", () =>
  withT3("pr-lens", async ({ page, scope, workspaceRoot }) => {
    await review(page, scope.projectId, workspaceRoot);
    await page.getByRole("button", { name: "Code", exact: true }).click();
    await page.getByRole("button", { name: "Review layout" }).click();
    await page.getByText("PR Lens", { exact: true }).click();
    const lens = page.getByRole("dialog", { name: "PR Lens workspace" });
    await lens.getByRole("button", { name: /hello\.ts/ }).click();
    await lens.getByRole("button", { name: "Open diff" }).click();
    await page.getByText("export const greeting = 'hello';", { exact: false }).first().waitFor();
  }));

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

test("External history searches a configured home and verifies the original text", () =>
  withT3("external-history", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.environment.capabilities.externalHistory).toBe(1);
    const query = (input: object) => rpc(thread, "externalHistory.query", input);
    const catalog = await query({ operation: "sources", catalogVersion: 2 });
    const source = catalog.sources.find((entry: { provider: string }) => entry.provider === "claudeAgent");
    const page = await query({ operation: "search", sourceId: source.id, query: "HISTORY FIXTURE" });
    expect(page.matches).toHaveLength(1);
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

test("Approve each secret use runs without any setup", () =>
  withT3("secret-approval", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.featurePlugins).toContainEqual(
      expect.objectContaining({ pluginId: "t3/secret-approval", available: true }),
    );
  }));

test("Find symbol says that it needs TraceDecay", () =>
  withT3("tracedecay-search", async (thread) => {
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.featurePlugins ?? []).not.toContainEqual(
      expect.objectContaining({ pluginId: "example/tracedecay-search" }),
    );
    const { page } = thread;
    const search = page.getByRole("button", { name: "Find symbol", exact: true });
    const unavailable = page.getByRole("button", { name: "Symbol search needs TraceDecay on the server" });
    await search.or(unavailable).waitFor();
    if (await unavailable.isVisible()) {
      // Earlier hosts only expose project search in drafts.
      expect(await unavailable.isDisabled()).toBe(true);
      return;
    }
    await search.click();
    const input = page.getByRole("searchbox", { name: "Symbol name" });
    await input.fill("needle");
    await input.press("Enter");
    const dialog = page.getByRole("dialog", { name: "TraceDecay symbol search" });
    await dialog.getByText(/Code search needs TraceDecay/).waitFor();
    await input.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }));

test("Peekaboo reports the missing Mac dependency", () =>
  withT3("peekaboo", async (thread) => {
    if (process.platform === "linux") {
      expect(app.peekabooError).toContain("No companion variant supports linux/");
      return;
    }
    const config = await rpc(thread, "server.getConfig", {});
    expect(config.featurePlugins).toContainEqual(
      expect.objectContaining({ pluginId: "t3/peekaboo", available: true }),
    );
    await thread.page.goto("/settings/plugins/t3/peekaboo");
    await thread.page.getByRole("button", { name: "Manage access" }).click();
    await thread.page.getByText(/Install the Peekaboo CLI|Open Peekaboo.app/).waitFor();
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
    await expect.poll(async () => (await search("captured orders")).matches.length, { timeout: 30_000 }).toBe(1);
    expect(await search("captured orders")).toMatchObject({
      complete: true,
      matches: [{ threadId, toolType: "command_execution", snippet: expect.stringContaining("FAIL settles") }],
    });
    // The agent's message is not tool output.
    expect((await search("fixture replied")).matches).toEqual([]);

    await page.goto("/settings/plugins/t3/tool-output-search");
    // The picker is a menu, or a searchable list once there are many projects.
    await page.getByLabel(/^Project scope/).click();
    const project = { name: "tool-output-search" };
    await page.getByRole("menuitemradio", project).or(page.getByRole("option", project)).click();
    await page.getByRole("button", { name: "Open Search tool output" }).click();
    await page.getByRole("textbox", { name: "Text" }).fill("captured orders");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByText(/FAIL settles captured orders/).first().click();
    await page.getByText("expected 'pending' to be 'settled'", { exact: false }).waitFor();
  }));
