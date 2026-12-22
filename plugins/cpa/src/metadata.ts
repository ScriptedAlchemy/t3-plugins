import { ProviderDriverKind } from '@t3tools/contracts';
import type { ProviderPreparationDeclaration } from '@t3tools/plugin-api/provider-preparation';

export const identity = {
  pluginId: 'scriptedalchemy/cpa',
  releaseId: 'cpa-v3.0.0',
  hostApiVersion: '1',
} as const;

export const codexKey = 'T3_CLI_PROXY_API_KEY';
export const codexOverrides = {
  OPENAI_API_KEY: '',
  CODEX_API_KEY: '',
  OPENAI_BASE_URL: '',
  ACCESS_TOKEN: '',
  T3CODE_CODEX_LAUNCH_ARGS: '',
};
export const claudeOverrides = {
  T3CODE_CLAUDE_PIN_ROUTE: '1',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_CUSTOM_HEADERS: '',
  CLAUDE_CODE_OAUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '0',
  CLAUDE_CODE_USE_VERTEX: '0',
  CLAUDE_CODE_USE_FOUNDRY: '0',
};

export const declaration = {
  localId: 'route',
  version: '2',
  order: 100,
  optIn: true,
  presets: true,
  settings: [
    {
      type: 'list',
      key: 'servers',
      label: 'Servers',
      description:
        'Try addresses in order. All addresses must be trusted to receive your key. Changes apply when the account has no active sessions.',
      displayNameField: 'name',
      testable: true,
      fields: [
        { type: 'text', key: 'name', label: 'Server name', required: true },
        {
          type: 'text',
          key: 'addresses',
          multiline: true,
          description: 'Enter up to four URLs, one per line, in the order to try them.',
          label: 'Server URLs',
          placeholder: 'http://127.0.0.1:8317',
          required: true,
        },
        { type: 'secret', key: 'apiKey', label: 'API key', required: true },
        {
          type: 'boolean',
          key: 'allowInsecureHttp',
          label: 'Allow unencrypted HTTP outside this machine',
          description: 'Anyone on the network path could read your key and messages.',
        },
      ],
    },
  ],
  driverKinds: [ProviderDriverKind.make('codex'), ProviderDriverKind.make('claudeAgent')],
  configFields: ['setupMode', 'launchArgs', 'customModels'],
  environmentNames: [
    codexKey,
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
    ...Object.keys(codexOverrides),
    ...Object.keys(claudeOverrides),
  ],
} as const satisfies ProviderPreparationDeclaration;
