'use strict';

const assert = require('node:assert/strict');
const { createAgentFlowsMenu } = require('../commands/agentFlows');
const {
  buildReleaseApprovalRequest,
  getNamedApprovalToken,
  getAdminTokenForTelegramUser,
  buildReleaseOperationsRequest,
} = require('../utils/releaseApprovalApi');

const REQUIRED_FUNCTIONS = [
  'fetchAgentCatalog',
  'fetchAgentDetails',
  'fetchAgentVersions',
  'fetchAgentOperations',
  'hasNamedReleaseApprovalToken',
  'recordReleaseApproval',
  'fetchReleaseApprovalHistory',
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
  'fetchEvaluationReportPage',
  'fetchLifecycleEvents',
  'recordReadinessAcknowledgements',
  'recordLifecycleReconciliation',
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
  let lifecycleEvents = [...(overrides.lifecycleEvents || [])];
  let callbackSequence = 0;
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
  dependencies.fetchAgentOperations = async (_agentId, limit, offset, activeOnly) => {
    calls.push({ type: 'agent-operations', limit, offset, activeOnly });
    return overrides.agentOperations || [];
  };
  dependencies.hasNamedReleaseApprovalToken = (telegramUserId) =>
    Boolean(overrides.namedApprovalToken) && Number(telegramUserId) === 123456789;
  dependencies.recordReleaseApproval = async (agentId, releaseId, payload, telegramUserId, requestId) => {
    calls.push({ type: 'release-approval', agentId, releaseId, payload, telegramUserId, requestId });
    if (overrides.releaseApprovalError) throw overrides.releaseApprovalError;
    return overrides.releaseApproval || { approval: { approver_id: 'reviewer' } };
  };
  dependencies.fetchReleaseApprovalHistory = async (agentId, releaseId, limit, offset) => {
    calls.push({ type: 'release-approval-history', agentId, releaseId, limit, offset });
    return overrides.releaseApprovalHistory || {
      approvals: [],
      pagination: { limit, offset, total: 0, has_more: false },
    };
  };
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
  dependencies.fetchEvaluationReportPage = async (_agentId, version, cursor) => {
    calls.push({ type: 'report-page', version, cursor });
    return overrides.reportPages?.[`${version}:${cursor ?? 'first'}`] || { reports: overrides.reports || [], nextCursor: null };
  };
  dependencies.fetchLifecycleEvents = async () => lifecycleEvents;
  dependencies.previewAgentRelease = async (agentId) => {
    calls.push({ type: 'release-preview', agentId });
    return overrides.releasePreview || { release_id: 'release-1', dependency_versioning: 'unverified',
      digest: 'sha256:test', approval: { status: 'approved', manifest_digest: 'sha256:test', approver_id: 'reviewer', created_at: new Date().toISOString() },
      preview: { risk: 'low', issues: [], changes: [] } };
  };
  dependencies.revalidateAgentRelease = async (agentId, releaseId) => {
    calls.push({ type: 'release-revalidate', agentId, releaseId });
    return overrides.releaseRevalidation || { review_valid: true };
  };
  dependencies.fetchReleaseOperations = async (_agentId, _releaseId) => overrides.releaseOperations || [];
  dependencies.reconcileReleaseOperation = async (_agentId, _releaseId, operationId) => {
    calls.push({ type: 'release-reconcile', operationId });
    return overrides.releaseReconciliation || { operation: { id: operationId, status: 'succeeded', reconciliation_outcome: 'confirmed_succeeded' } };
  };
  dependencies.recordReadinessAcknowledgements = async (agentId, findingKeys, snapshotFingerprint, liveVersion) => {
    calls.push({ type: 'readiness-ack', agentId, findingKeys, snapshotFingerprint, liveVersion });
    if (overrides.acknowledgementError) throw overrides.acknowledgementError;
    lifecycleEvents = [{
      status: 'acknowledged',
      details: { agent_id: agentId, operation: 'readiness_review', finding_keys: findingKeys, snapshot_fingerprint: snapshotFingerprint, reviewed_version: liveVersion },
    }, ...lifecycleEvents];
    return { success: true };
  };
  dependencies.recordLifecycleReconciliation = async (agentId, payload) => {
    calls.push({ type: 'reconciliation-record', agentId, payload });
    if (overrides.reconciliationError) throw overrides.reconciliationError;
    lifecycleEvents = [{
      status: 'reconciled',
      details: {
        agent_id: agentId,
        operation: 'reconcile',
        related_request_id: payload.related_request_id,
        reconciliation_outcome: payload.outcome,
      },
    }, ...lifecycleEvents];
    return { success: true };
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
    settings.onSelectionContext?.({ callbackQuery: { id: `telegram-callback-${++callbackSequence}` } });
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
  const ctx = { from: { id: overrides.telegramUserId ?? 123456789 }, reply: async (message) => replies.push(message) };
  return { menu, ctx, calls, replies };
}

async function runTest(name, test) {
  await test();
  process.stdout.write(`✓ ${name}\n`);
}

(async () => {
  await runTest('named release approval request uses only the mapped token and stable callback request ID', async () => {
    const namedToken = 'named-release-approval-token-with-at-least-32-characters';
    const tokens = { '123456789': namedToken };
    assert.equal(getNamedApprovalToken(tokens, 123456789), namedToken);
    const request = buildReleaseApprovalRequest({
      agentId: 'agent/one',
      releaseId: 'release-1',
      payload: { decision: 'approved', manifest_digest: `sha256:${'f'.repeat(64)}` },
      telegramUserId: 123456789,
      requestId: 'a'.repeat(64),
      tokensByTelegramUserId: tokens,
    });
    assert.equal(request.method, 'post');
    assert.equal(request.url, '/admin/speko/agents/agent%2Fone/releases/release-1/approval');
    assert.equal(request.headers['x-admin-token'], namedToken);
    assert.equal(request.headers['x-request-id'], 'a'.repeat(64));
    assert.equal(request.retry.retries, 0);
    assert.throws(() => buildReleaseApprovalRequest({
      agentId: 'agent-1', releaseId: 'release-1', payload: {}, telegramUserId: 123456789,
      tokensByTelegramUserId: {},
    }), /named administrator token is not configured/);
  });

  await runTest('actor-aware scripts requests prefer a mapped token and preserve shared-token fallback', async () => {
    const namedToken = 'named-operator-token-that-is-long-enough-123';
    const sharedToken = 'shared-admin-token';
    const tokens = { '123456789': namedToken };
    assert.equal(getAdminTokenForTelegramUser(tokens, 123456789, sharedToken), namedToken);
    assert.equal(getAdminTokenForTelegramUser(tokens, 999999999, sharedToken), sharedToken);
    assert.equal(getAdminTokenForTelegramUser({}, 999999999, null), null);
  });

  await runTest('release operation polling uses the release-scoped authenticated API route', async () => {
    assert.deepEqual(buildReleaseOperationsRequest({ agentId: 'agent/one', releaseId: 'release-1' }), {
      method: 'get',
      url: '/admin/speko/agents/agent%2Fone/releases/release-1/operations',
      params: { limit: 100, offset: 0 },
      retry: { retries: 0 },
    });
  });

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
    let externalCalls = 0;
    await harness.menu({ external: async (task) => { externalCalls += 1; return task(); } }, harness.ctx);
    assert.equal(harness.calls.filter((call) => call?.type === 'reports').length, 2);
    assert.equal(harness.calls.filter((call) => call === 'fetchDraftSummary').length, 2);
    const deployCall = harness.calls.find((call) => call?.type === 'deploy');
    assert.equal(deployCall.payload.confirmed_draft_version_number, 4);
    assert.equal(externalCalls, 1, 'deployment mutation must execute through conversation.external');
    assert.ok(harness.replies.some((reply) => reply.includes('req.deploy.1')));
    assert.ok(harness.replies.some((reply) => reply.includes('confirmed')));
  });

  await runTest('deployment blocks until the exact release has current named-admin approval', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'deploy' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      draftSummary: { has_draft: true, draft_version_number: 4 },
      reports: [{ report_id: 'pass-4', target: 'draft', version_number: 4, outcome: 'passed' }],
      releasePreview: { release_id: 'release-1', digest: 'sha256:reviewed', approval: null,
        dependency_versioning: 'unverified', preview: { risk: 'low', issues: [], changes: [] } },
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('current approval from a named administrator')));
    assert.equal(harness.calls.some((call) => call?.type === 'deploy'), false);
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
      profile: { version_number: 3, tools: [{ id: 'tool-1' }], knowledge_bases: [], workflows: [{ id: 'flow-1' }] },
      prompts: [null],
    });
    await harness.menu({}, harness.ctx);
    assert.equal(harness.calls.some((call) => call?.type === 'rollback'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('Rollback preview')));
    assert.ok(harness.replies.some((reply) => reply.includes('Current observed dependencies: tools 1 · knowledge bases 0 · workflows 1')));
  });

  await runTest('rollback stops before confirmation when operation history contains an unresolved operation', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'rollback' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [
        { item: { id: 'agent-1', label: 'Support agent' } },
        { item: { version: 2, status: 'historical' } },
      ],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      versions: [{ version_number: 2, status: 'historical' }],
      agentOperations: [{ id: 'draft-op-1', operation_type: 'draft_update', status: 'outcome_unknown' }],
      profile: { version_number: 3, tools: [] },
    });
    await harness.menu({}, harness.ctx);
    assert.equal(harness.calls.some((call) => call?.type === 'rollback'), false);
    assert.equal(harness.calls.some((call) => call?.type === 'agent-operations' && call.limit === 100 && call.activeOnly === true), true);
    assert.ok(harness.replies.some((reply) => reply.includes('draft_update · outcome_unknown · draft-op-1')));
    assert.ok(harness.replies.some((reply) => reply.includes('Rollback is blocked until the unresolved operation is reconciled')));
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

  await runTest('resume reconciles uncertain operations from durable history without retrying', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'resume' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      lifecycleEvents: [{
        status: 'uncertain',
        timestamp: '2026-12-20T10:00:00Z',
        details: { agent_id: 'agent-1', operation: 'deploy', reviewed_version: 4, request_id: 'req-4' },
      }],
      profile: { version_number: 5 },
      versions: [{ version_number: 5, status: 'live' }],
      draftSummary: { has_draft: false },
    });
    await harness.menu({}, harness.ctx);
    assert.ok(
      harness.calls.some((call) => call?.type === 'menu' && call.message.includes('Last activity:* deploy · uncertain')),
      JSON.stringify(harness.calls.filter((call) => call?.type === 'menu')),
    );
    assert.ok(harness.replies.some((reply) => reply.includes('Read-only reconciliation')));
    assert.ok(harness.replies.some((reply) => reply.includes('Observed live version: v5')));
    assert.equal(harness.calls.some((call) => call?.type === 'deploy' || call?.type === 'rollback'), false);
  });

  await runTest('rollback reconciliation does not offer an unverifiable not-applied outcome', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'resume' }, { id: 'uncertain-0' }, { id: 'unresolved' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      lifecycleEvents: [{ status: 'uncertain', timestamp: '2026-12-20T10:00:00Z',
        details: { agent_id: 'agent-1', operation: 'rollback', target_version: 2, request_id: 'rollback-req' } }],
      profile: { version_number: 6 },
      versions: [{ version_number: 6, status: 'live' }],
      draftSummary: { has_draft: false },
    });
    await harness.menu({}, harness.ctx);
    const outcomeMenu = harness.calls.find((call) => call?.prefix === 'agent-flow-reconcile-outcome');
    assert.ok(outcomeMenu);
    assert.ok(outcomeMenu.optionIds.includes('confirmed_succeeded'));
    assert.ok(outcomeMenu.optionIds.includes('unresolved'));
    assert.equal(outcomeMenu.optionIds.includes('confirmed_not_applied'), false);
    assert.equal(harness.calls.filter((call) => call?.type === 'reconciliation-record').length, 1);
    assert.equal(harness.calls.some((call) => call?.type === 'rollback'), false);
  });

  await runTest('version health exports linked script impact without call or prompt data', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'version-health' }, { id: 'export' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      scripts: [{ id: 'script_1', name: 'Welcome', speko_agent_id: 'agent-1', speko_agent_version: 1, lifecycle_state: 'live' }],
      versions: [6, 5, 4, 3, 2, 1].map((version) => ({ version_number: version, status: version === 6 ? 'live' : 'historical' })),
      profile: { version_number: 6 },
      reports: [6, 5, 4, 3, 2, 1].map((version) => ({ report_id: `eval-${version}`, target: 'live', version_number: version, outcome: 'passed', reported_at: '2026-12-20T12:00:00Z' })),
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('Linked script impact:')));
    assert.ok(harness.replies.some((reply) => reply.includes('script_id,name,binding,agent_version')));
    assert.ok(harness.replies.some((reply) => reply.includes('script_1') && reply.includes('passed')));
    assert.ok(harness.calls.some((call) => call?.type === 'reports' && call.version === 1));
    assert.equal(harness.replies.some((reply) => reply.includes('systemPrompt')), false);
  });

  await runTest('version health links provider versions to recorded deployments and rollback targets', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'version-health' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      versions: [6, 5].map((version) => ({ version_number: version, status: version === 6 ? 'live' : 'historical' })),
      profile: { version_number: 6 },
      agentOperations: [
        { operation_type: 'rollback', target_version: 2, provider_version: 6, status: 'succeeded' },
        { operation_type: 'deploy', release_id: 'release-42', provider_version: 5, status: 'succeeded' },
      ],
      reports: [],
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('rollback from v2 · succeeded')));
    assert.ok(harness.replies.some((reply) => reply.includes('deployment · release release-42 · succeeded')));
    assert.ok(harness.calls.some((call) => call?.type === 'agent-operations' && call.limit === 100 && call.offset === 0));
  });

  await runTest('named approver can approve the exact release from Agent Flows without deploying', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'release-review' }, { id: 'approve' }, { id: 'yes' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      namedApprovalToken: true,
      releasePreview: {
        release_id: 'release-approval-42',
        digest: `sha256:${'a'.repeat(64)}`,
        dependency_versioning: 'unverified',
        manifest: {
          draft_revision: { version_number: 4, live_version_number: 3 },
          evaluation_evidence: [{ source: 'operator_reported', outcome: 'passed', version_number: 4, run_id: 'run-4' }],
        },
        preview: { risk: 'medium', changes: [{ risk: 'medium', category: 'voice', path: 'voice' }] },
        approval: { status: 'pending' },
      },
    });
    await harness.menu({ external: async (task) => task() }, harness.ctx);
    const approval = harness.calls.find((call) => call?.type === 'release-approval');
    assert.equal(approval.agentId, 'agent-1');
    assert.equal(approval.releaseId, 'release-approval-42');
    assert.equal(approval.payload.decision, 'approved');
    assert.equal(approval.payload.manifest_digest, `sha256:${'a'.repeat(64)}`);
    assert.equal(approval.telegramUserId, '123456789');
    assert.match(approval.requestId, /^[a-f0-9]{64}$/);
    assert.equal(harness.calls.some((call) => call?.type === 'deploy'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('No deployment was started')));
    assert.ok(harness.replies.some((reply) => reply.includes('operator-attested item(s)')));
    assert.ok(harness.replies.some((reply) => reply.includes('Blocking requirements: none reported')));
  });

  await runTest('replayed release approval confirmation does not claim a new decision was recorded', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'release-review' }, { id: 'approve' }, { id: 'yes' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      namedApprovalToken: true,
      releaseApproval: { replayed: true, approval: { approver_id: 'reviewer' } },
      releasePreview: {
        release_id: 'release-replay-7',
        digest: `sha256:${'e'.repeat(64)}`,
        manifest: {
          draft_revision: { version_number: 4, live_version_number: 3 },
          evaluation_evidence: [{ source: 'operator_report', outcome: 'passed', version_number: 4 }],
        },
        preview: { risk: 'low', changes: [], issues: [] },
        approval: { status: 'pending' },
      },
    });
    await harness.menu({ external: async (task) => task() }, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('already processed')));
    assert.equal(harness.replies.some((reply) => reply.includes('Approval recorded')), false);
  });

  await runTest('release review displays dependency drift and suppresses approval when requirements block', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'release-review' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      namedApprovalToken: true,
      releasePreview: {
        release_id: 'release-blocked-drift',
        digest: `sha256:${'c'.repeat(64)}`,
        dependency_versioning: 'unverified',
        manifest: { draft_revision: { version_number: 4, live_version_number: 3 }, evaluation_evidence: [] },
        verified_evaluations: [{ evaluation_run_id: 'run-1', test_case_id: 'case-1', tested_version: 4,
          outcome: 'passed', verification_status: 'incomplete' }],
        preview: {
          risk: 'blocking',
          changes: [],
          dependency_changes: [{ kind: 'tools', id: 'lookup', change: 'configuration_changed' }],
          issues: [{ severity: 'blocking', code: 'evaluation_evidence_missing', path: 'evaluation_evidence' }],
        },
        approval: { status: 'pending' },
      },
    });
    await harness.menu({}, harness.ctx);
    const reviewMenu = harness.calls.find((call) => call?.type === 'menu' && call.prefix === 'agent-flow-release-review');
    assert.equal(reviewMenu.optionIds.includes('approve'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('tools lookup: configuration_changed')));
    assert.ok(harness.replies.some((reply) => reply.includes('evaluation_evidence_missing')));
    assert.ok(harness.replies.some((reply) => reply.includes('Imported CLI case records: 1 · unverified and not release-gate eligible.')));
  });

  await runTest('release review pages immutable approval history through the existing Agent Flows menu', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'release-review' }, { id: 'history' }, { id: 'next' },
        { id: 'back' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      releasePreview: {
        release_id: 'release-history-7',
        digest: `sha256:${'d'.repeat(64)}`,
        manifest: { draft_revision: { version_number: 4, live_version_number: 3 }, evaluation_evidence: [] },
        preview: { risk: 'blocking', changes: [], issues: [{ severity: 'blocking', code: 'evaluation_evidence_missing' }] },
        approval: { status: 'invalidated' },
      },
      releaseApprovalHistory: {
        approvals: [{ status: 'invalidated', approver_id: 'reviewer', manifest_digest: `sha256:${'d'.repeat(64)}`,
          draft_version: 4, created_at: '2026-12-25 12:00:00' }],
        pagination: { limit: 5, offset: 0, total: 6, has_more: true },
      },
    });
    await harness.menu({}, harness.ctx);
    const historyRequest = harness.calls.find((call) => call?.type === 'release-approval-history');
    assert.deepEqual(historyRequest, {
      type: 'release-approval-history', agentId: 'agent-1', releaseId: 'release-history-7', limit: 5, offset: 0,
    });
    assert.ok(harness.replies.some((reply) => reply.includes('Approval history')));
    assert.ok(harness.calls.some((call) => call?.type === 'menu'
      && call.prefix === 'agent-flow-release-approval-history' && call.optionIds.includes('next')));
  });

  await runTest('release review does not offer approval without a mapped named-admin token', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'release-review' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      releasePreview: {
        release_id: 'release-no-named-token',
        digest: `sha256:${'b'.repeat(64)}`,
        manifest: { draft_revision: { version_number: 4, live_version_number: 3 }, evaluation_evidence: [] },
        preview: { risk: 'low', changes: [] },
        approval: { status: 'pending' },
      },
    });
    await harness.menu({}, harness.ctx);
    const reviewMenu = harness.calls.find((call) => call?.type === 'menu' && call.prefix === 'agent-flow-release-review');
    assert.equal(reviewMenu.optionIds.includes('approve'), false);
    assert.equal(harness.calls.some((call) => call?.type === 'release-approval'), false);
    assert.ok(harness.replies.some((reply) => reply.includes('no mapped named-admin token')));
  });

  await runTest('linked script review pages evaluation history for an older pinned version', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'version-health' }, { id: 'browse' },
        { id: 'evaluations' }, { id: 'next' }, { id: 'back' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [
        { item: { id: 'agent-1', label: 'Support agent' } },
        { item: { scriptId: 'script_1', name: 'Welcome', binding: 'pinned', version: 1, lifecycle: 'Live', versionStatus: 'historical', evaluation: 'none recorded' } },
      ],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      scripts: [{ id: 'script_1', name: 'Welcome', speko_agent_id: 'agent-1', speko_agent_version: 1, lifecycle_state: 'live' }],
      versions: [6, 5, 4, 3, 2, 1].map((version) => ({ version_number: version, status: version === 6 ? 'live' : 'historical' })),
      profile: { version_number: 6 },
      reportPages: {
        '1:first': { reports: [{ report_id: 'old-eval-1', version_number: 1, outcome: 'passed' }], nextCursor: 'older-page' },
        '1:older-page': { reports: [{ report_id: 'old-eval-2', version_number: 1, outcome: 'failed' }], nextCursor: null },
      },
    });
    await harness.menu({}, harness.ctx);
    assert.deepEqual(
      harness.calls.filter((call) => call?.type === 'report-page').map((call) => call.cursor),
      [null, 'older-page'],
      JSON.stringify(harness.calls.filter((call) => call?.type === 'menu').map((call) => ({ prefix: call.prefix, message: call.message, options: call.optionIds }))),
    );
    assert.ok(harness.calls.filter((call) => call?.type === 'report-page').every((call) => call.version === 1));
    assert.ok(harness.calls.some((call) => call?.type === 'menu' && call.message.includes('old-eval-2')));
  });

  await runTest('readiness acknowledgements persist and appear after rerunning checks', async () => {
    const harness = createHarness({
      actions: [
        { id: 'browse' }, { id: 'readiness' }, { id: 'checklist' }, { id: 'finding-0' },
        { id: 'rerun' }, { id: 'back' }, { id: 'back' }, { id: 'back' },
      ],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      profile: { version_number: 4 },
    });
    await harness.menu({}, harness.ctx);
    const saved = harness.calls.find((call) => call?.type === 'readiness-ack');
    assert.equal(saved.agentId, 'agent-1');
    assert.equal(saved.findingKeys.length, 1);
    assert.match(saved.findingKeys[0], /^[a-f0-9]{64}$/);
    assert.match(saved.snapshotFingerprint, /^[a-f0-9]{64}$/);
    assert.ok(harness.replies.some((reply) => reply.includes('operator-marked addressed: 1')));
  });

  await runTest('readiness acknowledgement storage failure leaves the finding open', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'readiness' }, { id: 'checklist' }, { id: 'finding-0' }, { id: 'back' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      acknowledgementError: new Error('audit unavailable'),
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.replies.some((reply) => reply.includes('Could not save the readiness acknowledgement')));
    assert.ok(harness.replies.some((reply) => reply.includes('operator-marked addressed: 0')));
  });

  await runTest('release history labels evidence stale after the live version changes', async () => {
    const harness = createHarness({
      actions: [{ id: 'browse' }, { id: 'history' }, { id: 'back' }, { id: 'back' }],
      selectionResults: [{ item: { id: 'agent-1', label: 'Support agent' } }],
      catalog: { agents: [{ id: 'agent-1', label: 'Support agent' }] },
      profile: { version_number: 6 },
      draftSummary: { has_draft: false },
      lifecycleEvents: [{
        status: 'succeeded',
        timestamp: '2026-12-20T10:00:00Z',
        details: {
          agent_id: 'agent-1',
          operation: 'deploy',
          reviewed_version: 4,
          resulting_version: 5,
          evaluation_report_id: 'eval-4',
          script_bindings: [],
        },
      }],
    });
    await harness.menu({}, harness.ctx);
    assert.ok(harness.calls.some((call) => call?.type === 'menu' && call.prefix === 'agent-flow-lifecycle-history' && call.message.includes('STALE for current live v6')));
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
