import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ClaudeSettings, CodexSettings } from '@t3tools/contracts';
import { ProviderHost } from '@t3tools/provider-core/server/ProviderHost';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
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
    const { scratch, providerPlugin } = await installedRemote(t, process.env.CPA_TEST_DISTRIBUTION);
    const log = join(scratch, 'calls');
    const binaryPath = join(scratch, 'test-cli.mjs');
    const homePath = join(scratch, 'home');
    await mkdir(homePath);
    await writeFile(binaryPath, fixture, { mode: 0o700 });
    const model = 'fixture/model-42';
    const server = createServer((request, response) => {
      assert.equal(request.url, '/v1/models');
      assert.equal(request.headers.authorization, 'Bearer synthetic-proxy-only');
      response.end(JSON.stringify({ data: [{ id: model }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    await mkdir(join(scratch, 'cpa'));
    await writeFile(
      join(scratch, 'cpa/profiles.json'),
      JSON.stringify({
        profiles: { default: { addresses: [origin], apiKey: 'synthetic-proxy-only' } },
      }),
      { mode: 0o600 },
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
          const patch = yield* providerPlugin.preparations[0].prepare({
            instanceId: 'fixture',
            presetId: 'default',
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
