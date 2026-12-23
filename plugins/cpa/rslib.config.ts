import { definePlugin, providerVersions } from '../../rslib.shared.ts';
import { release } from './src/release.ts';

export default definePlugin('provider.json', { ...release, ...providerVersions }, [
  { name: 'scriptedalchemy_cpa_web', exposes: { './preparation': './src/client.ts' } },
  {
    name: 'scriptedalchemy_cpa_node',
    target: 'node',
    host: 'provider',
    exposes: { './preparation': './src/server.ts' },
  },
]);
