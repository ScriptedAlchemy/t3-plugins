import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

const pluginId = 'scriptedalchemy/cpa';
const platform = [NodeServices.layer, NodeCrypto.layer];

export const serverModule = (name) =>
  import(pathToFileURL(resolve(process.env.T3_ROOT, 'apps/server/src', name + '.ts')));

async function remoteSelection(t) {
  const { fetchRemoteRelease } = await serverModule('plugins/remoteProviderRelease');
  const server = createServer(async (request, response) => {
    const path = request.url;
    if (
      request.method !== 'GET' ||
      (path !== '/provider.json' && !/^\/(node|web)\/[\w.-]+\.(js|json)$/.test(path))
    ) {
      response.writeHead(404).end();
      return;
    }
    try {
      const bytes = await readFile(join(import.meta.dirname, '../dist', path));
      const type = path.endsWith('.json') ? 'application/json' : 'text/javascript';
      response.writeHead(200, { 'content-type': type }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { release } = await Effect.runPromise(fetchRemoteRelease(origin + '/provider.json'));
  for (const { entry } of Object.values(release.artifacts)) assert.equal(new URL(entry).origin, origin);
  return {
    selection: { format: 1, plugins: [{ enabled: true, release }] },
    readWebManifest: async (release) => {
      const response = await fetch(release.artifacts.web.entry, { redirect: 'error' });
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}

async function legacySelection(distribution, scratch) {
  const [{ readArtifactSelection }, { layerFromLock }] = await Promise.all([
    import('@t3tools/plugin-api/artifact-selection'),
    serverModule('plugins/ArtifactStore'),
  ]);
  const store = join(distribution, 'plugin-artifacts');
  const lock = JSON.parse(await readFile(join(store, 'lock.json'), 'utf8'));
  const env = await Effect.runPromise(readArtifactSelection(store).pipe(Effect.provide(platform)));
  return {
    selection: JSON.parse(env.T3CODE_PROVIDER_PLUGINS),
    readWebManifest: async (release) =>
      JSON.parse(await readFile(join(distribution, 'public', release.artifacts.web.entry), 'utf8')),
    layer: layerFromLock(join(scratch, 'installed'), lock, store),
    env,
    store,
  };
}

export async function installedRemote(t, distribution, setup) {
  const scratch = await mkdtemp(join(tmpdir(), 'cpa-package-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await setup?.(scratch);
  const { selection, readWebManifest, layer, env, store } = distribution
    ? await legacySelection(distribution, scratch)
    : await remoteSelection(t);
  const selected = selection.plugins.find(({ release }) => release.pluginId === pluginId);
  assert.ok(selected?.enabled);
  const [{ loadProviderPlugins }, { loadNodePluginArtifact }, { providerNodeShares }] = await Promise.all(
    ['plugins/providerPlugins', 'plugins/nodeArtifact', 'plugins/providerShares'].map(serverModule),
  );
  let providerPlugin;
  const load = Effect.gen(function* () {
    return yield* loadProviderPlugins(
      selection,
      async (release) => {
        const remote = await loadNodePluginArtifact(
          {
            pluginId: release.pluginId,
            releaseId: release.releaseId,
            artifact: release.artifacts.node,
          },
          providerNodeShares,
        );
        if (release.pluginId === pluginId) providerPlugin = remote.providerPlugin;
        return remote;
      },
      [],
      { stateDir: scratch, fs: yield* FileSystem.FileSystem, path: yield* Path.Path },
    );
  });
  const { layerTest } = await serverModule('config');
  const reload = () =>
    Effect.runPromise(
      (layer ? load.pipe(Effect.provide(layer)) : load).pipe(
        Effect.provide(layerTest(scratch, scratch)),
        Effect.provide(platform),
      ),
    );
  const catalog = await reload();
  assert.ok(catalog.providerPlugins.some((plugin) => plugin.pluginId === pluginId && plugin.available));
  const { release } = selected;
  return {
    catalog,
    reload,
    release,
    readWebManifest: () => readWebManifest(release),
    providerPlugin,
    env,
    store,
    scratch,
  };
}
