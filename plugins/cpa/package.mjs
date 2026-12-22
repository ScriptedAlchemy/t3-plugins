import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { readArtifactSelection } from '@t3tools/plugin-api/artifact-selection';
import { decodeProviderPluginSelection } from '@t3tools/plugin-api/release';
import * as Effect from 'effect/Effect';

const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

// Compose with any installed T3 selection in a fresh directory. A base store
// is copied before taking leases, so a running installation is never touched.
export async function packageRemote(checkout, destination, base) {
  const stage = await import(pathToFileURL(resolve(checkout, 'scripts/lib/plugin-artifact-staging.ts')));
  const release = await json(join(import.meta.dirname, 'dist/release.json'));
  const scratch = await mkdtemp(join(tmpdir(), 't3-cpa-'));
  const store = join(scratch, 'store');
  const files = join(scratch, 'files');
  const { platform, arch } = process;
  try {
    let environment = {};
    let existing = [];
    if (base) {
      await cp(resolve(base, 'plugin-artifacts'), store, {
        recursive: true,
        filter: (path) => !path.endsWith('/leases'),
      });
      environment = await Effect.runPromise(
        readArtifactSelection(store).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
      );
      existing = (await json(join(store, 'lock.json'))).plugins;
      if (!Object.keys(environment).length || existing.some((entry) => entry.pluginId === release.pluginId))
        throw new Error('Use a base with an installed selection and no prior CPA release.');
    }
    for (const target of ['node', 'web']) {
      await cp(join(import.meta.dirname, 'dist', target), join(files, target), {
        recursive: true,
        filter: (path) => !path.endsWith('mf-stats.json'),
      });
    }
    const prepared = await stage.preparePluginArtifacts({
      release,
      store,
      files,
      platforms: [platform],
      architectures: [arch],
      targets: { node: 'node/mf-manifest.json', web: 'web/mf-manifest.json' },
    });
    const plugins = JSON.parse(environment.T3CODE_PROVIDER_PLUGINS || '{"plugins":[]}').plugins;
    const selection = decodeProviderPluginSelection({
      format: 1,
      plugins: [...plugins, { enabled: true, release: prepared.release }],
    });
    const combined = {
      ...environment,
      T3CODE_PROVIDER_PLUGINS: JSON.stringify(selection),
      T3CODE_PLUGIN_ARTIFACT_STORE: store,
      T3CODE_PLUGIN_ARTIFACT_LOCK: JSON.stringify({
        format: 1,
        plugins: [...existing, ...prepared.lock.plugins],
      }),
    };
    await mkdir(destination);
    await stage.stageInstalledPluginWebArtifacts(join(destination, 'public'), combined, platform, arch);
    await stage.stageInstalledPluginStore(join(destination, 'plugin-artifacts'), combined, platform, arch);
    return json(join(destination, 'plugin-artifacts/lock.json'));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [checkout, output, base] = process.argv.slice(2);
  if (!checkout || !output)
    throw new Error('Usage: node package.mjs <t3-root> <new-directory> [base-distribution]');
  console.log(JSON.stringify(await packageRemote(checkout, resolve(output), base)));
}
