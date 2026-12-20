'use strict';

const assert = require('node:assert/strict');
const { createAgentFlowsMenu } = require('../commands/agentFlows');

const REQUIRED_FUNCTIONS = [
  'fetchAgentCatalog',
  'fetchAgentDetails',
  'fetchAgentVersions',
  'fetchAgentCalls',
  'fetchDraftSummary',
  'fetchVoiceCatalog',
  'fetchModelCatalog',
  'fetchCatalogValidation',
  'fetchAgentTools',
  'fetchAvailableAgentTools',
  'fetchKnowledgeBases',
  'fetchKnowledgeBaseDetails',
  'fetchEvaluationReports',
  'fetchLifecycleEvents',
  'recordEvaluationReport',
  'fetchAgentWorkflowGraph',
  'fetchCallScripts',
  'updateCallScript',
  'updateAgentDraft',
  'deployAgentDraft',
  'rollbackAgent',
  'askOptionWithButtons',
  'askScriptSelectionWithPagination',
  'confirm',
  'promptText',
  'previewCallScript',
  'formatApiError',
  'escapeMarkdown',
  'getCallScriptLifecycleState',
];

function createHarness(overrides = {}) {
  const calls = [];
  const replies = [];
  const actions = [...(overrides.actions || [])];
  const selectionResults = [...(overrides.selectionResults || [])];
  const prompts = [...(overrides.prompts || [])];
  const confirmations = [...(overrides.confirmations || [])];
  const draftSummaries = [...(overrides.draftSummaries || [])];
  const dependencies = Object.fromEntries(REQUIRED_FUNCTIONS.map((name) => [name, async () => undefined]));

  dependencies.fetchAgentCatalog = async () => {
    calls.push('fetchAgentCatalog');
    if (overrides.fetchAgentCatalogError) throw overrides.fetchAgentCatalogError;
    return overrides.catalog;
  };
  dependencies.fetchCallScripts = async () => {
    calls.push('fetchCallScripts');
    return overrides.scripts || [];
  };
  dependencies.fetchAgentVersions = async () => overrides.versions || [];
  dependencies.fetchDraftSummary = async () => {
    calls.push('fetchDraftSummary');
    return draftSummaries.length ? draftSummaries.shift() : overrides.draftSummary;
  };
  dependencies.fetchAgentCalls = async (_agentId, cursor) => {
    calls.push({ type: 'calls', cursor });
    return overrides.callPages?.[cursor || 'first'] || { calls: [], nextCursor: null };
  };
  dependencies.fetchEvaluationReports = async (_agentId, version) => {
    calls.push({ type: 'reports', version });
    return overrides.reports || [];
  };
  dependencies.fetchAgentDetails = async () => {
    calls.push('fetchAgentDetails');
    return overrides.profile || {};
  };
  dependencies.deployAgentDraft = async (_agentId, payload) => {
    calls.push({ type: 'deploy', payload });
    return overrides.deployment || {};
  };
  dependencies.rollbackAgent = async (_agentId, payload) => {
    calls.push({ type: 'rollback', payload });
    return overrides.rollback || {};
  };
  dependencies.confirm = async () => confirmations.length ? confirmations.shift() : { id: 'confirm' };
  dependencies.promptText = async () => prompts.length ? prompts.shift() : 'DEPLOY agent-1 v4';
  dependencies.askOptionWithButtons = async (_conversation, _ctx, _message, options, settings) => {
    calls.push({ type: 'menu', prefix: settings.prefix, message: _message, optionIds: options.map(({ id }) => id) });
    return actions.shift();
  };
  dependencies.askScriptSelectionWithPagination = async (_conversation, _ctx, options) => {
    calls.push({ type: 'selection', prefix: options.prefix });
    return selectionResults.shift() || {};
  };
  dependencies.formatApiError = (_error, fallback) => fallback;
  dependencies.escapeMarkdown = (value) => String(value || '');
  dependencies.getCallScriptLifecycleState = () => 'Draft';

  const menu = createAgentFlowsMenu(dependencies);
  const ctx = { reply: async (message) => replies.push(message) };
  return { menu, ctx, calls, replies };
}

async function runTest(name, test) {
  await test();
  process.stdout.write(`✓ ${name}\n`);
}

(async () => {
  await runTest('constructor rejects missing dependencies', async () => {
    assert.throws(() => createAgentFlowsMenu({}), /fetchAgentCatalog must be a function/);
  });

  await runTest('expired top-level menu reports that it has expired', async () => {
    const harness = createHarness({ actions: [undefined] });
    await harness.menu({}, harness.ctx);
    assert.deepEqual(harness.replies, ['This menu expired. Open Agent Flows again from /scripts.']);
    assert.equal(harness.calls.some((call) => call === 'fetchAgentCatalog'), false);
  });

  await runTest('catalog fetch errors are reported and browsing can exit', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'back' }],
      fetchAgentCatalogError: new Error('provider unavailable'),
    });
    await harness.menu({}, harness.ctx);
    assert.deepEqual(harness.replies, ['Could not load Speko agents']);
    assert.equal(harness.calls.filter((call) => call === 'fetchAgentCatalog').length, 1);
  });

  await runTest('invalid and empty catalogs produce distinct guidance', async () => {
    const invalid = createHarness({
      actions: [{ id: 'browse' }, { id: 'back' }],
      catalog: { agents: 'invalid' },
    });
    await invalid.menu({}, invalid.ctx);
    assert.ok(invalid.replies[0].includes('invalid response'));

    const empty = createHarness({
      actions: [{ id: 'browse' }, { id: 'back' }],
      catalog: { agents: [] },
    });
    await empty.menu({}, empty.ctx);
    assert.ok(empty.replies[0].includes('No Speko agents are available'));
  });

  await runTest('agent selection opens details and back returns to the agent list', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
    });
    await harness.menu({}, harness.ctx);
    assert.deepEqual(harness.calls.filter((call) => call === 'fetchAgentCatalog'), ['fetchAgentCatalog']);
    assert.equal(harness.calls.some((call) => call === 'fetchCallScripts'), true);
    assert.ok(harness.calls.some((call) => call?.prefix === 'agent-flow-agent'));
    assert.ok(harness.calls.some((call) => call?.prefix === 'agent-flow-detail' && call.optionIds.includes('readiness')));
  });

  await runTest('deployment blocks without a passing report for the exact draft version', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'deploy' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      draftSummary: { has_draft: true, draft_version_number: 4 },
      reports: [{ report_id: 'wrong-version', target: 'draft', version_number: 3, outcome: 'passed' }],
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('no passing operator-reported evaluation')));
    assert.equal(harness.calls.some((call) => call?.type === 'deploy'), false);
  });

  await runTest('deployment readiness cancel prevents attestations and live write', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'deploy' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      draftSummary: { has_draft: true, draft_version_number: 4, changed_fields: ['voice'] },
      reports: [{ report_id: 'pass-4', target: 'draft', version_number: 4, outcome: 'passed' }],
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.calls.some((call) => call?.prefix === 'agent-flow-deployment-readiness'));
    assert.equal(harness.calls.some((call) => call?.type === 'deploy'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('Deployment cancelled')));
  });

  await runTest('deployment rechecks draft and evaluation then refreshes without retrying', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'deploy' }, { id: 'continue' },
        { id: 'back' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      draftSummary: { has_draft: true, draft_version_number: 4, changed_fields: ['voice'] },
      reports: [{ report_id: 'pass-4', target: 'draft', version_number: 4, outcome: 'passed' }],
      versions: [{ version_number: 3, status: 'live' }],
      profile: { version_number: 5 },
      deployment: { version_number: 5, request_id: 'req.deploy.1' },
    });
    await harness.menu({}, harness.ctx);
    assert.equal(harness.calls.filter((call) => call?.type === 'reports').length, 2);
    assert.equal(harness.calls.filter((call) => call === 'fetchDraftSummary').length, 2);
    const deployCall = harness.calls.find((call) => call?.type === 'deploy');
    assert.equal(deployCall.payload.confirmed_draft_version_number, 4);
    assert.ok(harness.replies.some((reply) => reply.includes('req.deploy.1')));
    assert.ok(harness.replies.some((reply) => reply.includes('confirmed')));
  });

  await runTest('deployment rejects a draft that changed during release review', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'deploy' }, { id: 'continue' },
        { id: 'back' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      draftSummaries: [
        { has_draft: true, draft_version_number: 4 },
        { has_draft: true, draft_version_number: 5 },
      ],
      reports: [{ report_id: 'pass-4', target: 'draft', version_number: 4, outcome: 'passed' }],
    });
    await harness.menu({}, harness.ctx);
    assert.equal(harness.calls.some((call) => call?.type === 'deploy'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('draft changed while it was being reviewed')));
  });

  await runTest('rollback cancellation prevents the live write', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'rollback' }, { id: 'back' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [
        { item: { id: 'agent-1', label: 'Support agent' } },
        { item: { version: 2, status: 'historical' } },
      ],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      versions: [{ version_number: 2, status: 'historical' }],
      prompts: [null],
    });
    await harness.menu({}, harness.ctx);
    assert.equal(harness.calls.some((call) => call?.type === 'rollback'), false);
  });

  await runTest('session listing exposes a clear next-page count and loaded date range', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'sessions' }, { id: 'more' }, { id: 'back' },
        { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      callPages: {
        first: {
          calls: [{ id: 'call-1', status: 'completed', kind: 'inbound', language: 'en', created_at: '2026-12-01T10:00:00Z', duration_seconds: 10 }],
          nextCursor: 'cursor-2',
        },
        'cursor-2': {
          calls: [{ id: 'call-2', status: 'completed', kind: 'outbound', language: 'en', created_at: '2026-12-02T10:00:00Z', duration_seconds: 20 }],
          nextCursor: null,
        },
      },
    });
    await harness.menu({}, harness.ctx);
    const sessionMenus = harness.calls.filter((call) => call?.prefix === 'agent-flow-sessions');
    assert.equal(sessionMenus.length, 2);
    assert.ok(sessionMenus[0].optionIds.some((id) => id.startsWith('more')));
    assert.ok(sessionMenus[0].message.includes('1 loaded page(s)'));
    assert.ok(sessionMenus[1].message.includes('Showing 1-2 of 2 matches across 2 loaded page(s)'));
    assert.ok(sessionMenus[1].message.includes('2026-12-01 to 2026-12-02'));
    assert.deepEqual(harness.calls.filter((call) => call?.type === 'calls').map((call) => call.cursor), [null, 'cursor-2']);
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
