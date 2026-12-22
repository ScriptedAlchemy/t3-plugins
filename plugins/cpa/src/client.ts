import type { ClientProviderPlugin } from '@t3tools/plugin-api/client';
import { identity } from './metadata.ts';

export const providerPlugin = {
  ...identity,
  target: 'web',
  providers: [],
  preparations: [
    {
      localId: 'route',
      label: 'CLIProxyAPI',
      description:
        'Proxy charges may apply. Use unmanaged Codex or Claude Code. To retry, disable and re-enable this instance.',
      emptyDescription:
        'Ask the server operator to configure cpa/profiles.json and restart T3 to load the profiles.',
    },
  ],
} satisfies ClientProviderPlugin;
