import { existsSync } from 'node:fs';
import { mkdir, realpath, symlink, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = import.meta.dirname;
const checkout = process.argv[2] ?? process.env.T3_ROOT;
if (!checkout) throw new Error('Supply the path to an installed T3 checkout.');
const t3 = resolve(checkout);
const buildDeps = existsSync(join(t3, 'examples/provider-fixture/package.json'))
  ? 'examples/provider-fixture'
  : 'packages/provider-fixture';
// Use the same packages as the consuming host. Never install a second copy of Effect.
for (const name of [
  '@t3tools/contracts',
  '@t3tools/plugin-api',
  '@t3tools/provider-core',
  '@t3tools/shared',
  '@module-federation/rsbuild-plugin',
  '@rslib/core',
  'effect',
  '@types/node',
  '@effect/platform-node',
]) {
  const target = await realpath(
    name.startsWith('@t3tools/')
      ? join(t3, 'packages', name.split('/')[1])
      : join(t3, name === '@effect/platform-node' ? 'apps/server' : buildDeps, 'node_modules', name),
  );
  const link = join(root, 'node_modules', name);
  await mkdir(dirname(link), { recursive: true });
  try {
    await symlink(target, link, 'dir');
  } catch (error) {
    if (error.code !== 'EEXIST' || (await realpath(link)) !== target) throw error;
  }
}
if (process.argv.includes('--prepare')) process.exit(0);
const { createRslib } = await import('@rslib/core');
const { pluginModuleFederation } = await import('@module-federation/rsbuild-plugin');
const { providerShareConfig } = await import('@t3tools/plugin-api/sharing');
const { release } = await import('./src/release.ts');
const { decodeProviderPluginSelection } = await import('@t3tools/plugin-api/release');
const decoded = decodeProviderPluginSelection({ format: 1, plugins: [{ enabled: true, release }] });
if (decoded.plugins[0].release.preparations[0].presets !== true)
  throw new Error('This host does not support provider preparation presets.');
for (const target of ['node', 'web']) {
  const node = target === 'node';
  const name = 'scriptedalchemy_cpa_' + target;
  const keys = ['@t3tools/contracts'];
  if (node)
    keys.push(
      '@t3tools/provider-core/server/ProviderHost',
      '@t3tools/plugin-api/provider-preparation',
      'effect/Effect',
      'effect/Schema',
      'effect/FileSystem',
      'effect/Path',
    );
  const shared = Object.fromEntries(
    keys.flatMap((key) => {
      const config = { ...providerShareConfig(key), shareKey: key, import: false };
      return [
        [key, config],
        [fileURLToPath(import.meta.resolve(key)), config],
      ];
    }),
  );
  const config = {
    source: { entry: {} },
    lib: [
      {
        format: 'mf',
        dts: false,
        output: { target, assetPrefix: 'auto', distPath: { root: 'dist/' + target }, autoExternal: false },
        // Path-derived module IDs change when this package moves relative to T3.
        tools: {
          rspack: {
            optimization: { moduleIds: 'natural', chunkIds: 'natural' },
            ...(node ? { externalsType: 'commonjs' } : {}),
          },
        },
      },
    ],
    plugins: [
      pluginModuleFederation(
        {
          name,
          filename: 'remoteEntry.js',
          dts: false,
          exposes: { './preparation': node ? './src/server.ts' : './src/client.ts' },
          shared,
        },
        node ? { target: 'node' } : undefined,
      ),
    ],
  };
  const builder = await createRslib({ cwd: root, config });
  await builder.build();
  const manifest = JSON.parse(await readFile(join(root, 'dist', target, 'mf-manifest.json'), 'utf8'));
  if (manifest.name !== name || !manifest.exposes.some((item) => item.path === './preparation'))
    throw new Error('Missing preparation export for ' + target);
}
const descriptor = JSON.stringify(release, null, 2) + '\n';
await writeFile(join(root, 'dist/provider.json'), descriptor);
await writeFile(join(root, 'dist/release.json'), descriptor);
