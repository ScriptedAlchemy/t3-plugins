import {
  ProviderPreparationDeclaration,
  ProviderPreparationPatch,
  type ProviderPreparationRequest,
} from 't3_api/provider-preparation';
import type { ServerProviderPlugin } from 't3_api/server';
import type { ProviderHost } from 't3_api/provider-host';
import { tokenizeCliArgs } from 't3_api/cli-args';
import { homedir } from 'node:os';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as FileSystem from 'effect/FileSystem';
import type * as Path from 'effect/Path';
import { claudeOverrides, codexKey, codexOverrides, declaration, identity } from './metadata.ts';
import { cliproxyUsageLimitSource } from './usage.ts';
import { readProfile, probeCatalog, listPresets, configuredProfile, settingsHooks } from './profiles.ts';

const validPatch = Schema.is(ProviderPreparationPatch);
const quote = (arg: string) => '"' + arg.replace(/["\\$`]/gu, '\\$&') + '"';

function codexArgs(args: readonly string[], address: string) {
  const endpoint = JSON.stringify(address + '/v1');
  const catalog = JSON.stringify(address + '/v1/models');
  const route = [
    '-c',
    'model_provider="t3_cli_proxy"',
    '-c',
    'model_providers.t3_cli_proxy={name="CLI proxy",base_url=' +
      endpoint +
      ',wire_api="responses",supports_websockets=false,requires_openai_auth=false,env_key="' +
      codexKey +
      '",model_catalog_url=' +
      catalog +
      '}',
  ];
  const separator = args.indexOf('--');
  const at = separator === -1 ? args.length : separator;
  return [...args.slice(0, at), ...route, ...args.slice(at)].map(quote).join(' ');
}

const prepare = Effect.fn('CPA.prepare')(function* (request: ProviderPreparationRequest) {
  if (!Object.hasOwn(ProviderPreparationDeclaration.fields, 'presets'))
    return yield* Effect.fail('This host cannot enforce provider opt-in.');
  const { config, environment, driverKind } = request;
  const codex = driverKind === 'codex';
  if ((!codex && driverKind !== 'claudeAgent') || (codex && config.setupMode === 'managed'))
    return yield* Effect.fail('Choose an unmanaged Codex or Claude Code instance.');
  const name = request.presetId;
  if (!name) return yield* Effect.fail('Choose a CPA profile.');
  const savedArgs = typeof config.launchArgs === 'string' ? config.launchArgs : '';
  const override = codex && environment.find((item) => item.name === 'T3CODE_CODEX_LAUNCH_ARGS');
  const args = tokenizeCliArgs((override && override.value.trim()) || savedArgs);
  if (
    args.some((arg) =>
      codex
        ? /^-p|^--(?:oss|local-provider|profile)(?:=|$)|model_providers?\s*[.=]/u.test(arg)
        : /^--settings(?:=|$)/u.test(arg),
    )
  )
    return yield* Effect.fail('Remove conflicting launch settings.');
  // Codex refuses a home that does not exist, and a CPA account never runs the login that creates it.
  if (codex && typeof config.homePath === 'string' && config.homePath.trim()) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs
      .makeDirectory(config.homePath.trim().replace(/^~(?=$|[/\\])/u, homedir()), { recursive: true })
      .pipe(Effect.mapError(() => 'The Codex home folder could not be created.'));
  }
  const profile = yield* request.settings ? configuredProfile(request.settings) : readProfile(name);
  // A catalog can fit the HTTP limit yet exceed the host's launch budget.
  // Try the next configured address only during discovery, never for generation.
  for (const [index, address] of profile.addresses.entries()) {
    const catalog = yield* probeCatalog(address, profile.apiKey);
    if (!catalog) continue;
    const { models, displayNames } = catalog;
    const variables = codex
      ? { ...codexOverrides, [codexKey]: profile.apiKey }
      : { ...claudeOverrides, ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: profile.apiKey };
    const idsOnly = {
      config: { customModels: models, ...(codex ? { launchArgs: codexArgs(args, address) } : {}) },
      environment: Object.entries(variables).map(([name, value]) => ({
        name,
        value,
        sensitive: name === codexKey || name === 'ANTHROPIC_AUTH_TOKEN',
      })),
      catalog: { endpoint: index + 1, models },
      continuationKey: identity.releaseId + '/' + name,
    };
    if (displayNames.length) {
      const labeled = { ...idsOnly, catalog: { ...idsOnly.catalog, displayNames } };
      if (validPatch(labeled)) return labeled;
    }
    if (validPatch(idsOnly)) return idsOnly;
  }
  return yield* Effect.fail('No CPA endpoint returned a usable model list.');
});

export const providerPlugin = {
  ...identity,
  target: 'node',
  providers: [],
  usageLimitSources: [cliproxyUsageLimitSource],
  preparations: [{ declaration, prepare, listPresets, settings: settingsHooks }],
} satisfies ServerProviderPlugin<ProviderHost | FileSystem.FileSystem | Path.Path>;
