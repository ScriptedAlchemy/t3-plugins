import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
async function survey({ workspaceRoot }: Thread, threads: { environmentId: string; threadId: string }[] = []) {
  await here.cli(
    "thread", "start", workspaceRoot, `check the machines ${JSON.stringify(threads)}`,
    "--provider", "fixture", "--model", "default", "--wait", "--json",
  );
  const result = JSON.parse(await readFile(join(workspaceRoot, "machines.json"), "utf8"));
  console.log(JSON.stringify({ took: result.took, value: result.value, error: result.error }));
  return result;
}

test("an agent reads the load of this machine and a linked one", async () => {
  const local = await here.open("machines");
  const remote = await there.open("machines");
  const [a, b] = [local.scope.environmentId, remote.scope.environmentId];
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
  expect(alone.value).toEqual({ machines: [expect.objectContaining({ environmentId: a, ...figures })] });
  expect(alone.prompt).toContain(instructionText);

  const { credential } = JSON.parse(await there.cli("auth", "pairing", "create", "--json"));
  await here.cli("environment", "link", there.origin, "--pairing-code", credential, "--access", "read-only");
  const row = (value: { machines: { environmentId: string }[] }, id: string) => {
    expect(value.machines).toHaveLength(2);
    return value.machines.find(({ environmentId }) => environmentId === id);
  };
  expect(row((await survey(local)).value, b)).toMatchObject({ verdict: "unknown", reason: reasons.noThread });

  const threads = [{ environmentId: b, threadId: remote.scope.threadId }];
  const both = await survey(local, threads);
  expect(row(both.value, a)).toMatchObject(figures);
  expect(row(both.value, b)).toMatchObject(figures);
  expect(both.took).toBeLessThan(7_000);

  // The thread is remembered, also after a restart.
  await here.restart();
  expect(row((await survey(local)).value, b)).toMatchObject(figures);

  // A linked machine without the plugin, then one that is off.
  await there.cli("plugins", "feature", "disable", "t3/machines");
  await there.restart();
  expect(row((await survey(local)).value, b)).toMatchObject({ verdict: "unknown", reason: reasons.unavailable });
  await there.close();
  const off = await survey(local);
  expect(row(off.value, a)).toMatchObject(figures);
  expect(row(off.value, b)).toMatchObject({ verdict: "unknown" });
  expect(off.took).toBeLessThan(7_000);
});
