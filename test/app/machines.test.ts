import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { reasons } from "../../plugins/machines/src/reasons.ts";
import { instructionText } from "../../plugins/machines/src/release.ts";
import { start, type Thread } from "./host.ts";

type Host = Awaited<ReturnType<typeof start>>;
let here: Host;
let there: Host;
beforeAll(async () => {
  here = await start();
  there = await start();
});
afterAll(async () => {
  await here?.close();
  await there?.close();
});

/** An agent's turn in this project that calls the tool. T3 lends linked reads only to a running turn. */
async function survey({ workspaceRoot }: Thread) {
  await here.cli(
    "thread", "start", workspaceRoot, "check the machines",
    "--provider", "fixture", "--model", "default", "--wait", "--json",
  );
  const result = JSON.parse(await readFile(join(workspaceRoot, "machines.json"), "utf8"));
  console.log(JSON.stringify({ took: result.took, value: result.value, error: result.error }));
  return result;
}

// The linked machine never has a project or a thread in this test.
test("an agent reads the load of this machine and a linked one", async () => {
  const local = await here.open("machines");
  const [a, b] = [here.environmentId, there.environmentId];
  const { label } = await (await fetch(here.origin + "/.well-known/t3/environment")).json();
  const figures = {
    verdict: expect.stringMatching(/^(free|busy|overloaded)$/),
    os: process.platform,
    arch: process.arch,
    cpus: expect.any(Number),
    cpuUsedPercent: expect.any(Number),
    memoryFreeGb: expect.any(Number),
    memoryTotalGb: expect.any(Number),
    diskFreeGb: expect.any(Number),
  };

  const alone = await survey(local);
  expect(alone.value).toEqual({ machines: [expect.objectContaining({ environmentId: a, label, ...figures })] });
  expect(alone.prompt).toContain(instructionText);

  const { credential } = JSON.parse(await there.cli("auth", "pairing", "create", "--json"));
  await here.cli("environment", "link", there.origin, "--pairing-code", credential, "--access", "read-only");
  /** This machine always answers. Returns what it says about the linked one. */
  const linked = async () => {
    const { value, took } = await survey(local);
    expect(value.machines).toHaveLength(2);
    const row = (id: string) => value.machines.find((machine: { environmentId: string }) => machine.environmentId === id);
    expect(row(a)).toMatchObject(figures);
    expect(took).toBeLessThan(9_000);
    return row(b);
  };
  expect(await linked()).toMatchObject(figures);

  await there.cli("plugins", "feature", "disable", "t3/machines");
  await there.restart();
  expect(await linked()).toMatchObject({ verdict: "unknown", reason: reasons.peer("not-enabled") });

  await there.close();
  expect(await linked()).toMatchObject({ verdict: "unknown", reason: reasons.peer("unreachable") });

  // T3 has no command that ends a link early, so its stored date moves to the past.
  const database = new DatabaseSync(join(here.home, "userdata/statev2.sqlite"), { timeout: 5_000 });
  const { changes } = database
    .prepare("UPDATE peer_environment_links SET expires_at = '2020-01-01T00:00:00.000Z' WHERE environment_id = ?")
    .run(b);
  database.close();
  expect(changes).toBe(1);
  expect(await linked()).toMatchObject({ verdict: "unknown", reason: reasons.peer("expired") });
});
