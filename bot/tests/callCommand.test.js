const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { buildCallScriptSimulationRequest } = require('../utils/scriptApiContracts');
const { normalizeCallCatalogCache } = require('../utils/callCatalogCache');

const callModulePath = require.resolve('../commands/call');
let activeScenario = null;
const pendingAttempts = new Map();
const events = [];

const config = {
  apiUrl: 'https://api.test',
  defaultBusinessId: 'general',
  defaultPurpose: 'general',
  defaultVoiceModel: null,
  admin: { apiToken: 'test-admin-token' },
};

const httpClient = {
  async get(_ctx, url) {
    if (url.includes('/api/v1/call-options')) {
      const provider = activeScenario.provider || 'twilio';
      return { data: activeScenario.callOptions || {
        success: true, provider, active_provider: provider, readiness: 'ready', caller_ids: [], quota: null,
        capabilities: {}, agents: { items: [{ id: 'general', name: 'General', version: 1 }], total: 1, next_cursor: null, default_agent_id: 'general', stale: false },
        scripts: { items: [], total: 0, next_cursor: null }, recommended: { agent_id: null, script_id: null },
        recent: [], favorites: [], operator_preferences: { layout: 'compact', transcript_turns: 3, notification_level: 'normal', language: 'en' },
      } };
    }
    if (url.includes('/api/v1/agents/')) {
      if (activeScenario.agentDetailDown) throw new Error('agent detail unavailable');
      return { data: { success: true, agent: { id: 'general', name: 'General', version: 1, purpose: 'General calls' } } };
    }
    if (url.includes('/admin/provider/preflight')) {
      events.push({ type: 'provider_preflight', url });
      return { data: activeScenario.preflightResponse || { success: true, report: { checks: [] } } };
    }
    if (url.includes('/admin/provider')) {
      const provider = activeScenario.provider || 'twilio';
      return { data: activeScenario.providerStatus || {
        provider,
        providers: { call: { readiness: { [provider]: true } } },
      } };
    }
    if (url.includes('/admin/call-tools')) {
      return { data: { success: false, tools: [] } };
    }
    if (url.includes('/api/call-attempts/')) {
      events.push({ type: 'lookup', url });
      return { data: activeScenario.lookupResult || {} };
    }
    throw new Error(`Unexpected mocked API GET: ${url}`);
  },
  async post(_ctx, url, body, options) {
    if (url.endsWith('/api/v1/calls/preflight')) {
      events.push({ type: 'preflight_request', url, body, options });
      if (activeScenario.callPreflightError) throw activeScenario.callPreflightError;
      return { data: activeScenario.callPreflightResponse || {
        success: true,
        checks: [
          { key: 'destination', ready: true, label: 'Destination', status: 'pass' },
          { key: 'consent', ready: true, label: 'Consent and DNC', status: 'pass' },
          { key: 'caller_id', ready: true, label: 'Caller ID', status: 'pass' },
        ],
        warnings: [],
        estimated_cost: null,
      } };
    }
    events.push({ type: 'post', url, body, options });
    activeScenario.posts.push({ url, body, options });
    const guardedAttempt = pendingAttempts.get(String(body.user_chat_id));
    assert.ok(guardedAttempt, 'attempt record must be persisted before API submission');
    assert.equal(guardedAttempt.idempotency_key, body.idempotency_key);
    if (activeScenario.postError) throw activeScenario.postError;
    if (typeof activeScenario.routeBridge === 'function') {
      return { data: await activeScenario.routeBridge(body) };
    }
    return activeScenario.postResponse || {
      data: { success: true, call_sid: 'call-test-accepted', status: 'queued' },
    };
  },
  getRequestId(error) {
    return error?.requestId || error?.response?.headers?.['x-request-id'] || null;
  },
  getUserMessage(_error, fallback) {
    return fallback;
  },
};

const callOptionsApi = {
  async getCallOptions(_transport, apiUrl, headers) {
    events.push({ type: 'call_options', apiUrl, headers });
    if (activeScenario.catalogDown) throw new Error('catalog unavailable');
    if (activeScenario.callOptions) return activeScenario.callOptions;
    const provider = activeScenario.provider || 'twilio';
    const providerReadiness = activeScenario.providerStatus?.providers?.call?.readiness?.[provider];
    return {
      success: true,
      provider,
      active_provider: provider,
      readiness: activeScenario.providerStatus
        ? (providerReadiness === true ? 'ready' : providerReadiness === false ? 'warning' : 'unknown')
        : 'ready',
      caller_ids: [],
      quota: null,
      capabilities: {},
      agents: { items: [{ id: 'general', name: 'General', version: 1 }], total: 1, next_cursor: null, default_agent_id: 'general', stale: false },
      scripts: { items: [], total: 0, next_cursor: null },
      recommended: { agent_id: null, script_id: null },
      recent: [],
      favorites: [],
      operator_preferences: {
        layout: 'compact', transcript_turns: 3, notification_level: 'normal', language: 'en',
      },
    };
  },
};

const db = {
  async getPendingCallAttempt(telegramId) {
    return pendingAttempts.get(String(telegramId)) || null;
  },
  async savePendingCallAttempt(attempt) {
    events.push({ type: 'persist', attempt: { ...attempt } });
    pendingAttempts.set(String(attempt.telegram_id), { ...attempt });
  },
  async clearPendingCallAttempt(telegramId) {
    events.push({ type: 'clear', telegramId: String(telegramId) });
    pendingAttempts.delete(String(telegramId));
  },
  async resolvePendingCallAttempt(telegramId, resolvedBy, reason) {
    events.push({ type: 'resolve', telegramId: String(telegramId), resolvedBy, reason });
    pendingAttempts.delete(String(telegramId));
  },
};

const persona = {
  getBusinessOptions: async () => [{ id: 'custom', label: 'Custom Prompt', custom: true }],
  findBusinessOption: () => null,
  MOOD_OPTIONS: [],
  URGENCY_OPTIONS: [],
  TECH_LEVEL_OPTIONS: [],
  askOptionWithButtons: async (_conversation, _ctx, _message, _options, settings = {}) => {
    const prefix = settings.prefix;
    events.push({
      type: 'choice',
      prefix,
      message: _message,
      optionIds: (_options || []).map((option) => option.id),
      optionLabels: (_options || []).map((option) => option.label),
    });
    if (prefix === 'call-provider-recovery') return activeScenario.providerRecovery || { id: 'main-menu' };
    if (prefix === 'call-config') return { id: 'custom' };
    if (prefix === 'call-provider-agent') return { id: 'agent-0' };
    if (prefix === 'call-provider-agent-detail') return { id: 'use' };
    if (prefix === 'call-consent') return activeScenario.consentChoice || { id: 'confirmed' };
    if (prefix === 'persona') return { id: 'custom', label: 'Custom Prompt', custom: true };
    if (prefix === 'custom-flow') return { id: 'general' };
    if (prefix === 'call-launch-confirm') return activeScenario.confirmation || { id: 'confirm' };
    if (prefix === 'call-pending-review') return activeScenario.pendingReview || { id: 'keep' };
    throw new Error(`Unexpected mocked conversation choice: ${prefix}`);
  },
  getOptionLabel: (_options, id) => String(id || ''),
};

const sessionState = {
  OperationCancelledError: class OperationCancelledError extends Error {},
  startOperation(ctx, command) {
    const id = `${command}-test-operation`;
    ctx.session.currentOp = { id };
    return id;
  },
  ensureOperationActive(ctx, id) {
    if (ctx.session.currentOp?.id !== id) throw new Error('mock operation was cancelled');
  },
  registerAbortController: () => () => {},
  ensureFlow(_ctx, name) {
    return { name, touch() {} };
  },
  safeReset: async () => {},
  guardAgainstCommandInterrupt: async () => {},
};

const ui = {
  section: (heading, lines) => `${heading}\n${(lines || []).join('\n')}`,
  escapeMarkdown: (value) => String(value || ''),
  tipLine: (icon, value) => `${icon} ${value}`,
  buildLine: (_icon, label, value) => `${label}: ${value}`,
  renderMenu: async (_ctx, text) => ({ message_id: 'test-summary', text }),
  dismissMenuMessage: async () => {},
  sendEphemeral: async () => {},
  buildBackToMenuReplyMarkup: () => ({}),
  cancelledMessage: (_title, hint) => hint,
  setupStepMessage: (_title, lines) => lines.join('\n'),
};

const mocks = new Map([
  ['../config', config],
  ['./scripts', { askScriptSelectionWithPagination: async (_conversation, _ctx, options) => ({ id: String(options.items[0]?.id || 'back'), item: options.items[0] || null }) }],
  ['../utils/httpClient', httpClient],
  ['../utils/callOptionsApi', callOptionsApi],
  ['../db/db', db],
  ['../utils/capabilities', { getAccessProfile: async () => activeScenario.access }],
  ['../utils/persona', persona],
  ['../utils/scripts', { extractScriptVariables: () => [] }],
  ['../utils/voiceModels', {
    fetchVoiceModelCatalog: async () => ({ models: [] }),
    askVoiceModelWithPagination: async () => ({ id: 'auto' }),
  }],
  ['../utils/sessionState', sessionState],
  ['../../api/functions/Dating', {
    PROFILE_FLOW_TYPES: [],
    deriveConversationProfile: () => 'general',
  }],
  ['../../api/functions/FlowMetadata', {
    getCallScriptFlowTypes: () => [],
    getPrimaryFlowType: () => 'general',
    getEffectiveObjectiveTags: () => [],
    getAutoAttachedScriptProfileFlow: () => null,
    resolveScriptProfileRouting: () => ({}),
    isProfileFlowType: () => false,
  }],
  ['../utils/ui', ui],
  ['../utils/actions', { buildCallbackData: (_ctx, value) => value }],
]);

const originalLoad = Module._load;
Module._load = function loadWithCallTestDoubles(request, parent, isMain) {
  if (parent?.filename === callModulePath && mocks.has(request)) return mocks.get(request);
  return originalLoad.call(this, request, parent, isMain);
};
let callCommand;
try {
  callCommand = require('../commands/call');
} finally {
  Module._load = originalLoad;
}

function makeScenario(overrides = {}) {
  pendingAttempts.clear();
  events.length = 0;
  activeScenario = {
    access: { isAuthorized: true, isAdmin: false },
    provider: 'twilio',
    posts: [],
    conversationInputs: [
      { message: { text: 'skip' } },
      { message: { text: 'skip' } },
      { message: { text: 'skip' } },
      { message: { text: 'skip' } },
      { message: { text: 'Respond kindly and briefly about appointments.' } },
      { message: { text: 'Hello, this is a reminder about your appointment.' } },
    ],
    ...overrides,
  };
  return activeScenario;
}

function makeContext({ prefill = true, userId = 'operator-test-user' } = {}) {
  const replies = [];
  const ctx = {
    from: { id: userId },
    session: {
      meta: prefill ? {
        prefill: { phoneNumber: '+12015550123', victimName: 'Test Recipient' },
      } : {},
    },
    reply: async (message) => {
      replies.push(String(message));
      return { message_id: `reply-${replies.length}` };
    },
    replies,
  };
  return ctx;
}

function makeConversation(ctx) {
  return {
    async wait() {
      const next = activeScenario.conversationInputs.shift();
      if (!next) throw new Error('Unexpected wait for a Telegram conversation update');
      return next;
    },
    async enter(name) {
      assert.equal(name, 'call-conversation');
      await callCommand.callFlow(this, ctx);
    },
  };
}

async function runTest(name, test) {
  await test();
  console.log(`✔ ${name}`);
}

(async () => {
  await runTest('script simulation carries the loaded immutable version through the API request', async () => {
    assert.deepEqual(
      buildCallScriptSimulationRequest(42, { customer: 'Ari' }, 3),
      {
        method: 'post',
        url: '/api/call-scripts/42/simulate',
        params: { version: 3 },
        data: { variables: { customer: 'Ari' } },
      },
    );
    assert.deepEqual(
      buildCallScriptSimulationRequest(42, { customer: 'Ari' }),
      {
        method: 'post',
        url: '/api/call-scripts/42/simulate',
        params: undefined,
        data: { variables: { customer: 'Ari' } },
      },
    );
  });

  await runTest('typed call variable validation rejects invalid email, phone, and numeric values', async () => {
    assert.equal(callCommand.validateCallVariable('contact_email', 'not-an-email').valid, false);
    assert.equal(callCommand.validateCallVariable('mobile_phone', '5550100').valid, false);
    assert.equal(callCommand.validateCallVariable('payment_amount', 'many').valid, false);
    assert.equal(callCommand.validateCallVariable('payment_amount', '25.50').valid, true);
    assert.equal(callCommand.getCallVariableTypeHint('contact_email'), 'email');
  });

  await runTest('authorized Telegram /call enters the conversation and submits only after persisting its guard', async () => {
    const scenario = makeScenario();
    const ctx = makeContext();
    ctx.conversation = makeConversation(ctx);
    let registeredHandler;
    callCommand.registerCallCommand({
      command(name, handler) {
        assert.equal(name, 'call');
        registeredHandler = handler;
      },
    });

    await registeredHandler(ctx);

    assert.equal(scenario.posts.length, 1, `expected one mocked call submission; replies: ${ctx.replies.join(' | ')}`);
    assert.equal(scenario.posts[0].url, 'https://api.test/api/v1/calls');
    assert.equal(scenario.posts[0].body.number, '+12015550123');
    assert.equal(scenario.posts[0].body.preferred_provider, 'twilio');
    assert.equal(scenario.posts[0].body.provider, 'twilio');
    assert.equal(scenario.posts[0].body.customer.consentConfirmed, true);
    assert.equal(scenario.posts[0].body.idempotencyKey, scenario.posts[0].body.idempotency_key);
    assert.equal(scenario.posts[0].options.headers['x-admin-token'], 'test-admin-token');
    assert.equal(scenario.posts[0].options.retry.retries, 0);
    assert.equal(events.filter((event) => event.type === 'call_options').length, 1);
    assert.ok(events.findIndex((event) => event.type === 'call_options') <
      events.findIndex((event) => event.type === 'choice' && event.prefix === 'call-config'));
    assert.deepEqual(
      events.find((event) => event.type === 'choice' && event.prefix === 'call-config').optionIds,
      ['agent', 'script', 'agent-script', 'recommended', 'recent-favorite', 'custom', 'edit-details', 'cancel'],
    );
    assert.ok(events.findIndex((event) => event.type === 'persist') < events.findIndex((event) => event.type === 'post'));
    assert.ok(events.findIndex((event) => event.type === 'preflight_request') < events.findIndex((event) => event.type === 'choice' && event.prefix === 'call-launch-confirm'));
    assert.ok(events.findIndex((event) => event.type === 'choice' && event.prefix === 'call-launch-confirm') < events.findIndex((event) => event.type === 'post'));
    const agentPicker = events.find((event) => event.type === 'choice' && event.prefix === 'call-provider-agent');
    assert.ok(agentPicker.optionLabels.some((label) => label.includes('Readiness unverified')));
    const agentDetails = events.find((event) => event.type === 'choice' && event.prefix === 'call-provider-agent-detail');
    assert.match(agentDetails.message, /Readiness: ⚪ Readiness unverified/);
    assert.match(agentDetails.message, /Provider compatibility: Twilio; fresh preflight required/);
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.equal(ctx.replies.filter((reply) => reply.includes('Live Call Console · Queued')).length, 0,
      'the Bot does not create a second console message beside the webhook-owned live console');
  });

  await runTest('provider-neutral agent choice and dispatch work on Plivo and Vonage', async () => {
    for (const provider of ['plivo', 'vonage']) {
      const scenario = makeScenario({ provider });
      const ctx = makeContext();
      ctx.conversation = makeConversation(ctx);
      await callCommand.callFlow(ctx.conversation, ctx);
      assert.equal(scenario.posts.length, 1, `${provider} submits exactly once`);
      assert.equal(scenario.posts[0].url, 'https://api.test/api/v1/calls');
      assert.equal(scenario.posts[0].body.provider, provider);
      assert.equal(scenario.posts[0].body.agentId, 'general');
      assert.equal(scenario.posts[0].body.agentVersion, 1);
    }
  });

  await runTest('a restored customer draft resumes after provider verification without asking for details again', async () => {
    const scenario = makeScenario();
    const ctx = makeContext({ prefill: false });
    ctx.session.callDraft = {
      number: '+12015550123',
      customerName: 'Restored Customer',
      provider: 'twilio',
      updatedAt: Date.now(),
    };
    ctx.conversation = makeConversation(ctx);
    await callCommand.callFlow(ctx.conversation, ctx);

    assert.equal(scenario.posts.length, 1);
    assert.equal(scenario.posts[0].body.number, '+12015550123');
    assert.ok(!ctx.replies.some((reply) => reply.includes('Enter phone number')));
  });

  await runTest('cached catalog browsing requires independently verified provider and fresh dispatch preflight', async () => {
    const scenario = makeScenario({
      catalogDown: true,
      agentDetailDown: true,
      providerStatus: { provider: 'twilio', providers: { call: { readiness: { twilio: true } } } },
    });
    const ctx = makeContext();
    ctx.session.callCatalogCache = normalizeCallCatalogCache({
      provider: 'twilio', cachedAt: Date.now(),
      callOptions: {
        provider: 'twilio', readiness: 'ready', caller_ids: [], quota: null, capabilities: {},
        agents: { items: [{ id: 'general', name: 'General', version: 1 }], total: 1, default_agent_id: 'general' },
        scripts: { items: [], total: 0 }, recommended: { agent_id: 'general', script_id: null },
        recent: [], favorites: [],
      },
    });
    ctx.conversation = makeConversation(ctx);
    await callCommand.callFlow(ctx.conversation, ctx);
    assert.equal(scenario.posts.length, 1);
    assert.ok(ctx.replies.some((reply) => reply.includes('last encrypted catalog snapshot')));
    assert.ok(ctx.replies.some((reply) => reply.includes('Showing cached details')));
    assert.ok(events.some((event) => event.type === 'provider_preflight'), 'fresh provider preflight still runs');
    assert.equal(scenario.posts[0].body.agentId, 'general');
  });

  await runTest('an unverified provider stops setup and offers retry, provider change, and menu recovery', async () => {
    const scenario = makeScenario({
      callOptions: { active_provider: 'twilio', provider: 'twilio', readiness: 'unknown' },
    });
    const ctx = makeContext();
    ctx.conversation = makeConversation(ctx);
    await callCommand.callFlow(ctx.conversation, ctx);

    assert.equal(scenario.posts.length, 0);
    assert.ok(events.some((event) => event.type === 'choice' &&
      event.prefix === 'call-provider-recovery' &&
      event.optionIds.join(',') === 'retry,change-provider,main-menu'));
    assert.ok(events.some((event) => event.type === 'choice' &&
      event.prefix === 'call-provider-recovery' && event.message.includes('readiness could not be verified')));
  });

  await runTest('missing consent blocks dispatch after customer details are captured', async () => {
    const scenario = makeScenario({ consentChoice: { id: 'not-confirmed' } });
    const ctx = makeContext();
    await callCommand.callFlow(makeConversation(ctx), ctx);
    assert.equal(scenario.posts.length, 0, 'no call request is submitted without explicit consent confirmation');
    assert.ok(ctx.replies.some((reply) => reply.includes('Call setup stopped')));
  });

  await runTest('provider-neutral preflight blocks launch before confirmation and dispatch', async () => {
    const scenario = makeScenario({
      callPreflightResponse: {
        success: false,
        checks: [{ key: 'calling_hours', ready: false, reason: 'Outside customer local hours' }],
        warnings: [],
      },
    });
    const ctx = makeContext();
    ctx.conversation = makeConversation(ctx);
    await callCommand.callFlow(ctx.conversation, ctx);
    assert.equal(scenario.posts.length, 0);
    assert.equal(events.some((event) => event.type === 'choice' && event.prefix === 'call-launch-confirm'), false);
    assert.ok(ctx.replies.some((reply) => reply.includes('Outside customer local hours')));
  });

  await runTest('Telegram /call submits through the mounted API route to one mocked provider dispatch', async () => {
    const { registerCallRoutes } = require('../../api/routes/calls');
    const routeHandlers = new Map();
    const apiEvents = [];
    let providerSubmissions = 0;
    const mountedApp = {
      post(route, ...handlers) {
        if (route === '/outbound-call') routeHandlers.set(route, handlers);
      },
      get() {},
      patch() {},
    };
    registerCallRoutes(mountedApp, {
      requireOutboundAuthorization(_req, _res, next) {
        apiEvents.push('authorization');
        next();
      },
      sendApiError(res, status, code, message) {
        return res.status(status).json({ success: false, code, error: message });
      },
      resolveHost: () => 'api.test',
      config: { server: { hostname: 'api.test' } },
      getCurrentProvider: () => 'twilio',
      placeOutboundCall: async (payload) => {
        providerSubmissions += 1;
        apiEvents.push('provider_submit');
        assert.equal(payload.number, '+12015550123');
        assert.match(payload.prompt, /appointments/i);
        assert.ok(payload.first_message.length > 0);
        return {
          callId: 'call-mounted-api-test',
          callStatus: 'queued',
          provider: 'twilio',
          functionSystem: { context: { industry: 'test', businessType: 'test' }, functions: [] },
        };
      },
    });
    const handlers = routeHandlers.get('/outbound-call');
    assert.equal(handlers.length, 2);

    const scenario = makeScenario({
      routeBridge: async (body) => {
        const req = { body, headers: {}, requestId: 'bot-route-request' };
        const res = {
          statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(value) { this.body = value; return this; },
        };
        let authorized = false;
        await handlers[0](req, res, () => { authorized = true; });
        assert.equal(authorized, true);
        await handlers[1](req, res);
        if (res.statusCode >= 400) {
          const error = new Error(res.body?.error || 'API request failed');
          error.response = { status: res.statusCode, data: res.body };
          throw error;
        }
        return res.body;
      },
    });
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 1);
    assert.equal(providerSubmissions, 1);
    assert.deepEqual(apiEvents, ['authorization', 'provider_submit']);
    assert.ok(events.findIndex((event) => event.type === 'persist') < events.findIndex((event) => event.type === 'post'));
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.equal(ctx.replies.filter((reply) => reply.includes('Live Call Console · Queued')).length, 0,
      'the Bot does not create a second console message beside the webhook-owned live console');
  });

  await runTest('unauthorized /call users never enter the conversation or request provider configuration', async () => {
    const scenario = makeScenario({ access: { isAuthorized: false, isAdmin: false } });
    const ctx = makeContext();
    let entered = false;
    ctx.conversation = { enter: async () => { entered = true; } };
    let registeredHandler;
    callCommand.registerCallCommand({ command: (_name, handler) => { registeredHandler = handler; } });

    await registeredHandler(ctx);

    assert.equal(entered, false);
    assert.equal(scenario.posts.length, 0);
    assert.equal(events.length, 0);
    assert.ok(ctx.replies.some((reply) => reply.includes('Access denied')));
  });

  await runTest('invalid destinations stop the Telegram flow before call submission', async () => {
    const scenario = makeScenario({
      conversationInputs: [{ message: { text: 'not-an-e164-number' } }],
    });
    const ctx = makeContext({ prefill: false });

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 0);
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.ok(ctx.replies.some((reply) => reply.includes('Invalid phone number format')));
  });

  await runTest('an existing pending attempt prevents a duplicate Telegram submission', async () => {
    const scenario = makeScenario();
    pendingAttempts.set('operator-test-user', {
      telegram_id: 'operator-test-user',
      idempotency_key: 'already-submitted-attempt',
      request_id: 'support-ref-test',
      provider: 'twilio',
    });
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 0);
    assert.equal(events.some((event) => event.type === 'post'), false);
    assert.equal(pendingAttempts.get('operator-test-user').idempotency_key, 'already-submitted-attempt');
    assert.ok(ctx.replies.some((reply) => reply.includes('previous call has an uncertain outcome')));
  });

  await runTest('a definite API rejection clears the attempt guard and reports failure', async () => {
    const scenario = makeScenario();
    const error = new Error('Bad request');
    error.response = { status: 400, data: { code: 'validation_error', error: 'Invalid request' } };
    scenario.postError = error;
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 1);
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.ok(ctx.replies.some((reply) => reply.includes('Invalid request')));
  });

  await runTest('a known provider preflight failure clears the guard without retrying', async () => {
    const scenario = makeScenario();
    const error = new Error('Provider is unavailable');
    error.response = {
      status: 502,
      data: { code: 'provider_unavailable', error: 'Provider is unavailable', uncertain: false },
    };
    scenario.postError = error;
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 1);
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.ok(ctx.replies.some((reply) => reply.includes('failed before the API submitted the call')));
  });

  await runTest('non-Speko provider preflight blocks launch when readiness fails', async () => {
    const scenario = makeScenario({
      preflightResponse: {
        success: false,
        report: {
          checks: [{ key: 'credentials_auth', status: 'fail', reason: 'provider credentials missing' }],
        },
      },
    });
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 0);
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.ok(events.some((event) => event.type === 'provider_preflight'));
    assert.ok(ctx.replies.some((reply) => reply.includes('call preflight failed')));
  });

  await runTest('an interrupted submission stays blocked until an administrator confirms API recovery', async () => {
    const scenario = makeScenario();
    const networkError = new Error('connection closed');
    networkError.request = {};
    networkError.requestId = 'support-ref-interrupted';
    scenario.postError = networkError;
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 1);
    const interrupted = pendingAttempts.get('operator-test-user');
    assert.ok(interrupted);
    assert.equal(interrupted.request_id, 'support-ref-interrupted');
    assert.ok(ctx.replies.some((reply) => reply.includes('connection ended before the call was confirmed')));

    scenario.access = { isAuthorized: true, isAdmin: true };
    scenario.pendingReview = { id: 'check-api' };
    scenario.lookupResult = {
      attempt_status: 'completed',
      call_sid: 'call-confirmed-by-api',
      call_status: 'queued',
    };
    await callCommand.callFlow(makeConversation(ctx), ctx);

    assert.equal(scenario.posts.length, 1, 'recovery must not submit another call');
    assert.equal(pendingAttempts.has('operator-test-user'), false);
    assert.ok(events.some((event) => event.type === 'lookup'));
    assert.ok(ctx.replies.some((reply) => reply.includes('API confirms call call-confirmed-by-api was accepted')));
  });

  await runTest('pending recovery uses bounded lookup polling and never resubmits', async () => {
    const scenario = makeScenario({
      access: { isAuthorized: true, isAdmin: true },
      pendingReview: { id: 'check-api' },
      lookupResult: { attempt_status: 'pending' },
    });
    pendingAttempts.set('operator-test-user', {
      telegram_id: 'operator-test-user',
      idempotency_key: 'attempt-pending-poll-123',
      request_id: 'support-pending-poll',
      provider: 'twilio',
    });
    const ctx = makeContext();

    await callCommand.callFlow(makeConversation(ctx), ctx);

    const lookups = events.filter((event) => event.type === 'lookup');
    assert.equal(scenario.posts.length, 0);
    assert.equal(lookups.length, 3);
    assert.ok(lookups.every((event) => event.url.includes('telegram_chat_id=operator-test-user')));
    assert.equal(pendingAttempts.has('operator-test-user'), true);
    assert.ok(ctx.replies.some((reply) => reply.includes('3 read-only checks')));
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
