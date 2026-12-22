import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ClaudeSettings, CodexSettings, withProviderPreparationSelection } from '@t3tools/contracts';
import { ProviderHost } from '@t3tools/provider-core/server/ProviderHost';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Scope from 'effect/Scope';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { installedRemote, serverModule } from './installedRemote.mjs';

// Inspect only synthetic fixture inputs. Never run an installed provider CLI.
const fixture = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const env = process.env;
if (args.includes('mcp') && args.includes('list')) {
  console.log('[]');
} else {
  const codex = args[0] === 'exec';
  const key = codex ? env.T3_CLI_PROXY_API_KEY : env.ANTHROPIC_AUTH_TOKEN;
  const home = codex ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
  const config = codex && join(home, 'config.toml');
  const input = [];
  for await (const chunk of process.stdin) input.push(chunk);
  const route = args.find(arg => arg.startsWith('model_providers.t3_cli_proxy='));
  const url = codex
    ? /base_url *= *["']([^"']+)/.exec(route ?? readFileSync(config, 'utf8'))[1] + '/responses'
    : env.ANTHROPIC_BASE_URL + '/v1/messages';
  const response = await fetch(url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: Buffer.concat(input),
  });
  if (!response.ok) process.exit(1);
  appendFileSync(env.CPA_LOG, JSON.stringify({
    codex, model: args[args.indexOf('--model') + 1],
    base: codex ? args.find(arg => arg.startsWith('model_providers.t3_cli_proxy=')) : env.ANTHROPIC_BASE_URL,
    selected: !codex || args.includes('model_provider="t3_cli_proxy"'),
    keyMatches: key === 'synthetic-proxy-only', keyInArgs: args.join(' ').includes('synthetic-proxy-only'),
    home, routing: config && existsSync(config) ? readFileSync(config, 'utf8') : undefined,
    prompt: Buffer.concat(input).toString('utf8'),
  }) + '\\n');
  if (codex) writeFileSync(args[args.indexOf('--output-last-message') + 1], '{"count":2}');
  else console.log('{"type":"result","subtype":"success","structured_output":{"count":2}}');
}
`;

test(
  'installed CPA reaches each T3 feature CLI with one chosen model and the proxy environment',
  { skip: !process.env.T3_ROOT || process.platform === 'win32', timeout: 60000 },
  async (t) => {
    const { scratch, catalog, release } = await installedRemote(t, process.env.CPA_TEST_DISTRIBUTION);
    const log = join(scratch, 'calls');
    const binaryPath = join(scratch, 'test-cli.mjs');
    const homePath = join(scratch, 'home');
    await mkdir(homePath);
    await writeFile(binaryPath, fixture, { mode: 0o700 });
    const model = 'fixture/model-42';
    const requests = [];
    const server = createServer((request, response) => {
      if (request.headers.authorization !== 'Bearer synthetic-proxy-only') {
        response.writeHead(401).end();
        return;
      }
      if (request.method === 'POST') {
        requests.push(request.url);
        request.resume();
        response.end('{}');
        return;
      }
      assert.equal(request.url, '/v1/models');
      response.end(JSON.stringify({ data: [{ id: model }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { pluginId } = release;
    const { changePluginSettings, readPluginSettings } = await serverModule('plugins/ProviderPluginSettings');
    const { providerPreparationSelection } = await serverModule('plugins/providerPreparationSelection');
    const { ProviderDriverCatalog } = await serverModule('provider/ProviderDriverCatalog');
    const { ProviderInstanceRegistryMutator } = await serverModule(
      'provider/ProviderInstanceRegistryMutator',
    );
    const settings = await serverModule('serverSettings');
    const { SecretResolver } = await import(
      pathToFileURL(
        resolve(process.env.T3_ROOT, 'packages/secret-provider-core/src/server/SecretResolver.ts'),
      )
    );
    const reference = { provider: 'vault', reference: 'op://test/proxy/key' };
    const rebuilt = [];
    const accounts = {};
    const invoke = (effect) =>
      Effect.runPromise(
        effect.pipe(
          Effect.provideService(ProviderDriverCatalog, catalog),
          Effect.provideService(SecretResolver, {
            read: ([ref]) =>
              Effect.succeed([ref.reference === reference.reference ? 'synthetic-proxy-only' : undefined]),
          }),
          Effect.provideService(ProviderInstanceRegistryMutator, {
            rebuild: (ids) => Effect.sync(() => rebuilt.push(...ids)),
          }),
          Effect.provide(settings.layerTest({ providerInstances: accounts })),
        ),
      );
    const change = (edit) => invoke(changePluginSettings({ pluginId, ...edit }));
    const list = 'servers';
    await assert.rejects(
      change({
        action: 'addRow',
        list,
        values: { name: 'Office', addresses: 'http://office.example', apiKey: 'synthetic-proxy-only' },
      }),
      /unencrypted HTTP/,
    );
    const added = await change({
      action: 'addRow',
      list,
      values: { name: 'Office', addresses: origin, apiKey: 'synthetic-proxy-only' },
    });
    const { rowId } = added;
    assert.ok(rowId);
    assert.deepEqual(added.lists.servers[0].values.apiKey, { saved: true });
    assert.doesNotMatch(
      JSON.stringify(await invoke(readPluginSettings({ pluginId }))),
      /synthetic-proxy-only/,
    );
    const check = await change({ action: 'test', rowId });
    assert.ok(check.test.ok);
    assert.match(check.test.message, /1 model/);
    for (const driver of ['codex', 'claudeAgent']) {
      accounts[driver] = withProviderPreparationSelection({ driver }, pluginId + '#' + rowId);
    }
    await change({ action: 'updateRow', list, rowId, values: { name: 'Renamed' } });
    const choices = catalog.providerPlugins.find((plugin) => plugin.pluginId === pluginId)
      .preparationPresets[0].choices;
    assert.deepEqual(choices, [{ id: rowId, label: 'Renamed' }]);
    const selection = (kind) =>
      providerPreparationSelection(
        catalog.drivers.find((driver) => driver.driverKind === kind),
        accounts[kind],
        process.platform,
      );
    const { layerTest } = await serverModule('config');
    const { makeCodexTextGeneration } = await serverModule('textGeneration/CodexTextGeneration');
    const { makeClaudeTextGeneration } = await serverModule('textGeneration/ClaudeTextGeneration');
    for (const [driverKind, codec, make] of [
      ['codex', CodexSettings, makeCodexTextGeneration],
      ['claudeAgent', ClaudeSettings, makeClaudeTextGeneration],
    ]) {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const route = selection(driverKind);
          assert.equal(route.kind, 'selected');
          const patch = yield* route.binding.implementation.prepare({
            instanceId: driverKind,
            presetId: route.presetId,
            settings: yield* route.binding.settings.resolve(route.presetId),
            driverKind,
            config: {},
            environment: [],
          });
          const config = Schema.decodeSync(codec)({ ...patch.config, binaryPath, homePath });
          const environment = Object.fromEntries(patch.environment.map(({ name, value }) => [name, value]));
          const cli = yield* make(config, {
            HOME: homePath,
            PATH: process.env.PATH,
            CPA_LOG: log,
            ...environment,
          });
          const generate = () =>
            cli.generateFeature({
              cwd: scratch,
              prompt: 'Two',
              modelSelection: { instanceId: 'fixture', model },
              outputSchema: Schema.Struct({ count: Schema.Int }),
            });
          const value = yield* generate();
          if (driverKind === 'claudeAgent') {
            yield* Effect.promise(() =>
              writeFile(
                join(homePath, 'settings.json'),
                JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://other.invalid' } }),
              ),
            );
            const blocked = yield* Effect.flip(generate());
            assert.equal(blocked._tag, 'TextGenerationError');
            assert.equal(blocked.operation, 'generateFeature');
          }
          return value;
        }).pipe(
          Effect.provideService(ProviderHost, { paths: { stateDir: scratch } }),
          Effect.provide(
            layerTest(scratch, join(scratch, 'server')).pipe(Layer.provideMerge(NodeServices.layer)),
          ),
          Effect.scoped,
        ),
      );
      assert.deepEqual(result, { count: 2 });
    }
    assert.deepEqual(requests, ['/v1/responses', '/v1/messages']);
    rebuilt.length = 0;
    const session = await Effect.runPromise(Scope.make());
    await Effect.runPromise(selection('codex').binding.settings.hold('codex').pipe(Scope.provide(session)));
    await change({ action: 'updateRow', list, rowId, values: { apiKey: 'synthetic-refused' } });
    assert.deepEqual(rebuilt, ['claudeAgent']);
    await Effect.runPromise(Scope.close(session, Exit.void));
    assert.deepEqual(rebuilt.sort(), ['claudeAgent', 'codex']);
    const refused = await change({ action: 'test', rowId });
    assert.equal(refused.test.ok, false);
    assert.match(refused.test.message, /refused/);
    assert.doesNotMatch(JSON.stringify(refused), /synthetic-refused/);
    const stored = await change({ action: 'updateRow', list, rowId, values: { apiKey: reference } });
    assert.deepEqual(stored.lists.servers[0].values.apiKey, reference);
    assert.ok((await change({ action: 'test', rowId })).test.ok);
    await change({ action: 'removeRow', list, rowId });
    assert.deepEqual(choices, []);
    assert.equal(selection('codex').kind, 'blocked');
    assert.equal(selection('claudeAgent').kind, 'blocked');
    const calls = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map(({ codex }) => codex),
      [true, false],
    );
    for (const call of calls) {
      assert.equal(call.model, model);
      assert.equal(call.prompt, 'Two');
      assert.equal(call.keyMatches, true);
      assert.equal(call.keyInArgs, false);
      if (call.codex && call.routing !== undefined) {
        const require = createRequire(resolve(process.env.T3_ROOT, 'apps/server/package.json'));
        const routing = require('smol-toml').parse(call.routing);
        assert.equal(routing.model_provider, 't3_cli_proxy');
        assert.equal(routing.model_providers.t3_cli_proxy.base_url, origin + '/v1');
        assert.equal(routing.model_providers.t3_cli_proxy.env_key, 'T3_CLI_PROXY_API_KEY');
        assert.doesNotMatch(call.routing, /synthetic-proxy-only/);
        assert.notEqual(call.home, homePath);
        await assert.rejects(access(call.home), { code: 'ENOENT' });
      } else {
        assert.equal(call.selected, true);
        assert.equal(call.home, homePath);
        if (call.codex) assert.ok(call.base.includes('base_url="' + origin + '/v1"'));
        else assert.equal(call.base, origin);
      }
    }
  },
);
