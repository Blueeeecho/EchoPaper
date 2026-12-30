import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createFixtureApp } from './fixture-app.ts';
import { emptyAssistant, registryPath } from '../server/model-providers.ts';
import {
  DEFAULT_MODELS, DEFAULT_PROVIDER, type ModelProvider, type ModelRegistry,
  type ProviderModel, type PublicRegistry, type TranslationSource,
} from '../shared/model-providers.ts';

const manuscript = 'manuscript/main.tex';
const originalHtml = '<!doctype html><html><head><title>EchoPaper</title></head><body><main id="root"></main></body></html>';
const dedicatedProvider: ModelProvider = {
  id: 'synthetic-translation', label: 'Fixture Translator', kind: 'deepl',
  baseUrl: 'https://translate.example.test/v2', plan: '', auth: 'bearer',
  enabled: true, includeUsage: false, passReasoning: false,
};
const dedicatedModel: ProviderModel = {
  id: 'synthetic-engine', providerId: dedicatedProvider.id, model: 'text-translation',
  label: 'Synthetic Engine', contextWindow: 0, reasoning: 'none', enabled: true,
  toolCalling: 'unsupported',
};
const source: TranslationSource = {
  id: 'translation-fixture', label: 'Fixture', modelId: dedicatedModel.id, color: '#112233', enabled: true,
};
const historicalSource: TranslationSource = {
  ...source, id: 'historical-source', modelId: DEFAULT_MODELS[0].id, enabled: false,
};
const history = {
  version: 1, selectedId: 'old-conversation',
  conversations: [{
    id: 'old-conversation', title: 'Fixture history', model: DEFAULT_MODELS[0].id, effort: 'medium',
    createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', messages: [], input: '',
  }],
};
const initialRegistry: ModelRegistry = {
  version: 2,
  providers: [DEFAULT_PROVIDER, dedicatedProvider],
  models: [...DEFAULT_MODELS, dedicatedModel],
  assistant: {...emptyAssistant(), modelIds: [DEFAULT_MODELS[0].id], defaultModelId: DEFAULT_MODELS[0].id},
  translations: [source, historicalSource],
  translationLayout: 'stack',
};

async function fixture(t: TestContext, enableExternal: boolean) {
  const workspaceRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'echopaper-external-harness-')));
  const paper = path.join(workspaceRoot, 'papers/demo');
  const dist = path.join(workspaceRoot, '_system/dist');
  const chats = path.join(paper, 'notes/ai-conversations.json');
  const registry = path.join(workspaceRoot, registryPath);
  let app: Awaited<ReturnType<typeof createFixtureApp>> | undefined;
  t.after(async () => {
    try { await app?.close(); } finally { await rm(workspaceRoot, {recursive: true, force: true}); }
  });
  await Promise.all([path.dirname(chats), path.dirname(registry), path.dirname(path.join(paper, manuscript)), path.join(dist, 'assets')]
    .map(directory => mkdir(directory, {recursive: true})));
  await Promise.all([
    writeFile(path.join(paper, 'project.json'), JSON.stringify({id: 'demo', title: 'Synthetic paper', stage: 'writing', targets: [{id: 'main', main: manuscript}]})),
    writeFile(path.join(paper, manuscript), 'A synthetic paper.\n'),
    writeFile(path.join(dist, 'index.html'), originalHtml),
    writeFile(path.join(dist, 'assets/test.css'), '.page { color: navy }'),
    writeFile(chats, JSON.stringify(history)),
    writeFile(registry, JSON.stringify(initialRegistry)),
  ]);
  const presenceChecks: string[] = [];
  const keyReads: string[] = [];
  const keyWrites: string[] = [];
  const upstreamCalls: string[] = [];
  const before = process.env.ECHOPAPER_EXTERNAL_HARNESS;
  process.env.ECHOPAPER_EXTERNAL_HARNESS = '1';
  try {
    app = await createFixtureApp(dist, {
      workspaceRoot, watch: false, ...(enableExternal ? {} : {externalHarness: false}),
      ai: {
        getKey: async () => { keyReads.push(DEFAULT_PROVIDER.id); return ''; },
        credentials: {
          has: async provider => { presenceChecks.push(provider.id); return true; },
          read: async provider => { keyReads.push(provider.id); return 'fixture-key'; },
          write: async provider => { keyWrites.push(provider.id); },
        },
        fetch: async (input) => {
          const url = String(input);
          upstreamCalls.push(url);
          assert.equal(url, dedicatedProvider.baseUrl + '/translate');
          return Response.json({translations: [{text: '合成译文'}]});
        },
      },
    });
  } finally {
    if (before === undefined) delete process.env.ECHOPAPER_EXTERNAL_HARNESS;
    else process.env.ECHOPAPER_EXTERNAL_HARNESS = before;
  }
  return {app, paper, chats, registry, presenceChecks, keyReads, keyWrites, upstreamCalls};
}

test('external harness disables the built-in assistant while preserving the workbench and translation', async t => {
  const {app, paper, chats, registry, presenceChecks, keyReads, keyWrites, upstreamCalls} = await fixture(t, true);
  const health = (await app.inject('/api/health')).json().capabilities;
  assert.equal(health.externalHarness, true);
  for (const capability of ['agentTasks', 'agentConversations', 'agentEventPurposes', 'chatLifecycle', 'researchInference']) {
    assert.equal(health[capability], false, capability);
  }
  assert.equal(health.modelConfigVersion, undefined);
  for (const capability of ['academicWorkspace', 'presentations', 'isolatedTranslation', 'researchCalendar']) {
    assert.equal(health[capability], true, capability);
  }

  for (const url of ['/', '/index.html', '/paper/demo']) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200, url);
    const workspaceMeta = /<meta name="echopaper-workspace" content="[a-f0-9]{32}">/;
    assert.match(response.body, workspaceMeta);
    assert.equal(response.body.replace(workspaceMeta, ''), originalHtml.replace('<head>', '<head><meta name="echopaper-harness" content="external">'));
  }
  assert.equal((await app.inject('/assets/test.css')).body, '.page { color: navy }');

  for (const url of [
    '/api/projects', '/api/projects/demo/file?path=manuscript%2Fmain.tex', '/api/projects/demo/history',
    '/api/workspace/overview', '/api/workspace/bilingual/usage', '/api/presentations', '/api/backups',
  ]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200, url + ': ' + response.body);
  }
  assert.ok(app.hasRoute({method: 'PUT', url: '/api/workspace/bilingual/credential'}));
  const session = await app.inject({method: 'POST', url: '/api/projects/demo/editor-sessions', payload:
    {id: 'fixture-editor', path: manuscript, dirty: false, bufferVersion: 1}});
  assert.equal(session.statusCode, 200, session.body);
  assert.equal(session.json().ok, true);

  for (const target of [
    {method: 'GET', url: '/api/projects/demo/chats'},
    {method: 'GET', url: '/api/projects/demo/agent-runs'},
    {method: 'POST', url: '/api/projects/demo/agent-attachments'},
    {method: 'GET', url: '/api/ai/config'},
    {method: 'POST', url: '/api/ai/chat'},
    {method: 'POST', url: '/api/ai/compact'},
    {method: 'POST', url: '/api/ai/edit-note'},
    {method: 'PUT', url: '/api/ai/assistant'},
    {method: 'POST', url: '/api/ai/providers/minimax/models'},
    {method: 'POST', url: '/api/workspace/literature/query'},
    {method: 'POST', url: '/api/workspace/topics/demo/inference'},
    {method: 'POST', url: '/api/workspace/topics/demo/analysis'},
    {method: 'POST', url: '/api/workspace/topics/demo/analysis/question'},
    {method: 'POST', url: '/api/workspace/topics/demo/knowledge-graph/extract'},
  ] as const) {
    assert.equal((await app.inject(target)).statusCode, 404, target.url);
  }
  for (const path of ['analysis', 'analysis/status', 'knowledge-graph']) {
    assert.ok(app.hasRoute({method: 'GET', url: '/api/workspace/topics/:id/' + path}), path);
  }
  assert.equal(await readFile(chats, 'utf8'), JSON.stringify(history));
  await assert.rejects(access(path.join(paper, '.workbench/agent-state.sqlite')), {code: 'ENOENT'});
  assert.deepEqual(keyReads, []);

  const exposed = (await app.inject('/api/ai/providers')).json<PublicRegistry>();
  assert.deepEqual(exposed.providers.map(provider => provider.id), [dedicatedProvider.id]);
  assert.deepEqual(exposed.models.map(model => model.id), [dedicatedModel.id]);
  assert.deepEqual(exposed.assistant.modelIds, []);
  assert.deepEqual(exposed.assistant.roles, []);
  assert.deepEqual(exposed.translations, [source]);
  assert.deepEqual(presenceChecks, [dedicatedProvider.id]);
  assert.deepEqual(keyReads, []);
  assert.deepEqual(upstreamCalls, []);

  const assistantUrl = '/api/ai/providers/' + DEFAULT_PROVIDER.id;
  for (const replacement of [DEFAULT_PROVIDER, {...dedicatedProvider, id: DEFAULT_PROVIDER.id}]) {
    const response = await app.inject({method: 'POST', url: assistantUrl, payload: {
      expectedRevision: exposed.revision, provider: replacement, models: [], key: 'replacement-key',
    }});
    assert.equal(response.statusCode, 403, response.body);
  }
  assert.equal((await app.inject({method: 'DELETE', url: assistantUrl, payload: {expectedRevision: exposed.revision}})).statusCode, 404);
  assert.equal((await app.inject({method: 'POST', url: assistantUrl + '/test', payload: {modelId: DEFAULT_MODELS[0].id}})).statusCode, 404);
  assert.deepEqual(keyWrites, []);
  assert.equal(await readFile(registry, 'utf8'), JSON.stringify(initialRegistry));

  const update = await app.inject({method: 'PUT', url: '/api/ai/translations', payload: {
    expectedRevision: exposed.revision, sources: [{...source, label: 'Updated translation'}], layout: 'columns',
  }});
  assert.equal(update.statusCode, 200, update.body);
  const saved = JSON.parse(await readFile(registry, 'utf8')) as ModelRegistry;
  assert.deepEqual(saved.assistant, initialRegistry.assistant);
  assert.deepEqual(saved.providers, initialRegistry.providers);
  assert.deepEqual(saved.models, initialRegistry.models);
  assert.deepEqual(presenceChecks,[dedicatedProvider.id, dedicatedProvider.id]);
  assert.deepEqual(keyReads, []);
  assert.deepEqual(saved.translations.find(item => item.id === historicalSource.id), historicalSource);

  const response = await app.inject({method: 'POST', url: '/api/ai/translate', payload: {
    projectId: 'demo', sourceId: source.id, source: 'tex', text: 'Synthetic translation.', target: 'zh-CN',
  }});
  assert.equal(response.statusCode, 200, response.body);
  const events = response.body.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events[0], {type: 'delta', text: '合成译文'});
  assert.equal(events[1].finishReason, 'stop');
  assert.deepEqual(upstreamCalls, [dedicatedProvider.baseUrl + '/translate']);
  assert.deepEqual(keyReads, [dedicatedProvider.id]);

  const dedicatedUpdate = await app.inject({method: 'POST', url: '/api/ai/providers/' + dedicatedProvider.id, payload: {
    expectedRevision: update.json<PublicRegistry>().revision,
    provider: dedicatedProvider, models: [dedicatedModel], key: 'replacement-translation-key',
  }});
  assert.equal(dedicatedUpdate.statusCode, 200, dedicatedUpdate.body);
  assert.deepEqual(keyWrites, [dedicatedProvider.id]);
  assert.deepEqual(keyReads, [dedicatedProvider.id]);
});

test('standalone workbench retains the assistant and chat history', async t => {
  const {app} = await fixture(t, false);
  const health = (await app.inject('/api/health')).json().capabilities;
  assert.equal(health.externalHarness, false);
  assert.equal(health.agentTasks, true);
  assert.equal(health.modelConfigVersion, 2);
  assert.equal(health.researchInference, true);
  assert.equal((await app.inject('/')).body, originalHtml);
  const chats = (await app.inject('/api/projects/demo/chats')).json();
  assert.deepEqual(chats.data, history);
  assert.equal((await app.inject('/api/ai/config')).statusCode, 200);
});
