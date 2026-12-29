import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from '@rstest/core';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import { release } from '../src/release.ts';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ProviderHost } from 't3_api/provider-host';
import { ProviderPreparationPatch } from 't3_api/provider-preparation';
import { tokenizeCliArgs } from 't3_api/cli-args';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { providerPlugin } from '../src/server.ts';

const key = 'offline-sample';
const reply =
  (data: unknown): RequestListener =>
  (_req, res) => res.end(JSON.stringify({ data }));

async function endpoint(handler: RequestListener) {
  const hits: unknown[] = [];
  const server = createServer((req, res) => {
    hits.push([req.method, req.url, req.headers.authorization]);
    handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, hits };
}

async function profile(entries: object, mode = 0o600) {
  const stateDir = await mkdtemp(join(tmpdir(), 'cpa-route-'));
  onTestFinished(() => rm(stateDir, { recursive: true, force: true }));
  await mkdir(join(stateDir, 'cpa'));
  await writeFile(join(stateDir, 'cpa/profiles.json'), JSON.stringify({ profiles: entries }), { mode });
  if (mode !== 0o600) await chmod(join(stateDir, 'cpa/profiles.json'), mode);
  return (driverKind: string, config: Record<string, unknown> = {}, presetId = 'default') =>
    Effect.runPromise(
      providerPlugin.preparations[0]
        .prepare({ instanceId: 'example', driverKind, presetId, environment: [], config })
        .pipe(
          Effect.provideService(ProviderHost, { paths: { stateDir } }),
          Effect.provide(NodeServices.layer),
          Effect.map(Schema.decodeUnknownSync(ProviderPreparationPatch)),
        ),
    );
}

test('Codex probes in order, preserves quoted arguments and routes the catalog and exec to one origin', async () => {
  const denied = await endpoint((_, res) => res.writeHead(401).end());
  const good = await endpoint(
    reply([{ id: 'my/model' }, { id: 'my/model' }, null, { id: 'm'.repeat(256) }, { id: 'm'.repeat(257) }]),
  );
  const unused = await endpoint(reply([{ id: 'wrong' }]));
  const run = await profile({
    default: { addresses: [denied.url, good.url + '/v1/', unused.url], apiKey: key },
  });
  const result = await run('codex', { launchArgs: '--flag "two words" -- unused' });
  for (const server of [denied, good])
    assert.deepEqual(server.hits, [['GET', '/v1/models', 'Bearer ' + key]]);
  assert.deepEqual(unused.hits, []);
  assert.deepEqual(result.config.customModels, ['my/model', 'm'.repeat(256)]);
  assert.deepEqual(result.catalog, { endpoint: 2, models: ['my/model', 'm'.repeat(256)] });
  const args = tokenizeCliArgs(result.config.launchArgs);
  assert.deepEqual(args.slice(0, 2), ['--flag', 'two words']);
  assert.deepEqual(args.slice(-2), ['--', 'unused']);
  assert.deepEqual(args.slice(2, 5), ['-c', 'model_provider="t3_cli_proxy"', '-c']);
  assert.ok(args[5].includes('base_url="' + good.url + '/v1"'));
  assert.ok(args[5].includes('model_catalog_url="' + good.url + '/v1/models"'));
  assert.ok(!JSON.stringify(result.config).includes(key));
  assert.ok(!result.continuationKey.includes(key));
  assert.deepEqual(
    result.environment.filter((item) => item.sensitive),
    [{ name: 'T3_CLI_PROXY_API_KEY', value: key, sensitive: true }],
  );
});

test('Codex gets its configured home before the first launch', async () => {
  const server = await endpoint(reply([{ id: 'my/model' }]));
  const run = await profile({ default: { addresses: [server.url], apiKey: key } });
  const root = await mkdtemp(join(tmpdir(), 'cpa-home-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const homePath = join(root, 'nested', 'home');
  const patch = await run('codex', { homePath });
  assert.ok((await stat(homePath)).isDirectory());
  assert.equal(patch.config.homePath, undefined);
  await writeFile(join(homePath, 'config.toml'), 'model = "mine"');
  await run('codex', { homePath });
  assert.equal(await readFile(join(homePath, 'config.toml'), 'utf8'), 'model = "mine"');
});

test('display names never change the exact endpoint IDs or the driver configuration', async () => {
  const id = 'traex/gpt-6.2-sol';
  const label = 'GPT 6.2 Sol · TraeX · 1M';
  const server = await endpoint(
    reply([
      { id },
      { id, display_name: '  ' + label + '  ', context_length: 1000000 },
      { id, display_name: 'Conflicting duplicate' },
      { id: 'gpt-6.2-sol' },
      { id: 'claude-opus-5-5', display_name: 'claude-opus-5-5' },
      { id: 'blank', display_name: '   ' },
      { id: 'invalid', display_name: 1 },
      { id: 'control', display_name: 'invalid\nlabel' },
      { id: 'long', display_name: 'x'.repeat(257) },
      { id: ' invalid', display_name: 'Invalid ID' },
      { id: 'bad\u0085id', display_name: 'Invalid control character' },
    ]),
  );
  const run = await profile({ default: { addresses: [server.url], apiKey: key } });
  const models = [id, 'gpt-6.2-sol', 'claude-opus-5-5', 'blank', 'invalid', 'control', 'long'];
  for (const driver of ['codex', 'claudeAgent']) {
    const patch = await run(driver);
    assert.deepEqual(patch.catalog, { endpoint: 1, models, displayNames: [[id, label]] });
    assert.deepEqual(patch.config.customModels, models);
  }
});

test('optional labels cannot push a usable endpoint over the launch budget', async () => {
  const data = Array.from({ length: 300 }, (_, n) => ({ id: 'm' + n, display_name: 'x'.repeat(256) }));
  const first = await endpoint(reply(data));
  const backup = await endpoint(reply([{ id: 'other' }]));
  const run = await profile({ default: { addresses: [first.url, backup.url], apiKey: key } });
  const patch = await run('codex');
  assert.deepEqual(patch.catalog, { endpoint: 1, models: data.map(({ id }) => id) });
  assert.deepEqual(backup.hits, []);
});

test('Claude uses the selected server profile and ignores a redirect and an empty catalog', async () => {
  const unused = await endpoint(reply([{ id: 'wrong' }]));
  const redirect = await endpoint((_, res) =>
    res.writeHead(302, { location: unused.url + '/v1/models' }).end(),
  );
  const empty = await endpoint(reply([]));
  const good = await endpoint(reply([{ id: 'claude-test' }]));
  const run = await profile({
    default: { addresses: [unused.url], apiKey: key },
    office: { addresses: [redirect.url, empty.url, good.url], apiKey: key },
  });
  const patch = await run('claudeAgent', {}, 'office');
  const env = Object.fromEntries(patch.environment.map((row) => [row.name, row.value]));
  assert.equal(env.ANTHROPIC_BASE_URL, good.url);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, key);
  assert.equal(env.ANTHROPIC_API_KEY, '');
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '0');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, '');
  assert.deepEqual(patch.config.customModels, ['claude-test']);
  assert.deepEqual(unused.hits, []);
  assert.equal(redirect.hits.length, 1);
  assert.equal(empty.hits.length, 1);
});

test('invalid profiles and incompatible instances never probe an endpoint', async () => {
  const good = await endpoint(reply([{ id: 'ignored' }]));
  const run = await profile({
    default: { addresses: [good.url], apiKey: key },
  });
  for (const value of ['bad', 'blank', 'excessive', 'http', '../default', 'missing', 'constructor']) {
    await assert.rejects(run('codex', {}, value));
  }
  await assert.rejects(run('codex', { setupMode: 'managed' }));
  for (const launchArgs of [
    '-c model_provider=other',
    '-pother',
    '-cmodel_provider=other',
    '--config "model_provider = other"',
  ])
    await assert.rejects(run('codex', { launchArgs }));
  await assert.rejects(run('claudeAgent', { launchArgs: '--settings custom.json' }));
  await assert.rejects(run('unknown'));
  assert.deepEqual(good.hits, []);
});

test('unavailable catalogs fail without leaking response details or using a default route', async () => {
  const invalid = await endpoint((_, res) => res.end(key));
  const unavailable = await endpoint((_, res) => res.writeHead(503).end());
  const run = await profile({ default: { addresses: [invalid.url, unavailable.url], apiKey: key } });
  await assert.rejects(run('codex'), (error) => typeof error === 'string' && !error.includes(key));
  assert.equal(invalid.hits.length, 1);
  assert.equal(unavailable.hits.length, 1);
});

test('a preset can change the order or subset without accepting client destinations', async () => {
  const first = await endpoint(reply([{ id: 'first' }]));
  const second = await endpoint(reply([{ id: 'second' }]));
  const outside = await endpoint(reply([{ id: 'outside' }]));
  const run = await profile({
    default: { addresses: [first.url, second.url], apiKey: key, orders: { backup: [2, 1], only: [2] } },
  });
  await assert.rejects(run('claudeAgent', {}, first.url + ', ' + outside.url));
  assert.deepEqual(outside.hits, []);
  for (const preset of ['backup', 'only']) {
    const result = await run('claudeAgent', {}, preset);
    assert.deepEqual(result.catalog, { models: ['second'], endpoint: 1 });
  }
  assert.equal(second.hits.length, 2);
  assert.deepEqual(first.hits, []);
});

test('an invalid file never supplies an ambiguous or partial set of routes', async () => {
  const good = await endpoint(reply([{ id: 'unused' }]));
  for (const invalid of [
    { addresses: [good.url, good.url + '/unexpected'] },
    { apiKey: '' },
    { addresses: Array(5).fill(good.url) },
    { addresses: ['http://proxy.invalid'] },
    { orders: { backup: [2] } },
    { orders: { default: [1] } },
    { orders: { backup: [1, 1] } },
    { orders: { backup: ['1'] } },
  ]) {
    const run = await profile({ default: { addresses: [good.url], apiKey: key, ...invalid } });
    await assert.rejects(run('codex'));
  }
  assert.deepEqual(good.hits, []);
});

test.skipIf(process.platform === 'win32')(
  'a shared profile file is rejected before checking the catalog',
  async () => {
    const good = await endpoint(reply([{ id: 'unused' }]));
    const run = await profile({ default: { addresses: [good.url], apiKey: key } }, 0o644);
    await assert.rejects(run('claudeAgent'), (error) => typeof error === 'string');
    assert.deepEqual(good.hits, []);
  },
);

test(
  'a stalled or oversized catalog cannot keep a usable backup out of service',
  async () => {
    const stalled = await endpoint(() => {});
    const large = await endpoint(reply([{ id: 'oversized' }, { id: 'x'.repeat(1024 * 1024) }]));
    // A valid list can fit in the HTTP response but exceed T3's provider patch budget.
    const crowded = await endpoint(
    reply(Array.from({ length: 200 }, (_, n) => ({ id: 'x'.repeat(190) + n }))),
    );
    const good = await endpoint(reply([{ id: 'usable' }]));
    const run = await profile({
      default: { addresses: [stalled.url, large.url, crowded.url, good.url], apiKey: key },
    });
    const patch = await run('codex');
    assert.deepEqual(patch.config.customModels, ['usable']);
    assert.deepEqual(
      [stalled, large, crowded, good].map((server) => server.hits.length),
      [1, 1, 1, 1],
    );
  },
  10_000,
);

test('the published hub reader binds a reset to the displayed credit and clears the cooldown only on success', async () => {
  const credits: string[] = [];
  const hub = await endpoint(async (req, res) => {
    if (req.url?.endsWith('/auth-files'))
      return res.end(JSON.stringify({ files: [{ id: 'codex.json', auth_index: 'seat', provider: 'codex' }] }));
    if (req.url?.endsWith('/reset-quota')) return res.end('{}');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    credits.push(JSON.parse(body.data).credit_id);
    const code = credits.length === 1 ? 'no_credit' : 'reset';
    res.end(JSON.stringify({ status_code: 200, body: JSON.stringify({ code }) }));
  });
  assert.deepEqual(release.usageLimitSources, providerPlugin.usageLimitSources.map((source) => source.kind));
  const unused = (): never => { throw Error('Reset should not convert a usage reading.'); };
  const reader = await Effect.runPromise(providerPlugin.usageLimitSources[0]!.make({
    usageLimits: unused, unreadableUsageLimits: unused, codexPlanLabel: unused, codexLimits: unused, claudeLimits: unused,
  }).pipe(Effect.provide(NodeCrypto.layerDigest), Effect.provide(FetchHttpClient.layer)));
  const redeem = (id: string) => Effect.runPromise(reader.consumeResetCredit!(
    { url: hub.url + '/management.html', managementKey: key }, 'codex.json', id,
  ));
  assert.deepEqual(await redeem('expired'), { outcome: 'noCredit' });
  assert.deepEqual(await redeem('shown'), { outcome: 'reset' });
  assert.deepEqual(credits, ['expired', 'shown']);
  const auth = 'Bearer ' + key;
  assert.deepEqual(hub.hits, [
    ['GET', '/v0/management/auth-files', auth], ['POST', '/v0/management/api-call', auth],
    ['GET', '/v0/management/auth-files', auth], ['POST', '/v0/management/api-call', auth],
    ['POST', '/v0/management/reset-quota', auth],
  ]);
});

test('a hub distinguishes rate limits on usage checks and reset-credit redemption', async () => {
  const hub = await endpoint((req, res) => {
    if (req.url?.endsWith('/auth-files'))
      return res.end(JSON.stringify({ files: [{ id: 'codex.json', auth_index: 'seat', provider: 'codex' }] }));
    res.end(JSON.stringify({ status_code: 429, body: 'private account details' }));
  });
  const unused = (): never => { throw Error('A refused request has no usage windows.'); };
  const reader = await Effect.runPromise(providerPlugin.usageLimitSources[0]!.make({
    usageLimits: unused, codexPlanLabel: unused, codexLimits: unused, claudeLimits: unused,
    unreadableUsageLimits: ({ checkedAt, message }) => ({
      checkedAt, windows: [], unavailable: { reason: 'probeFailed', message },
    }),
  }).pipe(Effect.provide(NodeCrypto.layerDigest), Effect.provide(FetchHttpClient.layer)));
  const target = { url: hub.url, managementKey: key };
  const { accounts } = await Effect.runPromise(reader.read(target));
  assert.equal(accounts[0]?.usageLimits.unavailable?.message,
    'The provider is rate-limiting usage checks for this account. T3 Code retries on the next refresh.');
  const error = await Effect.runPromise(Effect.flip(reader.consumeResetCredit!(target, 'codex.json', 'shown')));
  assert.equal(error.detail, 'The provider is rate-limiting reset-credit redemptions for this account. Try again later.');
});
