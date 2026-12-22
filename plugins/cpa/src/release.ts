import { providerHostCompatibility } from '@t3tools/plugin-api/sharing';
import type { ProviderPluginRelease } from '@t3tools/plugin-api/release';
import { identity, declaration } from './metadata.ts';

export const release = {
  format: 2,
  ...identity,
  effectVersion: providerHostCompatibility.effectVersion,
  providers: [],
  preparations: [declaration],
  artifacts: {
    node: { entry: 'node/mf-manifest.json', expose: './preparation' },
    web: { entry: 'web/mf-manifest.json', expose: './preparation' },
  },
} satisfies ProviderPluginRelease;
