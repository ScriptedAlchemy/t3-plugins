import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { validateProviderPluginIdentity } from '@t3tools/plugin-api/release';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as client from '../src/client.ts';
import { installedRemote } from './installedRemote.mjs';

const t3 = process.env.T3_ROOT;

test(
  'the installed Node remote loads through the provider catalog without taking ownership of a driver',
  { skip: !t3, timeout: 60000 },
  async (t) => {
    const { release, catalog, readWebManifest, scratch, reload } = await installedRemote(
      t,
      process.env.CPA_TEST_DISTRIBUTION,
      async (scratch) => {
        await mkdir(join(scratch, 'cpa'));
        await writeFile(
          join(scratch, 'cpa/profiles.json'),
          JSON.stringify({
            profiles: {
              office: {
                addresses: ['https://private.example', 'https://standby.example'],
                apiKey: 'fixture-key',
                orders: { backup: [2, 1] },
              },
            },
          }),
          { mode: 0o600 },
        );
      },
    );
    validateProviderPluginIdentity(client, release, 'web');
    const { decodePreparationOptions } = await import(
      pathToFileURL(resolve(t3, 'apps/web/src/federation/clientDefinition.ts'))
    );
    const options = decodePreparationOptions(client.providerPlugin.preparations, {
      onExcessProperty: 'error',
    });
    assert.equal(options[0].environmentFields, undefined);
    assert.ok(options[0].emptyDescription);
    assert.equal(release.preparations[0].presets, true);
    assert.equal(release.preparations[0].optIn, true);
    assert.equal(client.providerPlugin.preparations[0].localId, release.preparations[0].localId);
    const manifest = await readWebManifest();
    assert.ok(manifest.exposes.some((item) => item.path === release.artifacts.web.expose));
    const plugin = catalog.providerPlugins.find((plugin) => plugin.pluginId === release.pluginId);
    assert.deepEqual(plugin.preparationPresets[0].choices, [
      { id: 'office', label: 'office' },
      { id: 'backup', label: 'backup' },
    ]);
    assert.doesNotMatch(
      JSON.stringify(catalog.providerPlugins),
      /fixture-key|private.example|standby.example/,
    );
    const saved = catalog.preparedInputs.pluginSettings.get(release.pluginId).read();
    assert.deepEqual(saved.lists.servers[1].values.apiKey, { saved: true });
    assert.equal(saved.lists.servers[1].values.addresses, 'https://standby.example\nhttps://private.example');
    assert.doesNotMatch(JSON.stringify(saved), /fixture-key/);
    await writeFile(join(scratch, 'cpa/profiles.json'), '{"profiles":{}}');
    const restarted = await reload();
    assert.deepEqual(restarted.preparedInputs.pluginSettings.get(release.pluginId).read(), saved);
    assert.equal(plugin.available, true);
    assert.ok(catalog.owners.every((owner) => owner.pluginId === 't3/builtin'));
    for (const kind of ['codex', 'claudeAgent']) {
      const drivers = catalog.drivers.filter((driver) => driver.driverKind === kind);
      assert.equal(drivers.length, 1);
      const [driver] = drivers;
      for (const value of [
        release.pluginId,
        release.pluginId + '#missing',
        release.pluginId + '#office#backup',
      ]) {
        const error = await Effect.runPromise(
          driver
            .create({
              instanceId: 'unavailable-profile',
              enabled: false,
              config: Schema.decodeSync(driver.configSchema)({}),
              environment: [{ name: 'T3CODE_PROVIDER_PREPARATION', value, sensitive: false }],
            })
            .pipe(Effect.flip, Effect.scoped, Effect.provide([NodeServices.layer, NodeCrypto.layer])),
        );
        assert.equal(error._tag, 'ProviderDriverError');
        assert.equal(error.instanceId, 'unavailable-profile');
        assert.equal(error.driver, kind);
      }
    }
  },
);
