import { afterAll, beforeAll, expect, test } from "@rstest/core";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { accountKey, hubAccount, managementKey, startCpa } from "./cpa-host.ts";
import { firstEvent, rpc, type Client } from "./rpc.ts";

const pluginId = "scriptedalchemy/cpa";
const selection = pluginId + "#office";
const candidate = JSON.parse(await fs.readFile("out/registry.json", "utf8")).plugins.find(
  (plugin: { pluginId: string }) => plugin.pluginId === pluginId,
);
// The last release that leaves hub readings to T3 Code. T3 Code checks the files against this hash.
const previous = {
  releaseId: "cpa-v3.0.0",
  hostApiVersion: "1",
  effectVersion: "4.2.0",
  sha256: "21402bb5d1675bb23ec313533d9715354bf74222fd8b63b00c8d2c9bf63b5d7c",
  url: "https://scriptedalchemy.github.io/t3-plugins/cpa/cpa-v3.0.0/21402bb5d167/package/lock.json",
};

let app: Awaited<ReturnType<typeof startCpa>>;
beforeAll(async () => {
  app = await startCpa();
});
afterAll(async () => {
  await app?.close();
});

/** What T3 Code has saved and shows about CPA. */
async function read(client: Client) {
  const config = await rpc(client, "server.getConfig", {});
  expect(JSON.stringify(config)).not.toMatch(new RegExp(`${managementKey}|${accountKey}`));
  return {
    plugin: config.providerPlugins?.find((p: { pluginId: string }) => p.pluginId === pluginId),
    account: config.providers.find((p: { instanceId: string }) => p.instanceId === "proxy"),
    saved: {
      account: config.settings.providerInstances.proxy,
      hub: config.settings.usageLimitSources.hub,
    },
  };
}

async function readHub(client: Client) {
  const payload = { usageLimitSources: true };
  const type = "usageLimitSourcesUpdated";
  const { sources } = await firstEvent(client, "subscribeServerConfig", payload, type);
  expect(sources).toHaveLength(1);
  return sources[0];
}

async function refreshHub(client: Client) {
  await rpc(client, "server.refreshProviders", { limitsOnly: true });
  return readHub(client);
}

const redeem = (client: Client, creditId: string) =>
  rpc(client, "provider.consumeResetCredit", { sourceId: "hub", accountId: hubAccount, creditId });

const reading = (usedPercent: number, credits: object) =>
  expect.objectContaining({
    id: hubAccount,
    models: ["suite-model"],
    usageLimits: expect.objectContaining({
      windows: [expect.objectContaining({ usedPercent })],
      resetCredits: expect.objectContaining(credits),
    }),
  });

/** Reads usage and spends one credit through whichever reader serves the hub. */
async function useHub(client: Client, creditId: string) {
  app.hub.grant(creditId);
  const redeemed = [...app.hub.redeemed];
  expect((await refreshHub(client)).accounts).toEqual([
    reading(40, { availableCount: 1, nextCreditId: creditId }),
  ]);
  const requests = app.hub.take();
  expect(await redeem(client, creditId)).toEqual({ outcome: "reset" });
  expect(app.hub.redeemed).toEqual([...redeemed, creditId]);
  const reset = app.hub.take();
  expect(reset).toContain("/v0/management/reset-quota");
  expect((await readHub(client)).accounts).toEqual([reading(0, { availableCount: 0 })]);
  return [...requests, ...reset, ...app.hub.take()];
}

// A release built for another plugin API or Effect version cannot start here, so it cannot be upgraded.
const loads =
  candidate.effectVersion === previous.effectVersion &&
  candidate.hostApiVersion === previous.hostApiVersion;

test.skipIf(!loads)("CPA keeps its account and hub through its installed lifecycle", async () => {
  const { boot, hub, offer, plugins, state } = app;
  let saved: Awaited<ReturnType<typeof read>>["saved"];

  // CPA 3.0 leaves the hub to the host. Use that result as the baseline for disable and uninstall.
  let hostReadsHub: boolean | undefined;
  const withoutReader = async (client: Client, creditId: string) => {
    hub.take();
    const source = await refreshHub(client);
    hostReadsHub ??= !source.error;
    if (hostReadsHub) {
      expect(source.error).toBeUndefined();
      return useHub(client, creditId);
    }
    const guidance = "Install or enable a CLIProxyAPI usage plugin and restart T3 Code.";
    expect(source).toMatchObject({ accounts: [], error: guidance });
    await expect(redeem(client, creditId)).rejects.toThrow(guidance);
    expect(hub.take()).toEqual([]);
  };

  const expectWorking = async (client: Client, releaseId: string, creditId: string) => {
    const now = await read(client);
    expect(now.plugin).toMatchObject({
      releaseId,
      available: true,
      preparationPresets: [{ choices: [{ id: "office", label: "office" }] }],
    });
    expect(now.saved).toEqual(saved);
    expect(now.account.preparationCatalog).toEqual({ selection, endpoint: 1, modelCount: 1 });
    expect(now.account.models).toContainEqual(expect.objectContaining({ slug: "suite-model" }));
    if (releaseId === previous.releaseId) await withoutReader(client, creditId);
    else await useHub(client, creditId);
  };

  offer(previous);
  await plugins("get", pluginId);
  // CPA imports this file once, so later starts must use what T3 Code saved.
  const profiles = join(state, "cpa/profiles.json");
  await fs.mkdir(join(state, "cpa"));
  await fs.writeFile(
    profiles,
    JSON.stringify({ profiles: { office: { addresses: [hub.url], apiKey: accountKey } } }),
    { mode: 0o600 },
  );
  await boot(async (client) => {
    await rpc(client, "server.updateSettings", {
      patch: {
        providerInstances: {
          proxy: {
            driver: "codex",
            displayName: "Suite proxy",
            enabled: true,
            config: { binaryPath: "/usr/bin/false", setupMode: "existing" },
            environment: [
              { name: "T3CODE_PROVIDER_PREPARATION", value: selection, sensitive: false },
            ],
          },
        },
        usageLimitSources: { hub: { kind: "cliproxy", url: hub.url, managementKey, enabled: true } },
      },
    });
    ({ saved } = await read(client));
    expect(saved.account.environment).toContainEqual(expect.objectContaining({ value: selection }));
    expect(saved.hub).toMatchObject({ kind: "cliproxy", url: hub.url, enabled: true });
  });
  await fs.rm(profiles);
  await boot((client) => expectWorking(client, previous.releaseId, "before-upgrade"));

  offer();
  await plugins("get", pluginId);
  await boot((client) => expectWorking(client, candidate.releaseId, "upgraded"));

  // Rollback restores the selection before the last change, so a second one returns to the upgrade.
  await plugins("rollback");
  await boot((client) => expectWorking(client, previous.releaseId, "rolled-back"));
  await plugins("rollback");

  await plugins("disable", pluginId);
  hub.grant("disabled");
  hub.take();
  await boot(async (client) => {
    const now = await read(client);
    expect(now.plugin).toMatchObject({ releaseId: candidate.releaseId, available: false });
    expect(now.saved).toEqual(saved);
    expect(now.account.availability).toBe("unavailable");
    if (hostReadsHub) {
      expect(await useHub(client, "disabled")).not.toContain("/v1/models");
      return;
    }
    const source = await refreshHub(client);
    expect(source).toMatchObject({ accounts: [], error: expect.stringContaining(pluginId) });
    await expect(redeem(client, "disabled")).rejects.toThrow(pluginId);
    expect(hub.redeemed).not.toContain("disabled");
  });
  if (!hostReadsHub) expect(hub.take()).toEqual([]);

  await plugins("enable", pluginId);
  await boot((client) => expectWorking(client, candidate.releaseId, "enabled"));

  await plugins("uninstall", pluginId);
  await expect(plugins("rollback")).rejects.toThrow("No previous provider installation to restore.");
  hub.take();
  await boot(async (client) => {
    const now = await read(client);
    expect(now.plugin).toBeUndefined();
    expect(now.saved).toEqual(saved);
    expect(now.account.availability).toBe("unavailable");
    // The account must not reach its server without the plugin that chose it.
    expect(hub.requests).not.toContain("/v1/models");
    await withoutReader(client, "removed");
  });
});
