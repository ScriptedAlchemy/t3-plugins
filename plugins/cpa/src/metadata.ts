import { ProviderDriverKind } from '@t3tools/contracts';
import type { ProviderPreparationDeclaration } from '@t3tools/plugin-api/provider-preparation';

export const identity = {
  pluginId: 'scriptedalchemy/cpa',
  releaseId: 'cpa-v2.1.0',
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
  version: '1',
  order: 100,
  optIn: true,
  presets: true,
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
