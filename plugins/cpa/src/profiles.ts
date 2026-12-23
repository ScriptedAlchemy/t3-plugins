import type {
  ProviderPreparationSettings,
  ProviderPreparationSettingsHooks,
} from '@t3tools/plugin-api/provider-preparation';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import { ProviderHost } from '@t3tools/provider-core/server/ProviderHost';

type Profile = { addresses: string[]; apiKey: string };
type Catalog = { models: [string, ...string[]]; displayNames: [string, string][] };

class InsecureAddress extends Error {}
const isLoopback = (url: URL) => ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);

function origin(value: unknown, allowInsecure: boolean): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https?:\/\/[^/?#@\\\s]+(?:\/v1)?\/?$/iu.test(value)
  )
    throw new Error('Invalid endpoint');
  const url = new URL(value);
  if (url.protocol === 'http:' && !isLoopback(url) && !allowInsecure) {
    throw new InsecureAddress();
  }
  return url.origin;
}

function decodeProfiles(json: string) {
  const { profiles } = JSON.parse(json);
  const choices = new Map<string, Profile>();
  function add(id: string, addresses: string[], apiKey: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(id) || choices.has(id) || choices.size >= 64)
      throw new Error('Invalid or duplicate profile name');
    choices.set(id, { addresses, apiKey });
  }
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles))
    throw new Error('Invalid profiles');
  for (const name of Object.keys(profiles)) {
    const { addresses, apiKey, allowInsecureHttp, orders = {} } = profiles[name];
    if (
      !Array.isArray(addresses) ||
      addresses.length < 1 ||
      addresses.length > 4 ||
      typeof apiKey !== 'string' ||
      !/^[\x21-\x7e]{1,4096}$/u.test(apiKey) ||
      !orders ||
      typeof orders !== 'object' ||
      Array.isArray(orders)
    )
      throw new Error('Invalid profile');
    const allowed = addresses.map((value) => origin(value, allowInsecureHttp === true));
    if (new Set(allowed).size !== allowed.length) throw new Error('Duplicate endpoint');
    add(name, allowed, apiKey);
    for (const [id, order] of Object.entries(orders)) {
      if (
        !Array.isArray(order) ||
        !order.length ||
        order.length > allowed.length ||
        new Set(order).size !== order.length ||
        !order.every((index) => Number.isInteger(index) && index >= 1 && index <= allowed.length)
      )
        throw new Error('Invalid order');
      add(
        id,
        order.map((index) => allowed[index - 1]!),
        apiKey,
      );
    }
  }
  return choices;
}

const readProfiles = Effect.fn('CPA.readProfiles')(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, 'cpa', 'profiles.json');
  const info = yield* fs.stat(file);
  if (
    info.type !== 'File' ||
    info.size > 65536n ||
    (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
  )
    return yield* Effect.fail('Invalid CPA profile file.');
  const json = yield* fs.readFileString(file);
  return yield* Effect.try({
    try: () => decodeProfiles(json),
    catch: () => 'Invalid or missing CPA profile.',
  });
});

export const listPresets = Effect.fn('CPA.listPresets')(function* ({ stateDir }: { stateDir: string }) {
  const profiles = yield* readProfiles(stateDir).pipe(Effect.mapError(() => 'Cannot read CPA profiles.'));
  return Array.from(profiles.keys(), (id) => ({ id, label: id }));
});

export const readProfile = Effect.fn('CPA.readProfile')(function* (name: string) {
  const { paths } = yield* ProviderHost;
  const profiles = yield* readProfiles(paths.stateDir).pipe(
    Effect.mapError(() => 'Cannot read CPA profiles.'),
  );
  const profile = profiles.get(name);
  if (!profile) return yield* Effect.fail('Unknown CPA profile.');
  return profile;
});

function isCatalogText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    !/\p{Cc}/u.test(value)
  );
}

class CatalogError extends Error {}

async function catalog(address: string, apiKey: string, signal: AbortSignal): Promise<Catalog> {
  const response = await fetch(address + '/v1/models', {
    redirect: 'error',
    signal,
    headers: { Authorization: 'Bearer ' + apiKey },
  }).catch(() => {
    throw new CatalogError('The server did not answer.');
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new CatalogError(
      response.status === 401 || response.status === 403
        ? 'The server answered but refused the key.'
        : 'The server answered but did not return a model list.',
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1024 * 1024) throw new Error('Oversized catalog');
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  const { data } = JSON.parse(text + decoder.decode());
  if (!Array.isArray(data)) throw new Error('Invalid catalog');
  const ids = new Set<string>();
  const displayNames = new Map<string, string>();
  for (const entry of data) {
    const id = entry?.id;
    if (!isCatalogText(id) || id.includes(apiKey)) continue;
    ids.add(id);
    const name = typeof entry.display_name === 'string' ? entry.display_name.trim() : '';
    if (isCatalogText(name) && !name.includes(apiKey) && name !== id && !displayNames.has(id))
      displayNames.set(id, name);
  }
  const [first, ...rest] = ids;
  if (!first) throw new CatalogError('The server accepted the key but lists no models.');
  return { models: [first, ...rest], displayNames: [...displayNames] };
}

function probe(address: string, apiKey: string) {
  return Effect.tryPromise({
    try: (signal) => catalog(address, apiKey, signal),
    catch: (error) =>
      error instanceof CatalogError ? error.message : 'The server did not return a valid model list.',
  }).pipe(
    Effect.timeout('1500 millis'),
    Effect.catch((error) => Effect.succeed(typeof error === 'string' ? error : 'The server did not answer.')),
  );
}

export function probeCatalog(address: string, apiKey: string) {
  return probe(address, apiKey).pipe(
    Effect.map((result) => (typeof result === 'string' ? undefined : result)),
  );
}

const importRows = Effect.fn('CPA.importRows')(
  function* (stateDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(path.join(stateDir, 'cpa', 'profiles.json')))) return [];
    const profiles = yield* readProfiles(stateDir);
    return Array.from(profiles, ([id, { addresses, apiKey }]) => ({
      id,
      values: {
        name: id,
        addresses: addresses.join('\n'),
        apiKey,
        allowInsecureHttp: addresses.some(
          (address) => address.startsWith('http:') && !isLoopback(new URL(address)),
        ),
      },
    }));
  },
  Effect.mapError(
    () => 'T3 could not read cpa/profiles.json, so add your server here. The file must be valid and private to its owner.',
  ),
);

function parseServer({ row }: ProviderPreparationSettings): Profile | string {
  if (!row || typeof row.addresses !== 'string') return 'Enter a server address.';
  const urls = row.addresses
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!urls.length || urls.length > 4) return 'Enter one to four server addresses.';
  const addresses = [];
  for (const value of urls) {
    try {
      addresses.push(origin(value, row.allowInsecureHttp === true));
    } catch (error) {
      return error instanceof InsecureAddress
        ? 'Confirm that this server may receive the key over unencrypted HTTP.'
        : 'Invalid address. Enter an HTTP or HTTPS origin, optionally ending in /v1.';
    }
  }
  if (new Set(addresses).size !== addresses.length) return 'Remove duplicate server addresses.';
  if (typeof row.apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/u.test(row.apiKey))
    return 'Enter a valid API key.';
  return { addresses, apiKey: row.apiKey };
}

export const configuredProfile = Effect.fn('CPA.configuredProfile')(function* (
  settings: ProviderPreparationSettings,
) {
  const profile = parseServer(settings);
  if (typeof profile === 'string') return yield* Effect.fail(profile);
  return profile;
});

export const settingsHooks = {
  importRows,
  importNotice: 'Imported cpa/profiles.json. Manage servers here now. Changes to that file are ignored.',
  validate(settings) {
    const result = parseServer(settings);
    return typeof result === 'string' ? result : undefined;
  },
  test: Effect.fn('CPA.test')(function* (settings: ProviderPreparationSettings) {
    const profile = yield* configuredProfile(settings);
    let message = 'The server did not answer.';
    for (const [index, address] of profile.addresses.entries()) {
      const result = yield* probe(address, profile.apiKey);
      if (typeof result === 'string') {
        message = result;
        continue;
      }
      const count = result.models.length;
      return {
        ok: true,
        message: `Server ${index + 1} answered and accepted the key. It lists ${count} model${count === 1 ? '' : 's'}.`,
      };
    }
    return { ok: false, message };
  }),
} satisfies ProviderPreparationSettingsHooks;
