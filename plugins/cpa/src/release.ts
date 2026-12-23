import type { ProviderPluginRelease } from 't3_api/release';
import { identity, declaration } from './metadata.ts';

export const release = {
  format: 2,
  ...identity,
  providers: [],
  usageLimitSources: ['cliproxy'],
  preparations: [declaration],
  artifacts: {
    node: { entry: 'node/mf-manifest.json', expose: './preparation' },
    web: { entry: 'web/mf-manifest.json', expose: './preparation' },
  },
} satisfies Omit<ProviderPluginRelease, 'effectVersion'>;
