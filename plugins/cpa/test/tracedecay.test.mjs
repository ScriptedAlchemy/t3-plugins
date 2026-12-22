import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ClaudeSettings } from '@t3tools/contracts';
import { ProviderHost } from '@t3tools/provider-core/server/ProviderHost';
import { readCustomModelEntries } from '@t3tools/shared/model';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';
import { installedRemote } from './installedRemote.mjs';

const { TRACEDECAY_ROOT, T3_ROOT } = process.env;
const skip = !TRACEDECAY_ROOT || !T3_ROOT ? 'Set TRACEDECAY_ROOT and T3_ROOT for the hosted test' : false;
const td = (file) => import(pathToFileURL(resolve(TRACEDECAY_ROOT, 'plugin/t3', file)));
const { fixtureHost, serverImports } = skip ? {} : await td('test/fixtureHost.mjs');

function completeTurn(sink, threadId) {
  return Effect.gen(function* () {
    const startedAt = yield* DateTime.now;
    const completedAt = DateTime.add(startedAt, { seconds: 1 });
    const runId = 'turn-' + threadId;
    const event = (id, type, payload, occurredAt = completedAt) => ({
      id: id + '-' + threadId,
      type,
      threadId,
      runId,
      payload,
      occurredAt,
    });
    const run = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: 'plain',
      modelSelection: { instanceId: 'plain', model: 'shared' },
      providerThreadId: null,
      userMessageId: 'user',
      rootNodeId: null,
      activeAttemptId: null,
      status: 'running',
      requestedAt: startedAt,
      startedAt,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    yield* sink.write({ events: [event('started', 'run.created', run, startedAt)] });
    const messages = [
      { role: 'user', createdBy: 'user', creationSource: 'web', text: 'Where should we store decisions?' },
      { role: 'assistant', createdBy: 'agent', creationSource: 'provider', text: 'Use SQLite.' },
    ].flatMap(({ role, createdBy, creationSource, text }, index) => {
      const base = { threadId, runId, nodeId: null, text, updatedAt: completedAt };
      return [
        event(role, 'message.updated', {
          ...base,
          id: role,
          role,
          createdBy,
          creationSource,
          attachments: [],
          streaming: false,
          createdAt: startedAt,
        }),
        event(role + '-item', 'turn-item.updated', {
          ...base,
          id: role + '-item',
          messageId: role,
          ordinal: index + 1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          status: 'completed',
          title: null,
          startedAt,
          completedAt,
          ...(role === 'user'
            ? { type: 'user_message', createdBy, creationSource, attachments: [], inputIntent: 'turn_start' }
            : { type: 'assistant_message', streaming: false, phase: 'final_answer' }),
        }),
      ];
    });
    yield* sink.write({
      events: [...messages, event('done', 'run.updated', { ...run, status: 'completed', completedAt })],
    });
  });
}

// Replace only the CLI process and upstream accounts. Use the route, model and
// input the real T3 generation runner gives the process. No public destinations.
const fixtureCli = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[args.indexOf('--output-format') + 1] !== 'stream-json') process.exit(2);
const origin = process.env.ANTHROPIC_BASE_URL || process.env.FIXTURE_DIRECT;
if (new URL(origin).hostname !== '127.0.0.1') process.exit(2);
const input = [];
for await (const chunk of process.stdin) input.push(chunk);
console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
const response = await fetch(origin + '/v1/messages', {
  method: 'POST', redirect: 'error',
  headers: { authorization: 'Bearer ' + process.env.ANTHROPIC_AUTH_TOKEN },
  body: JSON.stringify({ model: args[args.indexOf('--model') + 1], prompt: Buffer.concat(input).toString() }),
});
if (!response.ok) process.exit(1);
console.log(JSON.stringify({
  type: 'result', subtype: 'success', structured_output: await response.json(),
  usage: { input_tokens: 31, cache_read_input_tokens: 13, cache_creation_input_tokens: 6, output_tokens: 12 },
}));
`;

async function proxy(t) {
  let status = 200;
  const requests = [];
  const server = createServer(async (request, response) => {
    const entry = { path: request.method + ' ' + request.url, auth: request.headers.authorization };
    requests.push(entry);
    response.setHeader('content-type', 'application/json');
    if (entry.path === 'GET /v1/models')
      return response.end(
        JSON.stringify({ data: [{ id: 'cpa-only' }, { id: 'shared', display_name: 'Shared model' }] }),
      );
    if (entry.path !== 'POST /v1/messages') return response.writeHead(404).end();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { model, prompt } = JSON.parse(Buffer.concat(chunks).toString());
    entry.model = model;
    entry.prompt = prompt;
    const sourceKeys = prompt.match(/\b[a-f0-9]{64}\b/g) ?? [];
    if (status !== 200) return response.writeHead(status).end();
    response.end(
      JSON.stringify({
        statements: [{ text: 'Store decisions in SQLite.', sourceKeys }],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    requests,
    respondWith(code) {
      status = code;
    },
  };
}

test(
  'TraceDecay sends summaries through the selected CPA provider',
  { skip: skip || process.platform === 'win32', timeout: 60000 },
  async (t) => {
    const { drainGeneration } = await td('test/generationFixture.mjs');
    const { identity, generationModels } = await td('src/schema.ts');
    const { configureHostedSummary, readHostedSummary } = await td('src/lcm/hostedDefinition.ts');
    const { load, require } = serverImports();
    const NodeCrypto = await import(pathToFileURL(require.resolve('@effect/platform-node/NodeCrypto')));
    const { SqlClient } = await import(pathToFileURL(require.resolve('effect/sql/SqlClient')));
    const { withProviderPreparations, createPreparedProviderInputs } = await load(
      'plugins/providerPreparation',
    );
    const { makeProviderInstanceRegistry, ProviderInstanceRegistry } = await load(
      'provider/ProviderInstanceRegistry',
    );
    const { layerTest } = await load('serverSettings');
    const { FeatureProviders, layer: featureProviders } = await load('textGeneration/FeatureProviders');
    const { TextGenerators } = await load('textGeneration/TextGenerators');
    const { layerTest: configLayer } = await load('config');
    const { makeClaudeTextGeneration } = await load('textGeneration/ClaudeTextGeneration');
    const distribution = process.env.CPA_TEST_DISTRIBUTION;
    const { providerPlugin, store, env } = await installedRemote(t, distribution);
    const release =
      distribution &&
      JSON.parse(env.T3CODE_FEATURE_PLUGINS).plugins.find(
        (item) => item.enabled && item.release.pluginId === 'tracedecay/workspace',
      )?.release;
    if (distribution) {
      assert.equal(release?.releaseId, identity.releaseId);
      process.env.T3CODE_PACKAGED_PLUGIN_ARTIFACT_STORE = store;
      t.after(() => delete process.env.T3CODE_PACKAGED_PLUGIN_ARTIFACT_STORE);
    }
    const projectId = 'cpa-summary';
    const host = await fixtureHost(t, projectId, release);
    const direct = await proxy(t);
    const primary = await proxy(t);
    const backup = await proxy(t);
    const stateDir = join(host.cacheRoot, 'state');
    await mkdir(join(stateDir, 'cpa'), { recursive: true });
    await writeFile(
      join(stateDir, 'cpa/profiles.json'),
      JSON.stringify({
        profiles: {
          office: {
            addresses: [primary.origin, backup.origin],
            apiKey: 'fixture-only',
            orders: { backup: [2, 1] },
          },
        },
      }),
      { mode: 0o600 },
    );

    const binaryPath = join(stateDir, 'fixture-claude.mjs');
    const homePath = join(stateDir, 'home');
    await mkdir(homePath);
    await writeFile(binaryPath, fixtureCli, { mode: 0o700 });
    const httpCalls = [];
    const driver = 'claudeAgent';
    const providerInstances = {
      plain: { driver, enabled: true, config: { customModels: ['shared'] } },
      prepared: {
        driver,
        enabled: true,
        config: {},
        environment: [
          {
            name: 'T3CODE_PROVIDER_PREPARATION',
            value: 'scriptedalchemy/cpa#backup',
            sensitive: false,
          },
        ],
      },
    };
    const [implementation] = providerPlugin.preparations;
    const preparedDriver = withProviderPreparations(
      {
        driverKind: driver,
        configSchema: ClaudeSettings,
        metadata: { displayName: 'Fixture' },
        create: ({ instanceId, enabled, config, environment }) =>
          Effect.gen(function* () {
            const textGeneration = yield* makeClaudeTextGeneration(
              { ...config, binaryPath, homePath },
              {
                HOME: homePath,
                PATH: process.env.PATH,
                FIXTURE_DIRECT: direct.origin,
                ...Object.fromEntries((environment ?? []).map(({ name, value }) => [name, value])),
              },
            );
            const models = readCustomModelEntries(config.customModels);
            const getSnapshot = Effect.succeed({
              instanceId,
              driver,
              enabled,
              models: instanceId === 'prepared' ? [...models, { slug: 'not-on-proxy' }] : models,
              installed: true,
              status: 'ready',
              auth: { status: 'authenticated' },
            });
            return {
              instanceId,
              driverKind: driver,
              enabled,
              continuationIdentity: { continuationKey: instanceId },
              snapshot: { getSnapshot, refresh: getSnapshot, streamChanges: Stream.empty },
              textGeneration,
            };
          }),
      },
      [
        {
          ...providerPlugin,
          declaration: implementation.declaration,
          implementation,
          presets: await Effect.runPromise(
            implementation.listPresets({ stateDir }).pipe(Effect.provide(NodeServices.layer)),
          ),
        },
      ],
      createPreparedProviderInputs?.(),
    );
    const registry = Layer.effect(
      ProviderInstanceRegistry,
      makeProviderInstanceRegistry({
        drivers: [preparedDriver],
        configMap: providerInstances,
      }).pipe(
        Effect.map((result) => result.registry),
        Effect.provideService(ProviderHost, { paths: { stateDir } }),
      ),
    );
    const providers = featureProviders.pipe(
      Layer.provide(host.infrastructure),
      Layer.provide([NodeCrypto.layer, registry, layerTest({ providerInstances })]),
      Layer.provide(configLayer(homePath, stateDir)),
    );
    const runner = (id, beforeDispatch = Effect.void) =>
      Effect.succeed(() =>
        Effect.map(beforeDispatch, () => {
          httpCalls.push(id);
          return {};
        }),
      );
    const generators = Layer.succeed(TextGenerators, { runner, featureRunner: runner });
    const services = host.Domain.layer.pipe(
      Layer.provideMerge(host.selected),
      Layer.provideMerge([providers, generators]),
    );
    const drain = await drainGeneration(Layer.empty);
    await host.run(
      Effect.gen(function* () {
        yield* host.createProject;
        const sink = yield* host.Sink.EventSinkV2;
        const runtime = yield* host.Runtime.FeatureRuntime;
        const summarize = (threadId, instanceId, source = 'provider') =>
          Effect.gen(function* () {
            const scope = { environmentId: host.environmentId, projectId, threadId };
            yield* sink.write({ events: [host.threadCreated(scope)] });
            const target = { ...identity, generation: runtime.catalog[0].generation, scope };
            const read = (op) =>
              runtime
                .invoke(
                  {
                    ...target,
                    requestId: op.localId,
                    operationId: op.localId,
                    operationVersion: op.version,
                    input: {},
                  },
                  host.principal,
                )
                .pipe(Effect.map((result) => result.value));
            const choices = yield* read(generationModels);
            const selected = choices.find(
              (choice) => choice.instanceId === instanceId && choice.model === 'shared',
            );
            assert.deepEqual(
              new Set(choices.map(({ instanceId, model }) => ({ instanceId, model }))),
              new Set([
                { instanceId: 'plain', model: 'shared' },
                { instanceId: 'prepared', model: 'cpa-only' },
                { instanceId: 'prepared', model: 'shared' },
              ]),
            );

            assert.ok(selected?.revision);
            const modelSelection =
              source === 'provider' ? { ...selected, source } : { instanceId, model: selected.model };
            yield* (yield* host.Domain.DomainCommit).execute(
              {
                ...target,
                requestId: 'enable-' + threadId,
                commandId: 'enable-' + threadId,
                domainId: 'summary',
                commandName: configureHostedSummary.localId,
                commandVersion: configureHostedSummary.version,
                input: { enabled: true, modelSelection },
              },
              host.principal,
            );
            yield* completeTurn(sink, scope.threadId);
            yield* drain;
            const report = yield* read(readHostedSummary);
            yield* drain;
            return { report, modelSelection };
          });

        const catalog = { path: 'GET /v1/models', auth: 'Bearer fixture-only' };
        assert.deepEqual(backup.requests, [catalog]);
        function assertGeneration(request) {
          assert.equal(request.path, 'POST /v1/messages');
          assert.equal(request.auth, 'Bearer fixture-only');
          assert.equal(request.model, 'shared');
          assert.ok(request.prompt.includes('Where should we store decisions?'));
          assert.ok(request.prompt.includes('Use SQLite.'));
        }
        const { report: success, modelSelection: selection } = yield* summarize('success', 'prepared');
        assert.equal(success.state, 'ready');
        assert.deepEqual(success.summary.modelSelection, selection);
        assert.equal(success.summary.statements[0].text, 'Store decisions in SQLite.');
        assert.equal(success.summary.statements[0].sourceKeys.length, 2);
        assert.equal(backup.requests.length, 2);
        assertGeneration(backup.requests[1]);

        backup.respondWith(503);
        const { report: failure, modelSelection: outageSelection } = yield* summarize('outage', 'prepared');
        assert.deepEqual(outageSelection, selection);
        assert.deepEqual(failure, {
          state: 'empty',
          modelSelection: selection,
          generationIssue: 'interrupted',
          latestRun: { runId: 'turn-outage', ordinal: 1, status: 'generation-failed' },
        });
        assert.equal(backup.requests.length, 3);
        assertGeneration(backup.requests[2]);
        assert.deepEqual(primary.requests, []);
        assert.deepEqual(direct.requests, []);
        assert.deepEqual(httpCalls, []);

        const { report: plain, modelSelection: plainSelection } = yield* summarize('control', 'plain');
        assert.equal(plain.state, 'ready');
        assert.deepEqual(plain.summary.modelSelection, plainSelection);
        assert.equal(direct.requests.length, 1);
        assert.equal(direct.requests[0].path, 'POST /v1/messages');
        assert.equal(backup.requests.length, 3);
        assert.deepEqual(primary.requests, []);
        assert.deepEqual(httpCalls, []);

        // A separately requested generator with the same ID does reach its own runner.
        yield* summarize('http-control', 'prepared', 'generator');
        assert.deepEqual(httpCalls, ['prepared']);
        assert.equal(backup.requests.length, 3);
        assert.equal(direct.requests.length, 1);
        assert.deepEqual(primary.requests, []);

        const sql = yield* SqlClient;
        const providerService = yield* FeatureProviders;
        const keys =
          yield* sql`SELECT task_id, command_id FROM t3_feature_provider_dispatches ORDER BY rowid`;
        const dispatches = yield* Effect.forEach(keys, ({ task_id, command_id }) =>
          providerService.listDispatches(task_id, command_id),
        );
        const completeUsage = {
          usageScope: 'main_agent',
          usageStatus: 'complete',
          hasSubagents: false,
          inputTokens: 50,
          cachedInputTokens: 13,
          cacheCreationTokens: 6,
          outputTokens: 12,
        };
        assert.deepEqual(
          dispatches.map((rows) => {
            assert.equal(rows.length, 1);
            const [row] = rows;
            assert.equal(row.domain_id, 'summary');
            assert.equal(row.model, 'shared');
            assert.equal(row.attempt_count, 1);
            return [row.thread_id, row.instance_id, row.route_revision, row.outcome, row.usage_json];
          }),
          [
            ['success', 'prepared', selection.revision, 'returned', completeUsage],
            ['outage', 'prepared', selection.revision, 'failed', null],
            ['control', 'plain', plainSelection.revision, 'returned', completeUsage],
            ...(distribution ? [] : [['http-control', 'prepared', 'configured-http', 'returned', null]]),
          ],
        );
      }),
      services,
    );
  },
);
