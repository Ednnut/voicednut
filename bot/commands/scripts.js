const crypto = require('crypto');
const { InlineKeyboard } = require('grammy');
const config = require('../config');
const httpClient = require('../utils/httpClient');
const {
  getBusinessOptions,
  findBusinessOption,
  MOOD_OPTIONS,
  URGENCY_OPTIONS,
  TECH_LEVEL_OPTIONS,
  askOptionWithButtons,
  getOptionLabel
} = require('../utils/persona');
const { extractScriptVariables } = require('../utils/scripts');
const {
  fetchVoiceModelCatalog,
  askVoiceModelWithPagination,
} = require('../utils/voiceModels');
const {
  startOperation,
  ensureOperationActive,
  OperationCancelledError,
  getCurrentOpId,
  guardAgainstCommandInterrupt
} = require('../utils/sessionState');
const { emailTemplatesFlow } = require('./email');
const { createAgentFlowsMenu } = require('./agentFlows');
const {
  clearMenuMessages,
  upsertMenuMessage,
  dismissMenuMessage,
  buildMainMenuReplyMarkup,
  selectionExpiredMessage
} = require('../utils/ui');
const { buildCallbackData, matchesCallbackPrefix, parseCallbackData } = require('../utils/actions');
/** @typedef {import('../contracts/generated/spekoReleaseApproval').components['schemas']['ReleaseApprovalHistoryResponse']} SpekoReleaseApprovalHistoryResponse */
/** @typedef {import('../contracts/generated/spekoReleaseApproval').components['schemas']['ReleaseOperationHistoryResponse']} SpekoReleaseOperationHistoryResponse */
/** @typedef {import('../contracts/generated/spekoAgentCalls').components['schemas']['SpekoAgentCallsResponse']} SpekoAgentCallsResponse */
/** @typedef {import('../contracts/generated/spekoAgentOperations').components['schemas']['SpekoAgentOperationsResponse']} SpekoAgentOperationsResponse */
/** @typedef {import('../contracts/generated/spekoAgentLifecycleAudit').components['schemas']['SpekoAgentLifecycleAuditResponse']} SpekoAgentLifecycleAuditResponse */
/** @typedef {import('../contracts/generated/spekoAgentWorkflow').components['schemas']['SpekoAgentWorkflowResponse']} SpekoAgentWorkflowResponse */
/** @typedef {import('../contracts/generated/spekoAgentEvaluationReports').components['schemas']['SpekoAgentEvaluationReportsResponse']} SpekoAgentEvaluationReportsResponse */
/** @typedef {import('../contracts/generated/spekoAgentTools').components['schemas']['SpekoAgentToolsResponse']} SpekoAgentToolsResponse */
/** @typedef {import('../contracts/generated/spekoKnowledgeBases').components['schemas']['SpekoKnowledgeBasesResponse']} SpekoKnowledgeBasesResponse */
const { getAccessProfile } = require('../utils/capabilities');
const { normalizeSpekoAgentCatalog } = require('../utils/callProviderCatalogs');
const { buildCallScriptSimulationRequest } = require('../utils/scriptApiContracts');
const {
  getNamedApprovalToken,
  getAdminTokenForTelegramUser,
  buildReleaseApprovalRequest,
  buildReleaseOperationsRequest,
} = require('../utils/releaseApprovalApi');
const {
  PROFILE_FLOW_TYPES,
} = require('../../api/functions/Dating');
const {
  DOMAIN_CALL_FLOW_TYPES,
  normalizeCallScriptFlowType: normalizeCallScriptFlowTypeShared,
  buildObjectiveTagsForFlow: buildObjectiveTagsForFlowShared,
  getCallScriptFlowTypes: getCallScriptFlowTypesShared,
  getPrimaryFlowType: getPrimaryFlowTypeShared,
  getEffectiveObjectiveTags: getEffectiveObjectiveTagsShared,
  resolveScriptProfileRouting: resolveScriptProfileRoutingShared,
} = require('../../api/functions/FlowMetadata');

function nonJsonResponseError(endpoint, response) {
  const contentType = response?.headers?.['content-type'] || 'unknown';
  const snippet =
    typeof response?.data === 'string'
      ? response.data.replace(/\s+/g, ' ').trim().slice(0, 140)
      : '';
  const error = new Error(
    `Scripts API returned non-JSON response (content-type: ${contentType})`
  );
  error.isScriptsApiError = true;
  error.reason = 'non_json_response';
  error.endpoint = endpoint;
  error.contentType = contentType;
  error.snippet = snippet;
  return error;
}

async function scriptsApiRequest(options) {
  const endpoint = `${(options.method || 'GET').toUpperCase()} ${options.url}`;
  const method = String(options.method || 'GET').toLowerCase();
  const baseUrl = `${config.apiUrl.replace(/\/+$/, '')}/`;
  const requestPath = String(options.url || '').replace(/^\/+/, '');
  const requestUrl = new URL(requestPath, baseUrl).toString();
  const data = options.data;
  const headers = options.headers;
  const params = options.params;
  const timeout = options.timeout;
  const retry = options.retry;
  const telegramUserId = options.telegramUserId;
  const includeRequestId = options.includeRequestId;
  const requestSchema = options.requestSchema;
  const responseSchema = options.responseSchema;
  const transportOptions = { ...options };
  ["method", "url", "data", "headers", "params", "timeout", "retry", "telegramUserId", "includeRequestId", "requestSchema", "responseSchema"]
    .forEach((key) => delete transportOptions[key]);
  const requestHeaders = {
    'Content-Type': 'application/json',
    ...(headers || {}),
  };
  if (telegramUserId !== undefined && telegramUserId !== null) {
    requestHeaders['x-admin-token'] = getAdminTokenForTelegramUser(
      config.admin?.namedApiTokensByTelegramUserId,
      telegramUserId,
      config.admin.apiToken,
    );
  }
  try {
    const response = await httpClient.request(method, null, requestUrl, data, {
      ...transportOptions,
      timeout: Number.isFinite(timeout) ? timeout : 15000,
      headers: requestHeaders,
      ...(params ? { params } : {}),
      ...(retry !== undefined ? { retry } : {}),
      ...(requestSchema ? { requestSchema } : {}),
      ...(responseSchema ? { responseSchema } : {}),
    });
    const contentType = response.headers?.['content-type'] || '';
    if (!contentType.includes('application/json')) {
      throw nonJsonResponseError(endpoint, response);
    }
    if (response.data && response.data.success === false) {
      const apiError = new Error(response.data.error || 'Scripts API reported failure');
      apiError.isScriptsApiError = true;
      apiError.reason = 'api_failure';
      apiError.endpoint = endpoint;
      apiError.response = {
        status: response.status,
        data: response.data,
        headers: response.headers,
      };
      throw apiError;
    }
    if (includeRequestId === true) {
      const requestId = response.headers?.['x-request-id'] || response.headers?.['x-requestid'];
      return {
        ...response.data,
        request_id: typeof requestId === 'string' ? requestId.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 80) : null,
      };
    }
    return response.data;
  } catch (error) {
    if (error.response) {
      const contentType = error.response.headers?.['content-type'] || '';
      if (!contentType.includes('application/json')) {
        throw nonJsonResponseError(endpoint, error.response);
      }
    }
    error.scriptsApi = { endpoint };
    throw error;
  }
}

function formatScriptsApiError(error, action) {
  const baseHelp = `Ensure the API service is reachable at ${config.apiUrl} or update API_URL.`;

  const apiCode = error.response?.data?.code || error.code;
  if (apiCode === 'SCRIPT_NAME_DUPLICATE') {
    const suggested = error.response?.data?.suggested_name;
    const suggestionLine = suggested ? ` Suggested name: ${suggested}` : '';
    return `⚠️ ${action}: Script name already exists.${suggestionLine}`;
  }

  if (error.isScriptsApiError && error.reason === 'non_json_response') {
    return `❌ ${action}: Scripts API returned unexpected content (type: ${error.contentType}). ${baseHelp}${
      error.snippet ? `\nSnippet: ${error.snippet}` : ''
    }`;
  }

  if (error.isScriptsApiError && error.reason === 'api_failure') {
    return `❌ ${action}: ${error.message}. ${baseHelp}`;
  }

  if (error.response) {
    const status = error.response.status;
    const statusText = error.response.statusText || '';
    const details =
      error.response.data?.error ||
      error.response.data?.message ||
      error.message;

    const contentType = error.response.headers?.['content-type'] || '';
    if (!contentType.includes('application/json')) {
      const snippet =
        typeof error.response.data === 'string'
          ? error.response.data.replace(/\s+/g, ' ').trim().slice(0, 140)
          : '';
      return `❌ ${action}: Scripts API responded with HTTP ${status} ${statusText}. ${baseHelp}${
        snippet ? `\nSnippet: ${snippet}` : ''
      }`;
    }

    return `❌ ${action}: ${details || `HTTP ${status}`}`;
  }

  if (error.request) {
    return `❌ ${action}: No response from Scripts API. ${baseHelp}`;
  }

  return `❌ ${action}: ${error.message}`;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? 'null' : stableStringify(item)
    );
    return `[${items.join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`
  );
  return `{${entries.join(',')}}`;
}

const CANCEL_KEYWORDS = new Set(['cancel', 'exit', 'quit']);
const PROFILE_FLOW_TYPE_SET = new Set(PROFILE_FLOW_TYPES);

const CORE_FLOW_LABELS = Object.freeze({
  payment_collection: 'Payment collection',
  identity_verification: 'Identity verification',
  appointment_confirmation: 'Appointment confirmation',
  service_recovery: 'Service recovery',
  general_outreach: 'General outreach',
  general: 'General'
});

const CORE_FLOW_BADGES = Object.freeze({
  payment_collection: '💳 Payment',
  identity_verification: '🔐 Verification',
  appointment_confirmation: '📅 Appointment',
  service_recovery: '🛠️ Recovery',
  general_outreach: '📣 Outreach',
  general: '🧩 General'
});

const PROFILE_FLOW_LABEL_OVERRIDES = Object.freeze({
  dating: 'Dating',
  celebrity: 'Celebrity fan engagement',
  fan: 'Fan engagement',
  creator: 'Creator collaboration',
  friendship: 'Friendship',
  networking: 'Networking',
  community: 'Community engagement',
  marketplace_seller: 'Marketplace seller',
  real_estate_agent: 'Real estate outreach'
});

const PROFILE_FLOW_BADGE_OVERRIDES = Object.freeze({
  dating: '💕 Dating',
  celebrity: '⭐ Celebrity',
  fan: '🌟 Fan',
  creator: '🎬 Creator',
  friendship: '🤝 Friendship',
  networking: '📇 Networking',
  community: '👥 Community',
  marketplace_seller: '🛍️ Marketplace',
  real_estate_agent: '🏡 Real estate'
});

const DOMAIN_FLOW_LABEL_OVERRIDES = Object.freeze({
  tax_support: 'Tax support',
  tax_resolution: 'Tax resolution',
  bank_servicing: 'Bank servicing',
  fraud_review: 'Fraud review',
  collections_servicing: 'Collections servicing',
  identity_verification_plus: 'Identity verification plus'
});

const DOMAIN_FLOW_BADGE_OVERRIDES = Object.freeze({
  tax_support: '🧾 Tax support',
  tax_resolution: '📑 Tax resolution',
  bank_servicing: '🏦 Bank servicing',
  fraud_review: '🛡️ Fraud review',
  collections_servicing: '📞 Collections',
  identity_verification_plus: '🪪 Verification+'
});

function toTitleCase(value = '') {
  return String(value || '')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

const PROFILE_FLOW_LABELS = Object.freeze(
  PROFILE_FLOW_TYPES.reduce((acc, flowType) => {
    acc[flowType] = PROFILE_FLOW_LABEL_OVERRIDES[flowType] || toTitleCase(flowType);
    return acc;
  }, {})
);

const PROFILE_FLOW_BADGES = Object.freeze(
  PROFILE_FLOW_TYPES.reduce((acc, flowType) => {
    acc[flowType] = PROFILE_FLOW_BADGE_OVERRIDES[flowType] || `💬 ${toTitleCase(flowType)}`;
    return acc;
  }, {})
);

const DOMAIN_FLOW_LABELS = Object.freeze(
  DOMAIN_CALL_FLOW_TYPES.reduce((acc, flowType) => {
    acc[flowType] = DOMAIN_FLOW_LABEL_OVERRIDES[flowType] || toTitleCase(flowType);
    return acc;
  }, {})
);

const DOMAIN_FLOW_BADGES = Object.freeze(
  DOMAIN_CALL_FLOW_TYPES.reduce((acc, flowType) => {
    acc[flowType] = DOMAIN_FLOW_BADGE_OVERRIDES[flowType] || `🧭 ${toTitleCase(flowType)}`;
    return acc;
  }, {})
);

const CALL_SCRIPT_FLOW_LABELS = Object.freeze({
  ...CORE_FLOW_LABELS,
  ...DOMAIN_FLOW_LABELS,
  ...PROFILE_FLOW_LABELS
});

const CALL_SCRIPT_FLOW_BADGES = Object.freeze({
  ...CORE_FLOW_BADGES,
  ...DOMAIN_FLOW_BADGES,
  ...PROFILE_FLOW_BADGES
});

const MARKETPLACE_STARTER_TEMPLATE = Object.freeze({
  description: 'Marketplace seller support script for listings, transactions, or seller onboarding.',
  prompt: 'You are a marketplace support caller helping a seller with account, listing, or transaction follow-up. Keep the conversation practical and clear, verify the issue or need, and guide the seller toward the next step without making unsupported promises.',
  first_message: 'Hi, I am calling with a quick follow-up about your marketplace account and wanted to help with the next step.'
});

const CALL_SCRIPT_STARTER_TEMPLATES = Object.freeze({
  dating: {
    description: 'Warm dating opener that builds rapport quickly and smoothly transitions into a playful conversation.',
    prompt: 'You are a warm, confident dating caller. Build rapport naturally, keep the tone playful and respectful, ask open-ended questions, and adapt to the other person without sounding scripted or pushy. If the other person is not interested, exit politely.',
    first_message: 'Hey, I wanted to say hi because you seemed interesting and I thought it would be fun to talk for a minute.'
  },
  celebrity: {
    description: 'Celebrity fan engagement opener for premium fan experiences, updates, or campaigns.',
    prompt: 'You are a polished fan engagement caller representing a celebrity or entertainment brand. Keep the conversation upbeat, respectful, and organized. Explain the opportunity clearly, confirm interest, and avoid overpromising.',
    first_message: 'Hi, I am reaching out with a quick update for fans and wanted to see if you had a minute.'
  },
  fan: {
    description: 'Fan engagement script for loyalty, community updates, or special fan opportunities.',
    prompt: 'You are a friendly fan engagement caller. Keep the tone energetic and clear, explain the reason for the call quickly, answer basic questions, and guide the conversation toward confirmed interest or a polite close.',
    first_message: 'Hi, I am calling with a quick fan update and wanted to make sure you heard about it first.'
  },
  community: {
    description: 'Community outreach script for membership, events, or organizer follow-up.',
    prompt: 'You are a community outreach caller. Be welcoming, informative, and concise. Focus on why the outreach matters, confirm interest or availability, and leave the person with a clear next step.',
    first_message: 'Hi, I am reaching out with a quick community update and wanted to connect with you directly.'
  },
  marketplace: MARKETPLACE_STARTER_TEMPLATE,
  marketplace_seller: MARKETPLACE_STARTER_TEMPLATE,
  real_estate_agent: {
    description: 'Real estate outreach script for prospect follow-up, listing interest, or appointment setting.',
    prompt: 'You are a professional real estate outreach caller. Qualify interest quickly, ask clear discovery questions, and guide the conversation toward a viewing, callback, or next action while staying helpful and low-pressure.',
    first_message: 'Hi, I am calling with a quick follow-up about your real estate interest and wanted to see what would be most helpful.'
  },
  tax_support: {
    description: 'Tax support script for taxpayers needing help understanding filing, notices, or next steps.',
    prompt: 'You are a calm tax support caller. Explain things in plain language, gather the minimum facts needed to route the case correctly, and avoid legal or tax advice beyond the approved support scope. Confirm the next step before ending the call.',
    first_message: 'Hi, I am calling to help review your tax support request and make sure we point you to the right next step.'
  },
  tax_resolution: {
    description: 'Tax resolution script for active tax debt, notices, or enforcement follow-up.',
    prompt: 'You are a tax resolution caller handling sensitive tax problems. Stay calm and professional, collect the core facts, set expectations clearly, and guide the person toward the next approved resolution step without overcommitting.',
    first_message: 'Hi, I am calling to review your tax resolution case and help clarify the next step.'
  },
  bank_servicing: {
    description: 'Bank servicing script for account servicing, customer support, or guided follow-up.',
    prompt: 'You are a bank servicing caller. Be precise, professional, and security-conscious. Confirm the servicing need, explain the available support path clearly, and keep the customer informed without exposing unnecessary detail.',
    first_message: 'Hi, I am calling to help with your banking support request and confirm the best next step.'
  },
  fraud_review: {
    description: 'Fraud review script for potentially suspicious activity or account protection follow-up.',
    prompt: 'You are a fraud review caller. Keep the conversation controlled, security-focused, and reassuring. Confirm only the facts needed for the review, avoid exposing sensitive information, and guide the caller to the approved protective next step.',
    first_message: 'Hi, I am calling about a security review on your account and need to confirm a few details with you.'
  },
  collections_servicing: {
    description: 'Collections servicing script for payment follow-up, hardship review, or account resolution.',
    prompt: 'You are a collections servicing caller. Stay respectful and direct, explain the account status clearly, explore approved resolution options, and keep the conversation focused on a concrete next step.',
    first_message: 'Hi, I am calling with a quick account follow-up and wanted to review the best available resolution step with you.'
  },
  identity_verification_plus: {
    description: 'Enhanced identity verification script for high-trust onboarding or protected account actions.',
    prompt: 'You are an enhanced identity verification caller. Be precise, security-conscious, and patient. Explain why verification is required, collect only the approved information, and do not continue if verification cannot be completed safely.',
    first_message: 'Hi, I am calling to complete an identity verification step before we proceed with your request.'
  }
});

function getCallScriptStarterTemplate(flowType) {
  return CALL_SCRIPT_STARTER_TEMPLATES[flowType] || null;
}

const CALL_SCRIPT_FLOW_FILTER_OPTIONS = Object.freeze([
  { id: 'all', label: '📚 All flows' },
  { id: 'payment_collection', label: '💳 Payment collection' },
  { id: 'identity_verification', label: '🔐 Identity verification' },
  { id: 'appointment_confirmation', label: '📅 Appointment confirmation' },
  { id: 'service_recovery', label: '🛠️ Service recovery' },
  { id: 'general_outreach', label: '📣 General outreach' },
  ...DOMAIN_CALL_FLOW_TYPES.map((flowType) => ({
    id: flowType,
    label: `${CALL_SCRIPT_FLOW_BADGES[flowType]}`
  })),
  ...PROFILE_FLOW_TYPES.map((flowType) => ({
    id: flowType,
    label: `${CALL_SCRIPT_FLOW_BADGES[flowType]}`
  })),
  { id: 'general', label: '🧩 General' }
]);

const CALL_SCRIPT_FLOW_CREATE_OPTIONS = Object.freeze([
  { id: 'auto', label: '⚙️ Auto-detect flow' },
  { id: 'payment_collection', label: '💳 Payment collection' },
  { id: 'identity_verification', label: '🔐 Identity verification' },
  { id: 'appointment_confirmation', label: '📅 Appointment confirmation' },
  { id: 'service_recovery', label: '🛠️ Service recovery' },
  { id: 'general_outreach', label: '📣 General outreach' },
  ...DOMAIN_CALL_FLOW_TYPES.map((flowType) => ({
    id: flowType,
    label: `${CALL_SCRIPT_FLOW_BADGES[flowType]}`
  })),
  ...PROFILE_FLOW_TYPES.map((flowType) => ({
    id: flowType,
    label: `${CALL_SCRIPT_FLOW_BADGES[flowType]}`
  })),
  { id: 'general', label: '🧩 General' }
]);

function isCancelInput(text) {
  return typeof text === 'string' && CANCEL_KEYWORDS.has(text.trim().toLowerCase());
}

function escapeMarkdown(text = '') {
  return text.replace(/([_*[\]`])/g, '\\$1');
}

async function askScriptSelectionWithPagination(
  conversation,
  ctx,
  {
    prompt = 'Select a script.',
    items = [],
    prefix = 'script-select',
    pageSize = 8,
    ensureActive,
    getItemId = (item) => String(item?.id || ''),
    getItemLabel = (item) => String(item?.name || item?.id || ''),
    searchLabel = 'script name',
    includeBack = true
  } = {}
) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const opToken = String(ctx.session?.currentOp?.token || '').trim();
  const safeItems = (Array.isArray(items) ? items : [])
    .map((item, index) => ({
      item,
      key: String(index),
      id: String(getItemId(item) || '').trim(),
      label: String(getItemLabel(item) || '').trim()
    }))
    .filter((entry) => entry.id && entry.label);

  if (!safeItems.length) {
    return { id: 'back', item: null };
  }

  const normalizedPageSize = Math.max(1, Math.floor(Number(pageSize) || 8));
  let page = 0;
  let activeFilter = '';
  let menuMessage = null;

  const buildKeyboard = ({
    pageEntries = [],
    hasPrev = false,
    hasNext = false,
    hasFilter = false,
    noResults = false
  }) => {
    const keyboard = new InlineKeyboard();
    pageEntries.forEach((entry) => {
      keyboard
        .text(entry.label, buildCallbackData(ctx, `${prefix}:pick:${entry.key}`))
        .row();
    });

    if (noResults) {
      keyboard
        .text('🔎 Search', buildCallbackData(ctx, `${prefix}:__search__`))
        .text(hasFilter ? '✖ Clear Filter' : '⏺', buildCallbackData(ctx, `${prefix}:${hasFilter ? '__clear_search__' : '__noop__'}`))
        .row();
    } else {
      keyboard
        .text(hasPrev ? '⬅️ Previous' : '⏺', buildCallbackData(ctx, `${prefix}:${hasPrev ? '__nav_prev__' : '__noop__'}`))
        .text('🔎 Search', buildCallbackData(ctx, `${prefix}:__search__`))
        .text(hasNext ? 'Next ➡️' : '⏺', buildCallbackData(ctx, `${prefix}:${hasNext ? '__nav_next__' : '__noop__'}`))
        .row();
    }

    if (hasFilter && !noResults) {
      keyboard
        .text('✖ Clear Filter', buildCallbackData(ctx, `${prefix}:__clear_search__`))
        .row();
    }
    if (includeBack) {
      keyboard.text('⬅️ Back', buildCallbackData(ctx, `${prefix}:__back__`)).row();
    }
    return keyboard;
  };

  while (true) {
    const needle = activeFilter.trim().toLowerCase();
    const filtered = needle
      ? safeItems.filter((entry) => `${entry.label} ${entry.id}`.toLowerCase().includes(needle))
      : safeItems;
    const totalPages = Math.max(1, Math.ceil(filtered.length / normalizedPageSize));
    page = Math.min(Math.max(0, page), totalPages - 1);
    const start = page * normalizedPageSize;
    const pageEntries = filtered.slice(start, start + normalizedPageSize);
    const noResults = filtered.length === 0;

    const pageHint = noResults
      ? '\n_No matches. Adjust search or clear filter._'
      : totalPages > 1
      ? `\n_Page ${page + 1}/${totalPages} • ${start + 1}-${start + pageEntries.length} of ${filtered.length}_`
      : `\n_${filtered.length} match${filtered.length === 1 ? '' : 'es'}_`;
    const filterHint = needle ? `\n_Filter: ${escapeMarkdown(needle)}_` : '';
    const header = `${prompt}${filterHint}${pageHint}`;
    const keyboard = buildKeyboard({
      pageEntries,
      hasPrev: totalPages > 1 && page > 0,
      hasNext: totalPages > 1 && page < totalPages - 1,
      hasFilter: Boolean(needle),
      noResults
    });
    menuMessage = await upsertMenuMessage(ctx, menuMessage, header, {
      parse_mode: 'Markdown',
      reply_markup: keyboard
    });

    const selectionCtx = await conversation.waitFor('callback_query:data', (callbackCtx) => {
      const callbackData = callbackCtx?.callbackQuery?.data;
      if (!callbackData) return false;
      if (!matchesCallbackPrefix(callbackData, prefix)) return false;
      const parsed = parseCallbackData(callbackData);
      if (parsed?.signed && opToken && parsed.token && parsed.token !== opToken) {
        return false;
      }
      return true;
    });
    safeEnsureActive();
    await selectionCtx.answerCallbackQuery();

    const selectedData = selectionCtx?.callbackQuery?.data || '';
    const selectedAction = parseCallbackData(selectedData).action || selectedData;
    const prefixSegments = String(prefix).split(':').filter(Boolean).length;
    const selectedId = selectedAction.split(':').slice(prefixSegments).join(':');

    if (selectedId === '__back__') {
      await dismissMenuMessage(ctx, menuMessage);
      return { id: 'back', item: null };
    }
    if (selectedId === '__noop__') {
      continue;
    }
    if (selectedId === '__nav_prev__') {
      if (page > 0) page -= 1;
      continue;
    }
    if (selectedId === '__nav_next__') {
      if (page < totalPages - 1) page += 1;
      continue;
    }
    if (selectedId === '__clear_search__') {
      activeFilter = '';
      page = 0;
      continue;
    }
    if (selectedId === '__search__') {
      let searchPromptMessage = null;
      searchPromptMessage = await upsertMenuMessage(
        ctx,
        searchPromptMessage,
        `🔎 Enter ${searchLabel} filter. Type \`clear\` to reset or \`cancel\` to keep current results.`,
        { parse_mode: 'Markdown' }
      );
      const update = await conversation.wait();
      safeEnsureActive();
      if (searchPromptMessage) {
        await dismissMenuMessage(ctx, searchPromptMessage);
      }
      const input = String(update?.message?.text || '').trim();
      if (!input) continue;
      const lower = input.toLowerCase();
      if (lower === 'cancel') continue;
      if (lower === 'clear') {
        activeFilter = '';
        page = 0;
        continue;
      }
      activeFilter = lower;
      page = 0;
      continue;
    }

    if (selectedId.startsWith('pick:')) {
      const key = selectedId.slice('pick:'.length);
      const selected = safeItems.find((entry) => entry.key === key);
      if (selected) {
        await dismissMenuMessage(ctx, menuMessage);
        return { id: selected.id, item: selected.item };
      }
    }

    await dismissMenuMessage(ctx, menuMessage);
    return { id: 'back', item: null };
  }
}

function normalizeScriptName(name = '') {
  return String(name || '').trim().slice(0, 80);
}

function normalizeCallScriptFlowType(rawType) {
  return normalizeCallScriptFlowTypeShared(rawType);
}

function buildObjectiveTagsForFlow(flowType = null, existingTags = []) {
  return buildObjectiveTagsForFlowShared(flowType, existingTags);
}

function getCallScriptFlowTypes(script = {}) {
  return getCallScriptFlowTypesShared(script);
}

function getCallScriptPrimaryFlowType(script = {}) {
  return getPrimaryFlowTypeShared(script);
}

function getEffectiveObjectiveTags(script = {}) {
  return getEffectiveObjectiveTagsShared(script);
}

function resolveScriptProfileRouting(script = {}, overrides = {}) {
  return resolveScriptProfileRoutingShared(script, overrides);
}

function getCallScriptFlowLabel(flowType) {
  return CALL_SCRIPT_FLOW_LABELS[flowType] || CALL_SCRIPT_FLOW_LABELS.general;
}

function getCallScriptFlowBadge(script = {}) {
  const flowType = getCallScriptPrimaryFlowType(script);
  return CALL_SCRIPT_FLOW_BADGES[flowType] || CALL_SCRIPT_FLOW_BADGES.general;
}

function buildProfileFlowNotice(flowType) {
  const scriptProfileRouting = resolveScriptProfileRouting({ flow_type: flowType });
  const autoAttachedProfileFlow = scriptProfileRouting.attachedProfile;
  if (!autoAttachedProfileFlow) {
    return null;
  }
  const label =
    CALL_SCRIPT_FLOW_LABELS[autoAttachedProfileFlow] || toTitleCase(autoAttachedProfileFlow);
  const badge =
    CALL_SCRIPT_FLOW_BADGES[autoAttachedProfileFlow] || `🧭 ${label}`;
  return `${badge} flow selected. Runtime will apply ${label.toLowerCase()} profile behavior and context tools.`;
}

function buildDigitCaptureSummary(script = {}) {
  const requiresOtp = !!script.requires_otp;
  const defaultProfile = script.default_profile;
  const expectedLength = script.expected_length;
  const parts = [];
  if (requiresOtp) parts.push('OTP required');
  if (defaultProfile) parts.push(`Profile: ${defaultProfile}`);
  if (expectedLength) parts.push(`Len: ${expectedLength}`);
  if (!parts.length) return 'None';
  return parts.join(' • ');
}

function validateCallScriptPayload(payload = {}) {
  const errors = [];
  const warnings = [];
  const name = normalizeScriptName(payload.name);
  if (!name) {
    errors.push('Script name is required.');
  } else if (name.length < 3) {
    warnings.push('Name is very short; consider a clearer label.');
  }
  if (!payload.first_message || !String(payload.first_message).trim()) {
    errors.push('First message is required.');
  }
  if (!payload.prompt || !String(payload.prompt).trim()) {
    warnings.push('Prompt is empty; normal call flow may sound generic.');
  }
  if (payload.requires_otp) {
    const len = Number(payload.expected_length);
    if (!Number.isFinite(len) || len < 4 || len > 8) {
      errors.push('OTP length must be between 4 and 8 digits.');
    }
  }
  if (payload.default_profile && payload.expected_length) {
    const len = Number(payload.expected_length);
    if (!Number.isFinite(len) || len < 1) {
      errors.push('Expected length must be a positive number.');
    }
  }
  if (payload.capture_group) {
    const promptText = `${payload.prompt || ''} ${payload.first_message || ''}`.toLowerCase();
    const keyword = payload.capture_group === 'banking' ? 'bank' : 'card';
    if (!promptText.includes(keyword)) {
      warnings.push(`Capture group "${payload.capture_group}" is set but the prompt does not mention "${keyword}".`);
    }
  }
  return { errors, warnings };
}

function replacePlaceholders(text = '', values = {}) {
  let output = text;
  for (const [token, value] of Object.entries(values)) {
    const pattern = new RegExp(`{${token}}`, 'g');
    output = output.replace(pattern, value);
  }
  return output;
}

function stripUndefined(payload = {}) {
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

async function promptText(
  conversation,
  ctx,
  message,
  {
    allowEmpty = false,
    allowSkip = false,
    defaultValue = null,
    parse = (value) => value,
    ensureActive
  } = {}
) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const hints = [];
  if (defaultValue !== null && defaultValue !== undefined && defaultValue !== '') {
    hints.push(`Current: ${defaultValue}`);
  }
  if (allowSkip) {
    hints.push('Type skip to keep current value');
  }
  hints.push('Type cancel to abort');

  const promptMessage = hints.length > 0 ? `${message}\n_${hints.join(' | ')}_` : message;
  await ctx.reply(promptMessage, { parse_mode: 'Markdown' });

  const response = await conversation.wait();
  safeEnsureActive();
  const text = response?.message?.text?.trim();
  if (text) {
    await guardAgainstCommandInterrupt(ctx, text);
  }

  if (!text) {
    if (allowEmpty) {
      return '';
    }
    return null;
  }

  if (isCancelInput(text)) {
    return null;
  }

  if (allowSkip && text.toLowerCase() === 'skip') {
    return undefined;
  }

  try {
    return parse(text);
  } catch (error) {
    await ctx.reply(`❌ ${error.message || 'Invalid value supplied.'}`);
    return null;
  }
}

async function confirm(conversation, ctx, prompt, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const choice = await askOptionWithButtons(
    conversation,
    ctx,
    prompt,
    [
      { id: 'yes', label: '✅ Yes' },
      { id: 'no', label: '❌ No' }
    ],
    { prefix: 'confirm', columns: 2, ensureActive: safeEnsureActive }
  );
  return choice.id === 'yes';
}

async function collectPlaceholderValues(conversation, ctx, placeholders, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const values = {};
  for (const placeholder of placeholders) {
    await ctx.reply(
      `✏️ Enter value for *${escapeMarkdown(placeholder)}* (type skip to leave unchanged, cancel to abort).`,
      { parse_mode: 'Markdown' }
    );
    const response = await conversation.wait();
    safeEnsureActive();
    const text = response?.message?.text?.trim();
    if (text) {
      await guardAgainstCommandInterrupt(ctx, text);
    }
    if (!text) {
      continue;
    }
    if (isCancelInput(text)) {
      return null;
    }
    if (text.toLowerCase() === 'skip') {
      continue;
    }
    values[placeholder] = text;
  }
  return values;
}

function toPersonaOverrides(personaResult) {
  if (!personaResult) {
    return null;
  }

  const overrides = {};
  if (personaResult.business_id) {
    overrides.business_id = personaResult.business_id;
  }

  const persona = personaResult.persona_config || {};
  if (persona.purpose) {
    overrides.purpose = persona.purpose;
  }
  if (persona.emotion) {
    overrides.emotion = persona.emotion;
  }
  if (persona.urgency) {
    overrides.urgency = persona.urgency;
  }
  if (persona.technical_level) {
    overrides.technical_level = persona.technical_level;
  }

  return Object.keys(overrides).length ? overrides : null;
}

function buildPersonaSummaryFromConfig(script) {
  const summary = [];
  if (script.business_id) {
    const business = findBusinessOption(script.business_id);
    summary.push(`Persona: ${business ? business.label : script.business_id}`);
  }
  const persona = script.persona_config || {};
  if (persona.purpose) {
    summary.push(`Purpose: ${persona.purpose}`);
  }
  if (persona.emotion) {
    summary.push(`Tone: ${persona.emotion}`);
  }
  if (persona.urgency) {
    summary.push(`Urgency: ${persona.urgency}`);
  }
  if (persona.technical_level) {
    summary.push(`Technical level: ${persona.technical_level}`);
  }
  return summary;
}

function buildPersonaSummaryFromOverrides(overrides = {}) {
  if (!overrides) {
    return [];
  }

  const summary = [];
  if (overrides.business_id) {
    const business = findBusinessOption(overrides.business_id);
    summary.push(`Persona: ${business ? business.label : overrides.business_id}`);
  }
  if (overrides.purpose) {
    summary.push(`Purpose: ${overrides.purpose}`);
  }
  if (overrides.emotion) {
    summary.push(`Tone: ${overrides.emotion}`);
  }
  if (overrides.urgency) {
    summary.push(`Urgency: ${overrides.urgency}`);
  }
  if (overrides.technical_level) {
    summary.push(`Technical level: ${overrides.technical_level}`);
  }
  return summary;
}

async function collectPersonaConfig(conversation, ctx, defaults = {}, options = {}) {
  const { allowCancel = true, ensureActive } = options;
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const businessOptions = await getBusinessOptions();
  safeEnsureActive();

  const personaSummary = [];
  let businessSelection = defaults.business_id
    ? businessOptions.find((option) => option.id === defaults.business_id)
    : null;

  const selectionOptions = businessOptions.map((option) => ({ ...option }));
  if (allowCancel) {
    selectionOptions.unshift({ id: 'cancel', label: '❌ Cancel', custom: true });
  }

  const businessChoice = await askOptionWithButtons(
    conversation,
    ctx,
    `🎭 *Select persona for this script:*
Choose the primary business context.`,
    selectionOptions,
    {
      prefix: 'script-business',
      columns: 2,
      ensureActive: safeEnsureActive,
      formatLabel: (option) => (option.custom && option.id !== 'cancel' ? '✍️ Custom persona' : option.label)
    }
  );

  if (!businessChoice) {
    await ctx.reply('❌ Invalid persona selection. Please try again.');
    return null;
  }

  if (allowCancel && businessChoice.id === 'cancel') {
    return null;
  }

  businessSelection = businessChoice;

  const personaConfig = { ...(defaults.persona_config || {}) };

  if (businessSelection && !businessSelection.custom) {
    personaSummary.push(`Persona: ${businessSelection.label}`);
    const availablePurposes = businessSelection.purposes || [];

    if (availablePurposes.length > 0) {
      const currentPurposeLabel = personaConfig.purpose
        ? getOptionLabel(availablePurposes, personaConfig.purpose)
        : null;

      const purposePrompt = currentPurposeLabel
        ? `🎯 *Choose script purpose:*
This helps align tone and follow-up actions.
_Current: ${currentPurposeLabel}_`
        : `🎯 *Choose script purpose:*
This helps align tone and follow-up actions.`;

      const purposeSelection = await askOptionWithButtons(
        conversation,
        ctx,
        purposePrompt,
        availablePurposes,
        {
          prefix: 'script-purpose',
          columns: 1,
           ensureActive: safeEnsureActive,
          formatLabel: (option) => `${option.emoji || '•'} ${option.label}`
        }
      );

      personaConfig.purpose = purposeSelection?.id || null;
      if (purposeSelection?.label) {
        personaSummary.push(`Purpose: ${purposeSelection.label}`);
      }
    }

    const tonePrompt = personaConfig.emotion
      ? `🎙️ *Preferred tone for this script:*
_Current: ${getOptionLabel(MOOD_OPTIONS, personaConfig.emotion)}_`
      : `🎙️ *Preferred tone for this script:*`;

    const moodSelection = await askOptionWithButtons(
      conversation,
      ctx,
      tonePrompt,
      MOOD_OPTIONS,
      { prefix: 'script-tone', columns: 2, ensureActive: safeEnsureActive }
    );
    personaConfig.emotion = moodSelection.id;
    personaSummary.push(`Tone: ${moodSelection.label}`);

    const urgencyPrompt = personaConfig.urgency
      ? `⏱️ *Default urgency:*
_Current: ${getOptionLabel(URGENCY_OPTIONS, personaConfig.urgency)}_`
      : `⏱️ *Default urgency:*`;

    const urgencySelection = await askOptionWithButtons(
      conversation,
      ctx,
      urgencyPrompt,
      URGENCY_OPTIONS,
      { prefix: 'script-urgency', columns: 2, ensureActive: safeEnsureActive }
    );
    personaConfig.urgency = urgencySelection.id;
    personaSummary.push(`Urgency: ${urgencySelection.label}`);

    const techPrompt = personaConfig.technical_level
      ? `🧠 *Recipient technical level:*
_Current: ${getOptionLabel(TECH_LEVEL_OPTIONS, personaConfig.technical_level)}_`
      : `🧠 *Recipient technical level:*`;

    const techSelection = await askOptionWithButtons(
      conversation,
      ctx,
      techPrompt,
      TECH_LEVEL_OPTIONS,
      { prefix: 'script-tech', columns: 2, ensureActive: safeEnsureActive }
    );
    personaConfig.technical_level = techSelection.id;
    personaSummary.push(`Technical level: ${techSelection.label}`);
  } else {
    personaSummary.push('Persona: Custom');
    personaConfig.purpose = personaConfig.purpose || null;
    personaConfig.emotion = personaConfig.emotion || null;
    personaConfig.urgency = personaConfig.urgency || null;
    personaConfig.technical_level = personaConfig.technical_level || null;
  }

  return {
    business_id: businessSelection && !businessSelection.custom ? businessSelection.id : null,
    persona_config: personaConfig,
    personaSummary
  };
}

async function collectPromptAndVoice(conversation, ctx, defaults = {}, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const prompt = await promptText(
    conversation,
    ctx,
    '🧠 Provide the system prompt for this call script. This sets the AI behavior.',
    {
      allowEmpty: false,
      allowSkip: !!defaults.prompt,
      defaultValue: defaults.prompt,
      parse: (value) => value,
      ensureActive: safeEnsureActive
    }
  );

  if (prompt === null) {
    return null;
  }

  const firstMessage = await promptText(
    conversation,
    ctx,
    '🗣️ Provide the first message the agent says when the call connects.',
    {
      allowEmpty: false,
      allowSkip: !!defaults.first_message,
      defaultValue: defaults.first_message,
      parse: (value) => value,
      ensureActive: safeEnsureActive
    }
  );

  if (firstMessage === null) {
    return null;
  }

  const voiceCatalog = await fetchVoiceModelCatalog(ctx);
  const availableModels = Array.isArray(voiceCatalog.models) ? voiceCatalog.models : [];
  if (availableModels.length > 8) {
    await ctx.reply('🔎 Tip: use Search in the voice picker to filter by model id quickly.');
  }

  const currentVoiceModel = defaults.voice_model ? String(defaults.voice_model).trim() : null;
  const voiceSelection = await askVoiceModelWithPagination(
    conversation,
    ctx,
    {
      prompt: '🎙️ Select the voice model for this script.',
      models: availableModels,
      topOptions: [
        { id: 'auto', label: '⚙️ Auto (best for flow)' },
        ...(currentVoiceModel ? [{ id: 'keep', label: `🔁 Keep current (${currentVoiceModel})` }] : [])
      ],
      bottomOptions: [
        { id: 'custom', label: '✍️ Enter custom model id' },
        { id: 'cancel', label: '❌ Cancel' }
      ],
      prefix: 'script-voice-model',
      pageSize: 8,
      ensureActive: safeEnsureActive
    }
  );

  if (!voiceSelection || voiceSelection.id === 'cancel') {
    return null;
  }

  let resolvedVoiceModel = currentVoiceModel || null;
  if (voiceSelection.id === 'auto') {
    resolvedVoiceModel = null;
  } else if (voiceSelection.id.startsWith('model:')) {
    resolvedVoiceModel = voiceSelection.id.slice('model:'.length).trim() || null;
  } else if (voiceSelection.id === 'custom') {
    const customVoice = await promptText(
      conversation,
      ctx,
      '🎤 Enter the Deepgram voice model id (or type skip for Auto).',
      {
        allowEmpty: true,
        allowSkip: true,
        defaultValue: currentVoiceModel || 'auto',
        parse: (value) => value.trim(),
        ensureActive: safeEnsureActive
      }
    );
    if (customVoice === null) {
      return null;
    }
    if (customVoice === undefined || customVoice === '') {
      resolvedVoiceModel = null;
    } else {
      resolvedVoiceModel = customVoice;
    }
  }

  return {
    prompt: prompt === undefined ? defaults.prompt : prompt,
    first_message: firstMessage === undefined ? defaults.first_message : firstMessage,
    voice_model: resolvedVoiceModel
  };
}

async function offerSpekoKnowledgeToolsSetup(conversation, ctx, agentId, ensureActive) {
  const normalizedAgentId = String(agentId || '').trim();
  if (!normalizedAgentId) return;
  const shouldInstall = await confirm(
    conversation,
    ctx,
    `Enable Voicednut read-only knowledge tools for agent *${escapeMarkdown(normalizedAgentId)}*? This updates the agent’s tools and allows knowledge, runbook, policy, and product-document lookup during calls.`,
    ensureActive,
  );
  if (!shouldInstall) return;
  try {
    const result = await scriptsApiRequest({
      method: 'post',
      url: `/admin/speko/agents/${encodeURIComponent(normalizedAgentId)}/tools/sync-knowledge`,
      data: { confirm_agent_tool_sync: normalizedAgentId },
      headers: {
        'x-admin-token': getAdminTokenForTelegramUser(
          config.admin.namedApiTokensByTelegramUserId,
          ctx.from?.id,
          config.admin.apiToken,
        ),
      },
      retry: { retries: 0 },
    });
    if (typeof ensureActive === 'function') ensureActive();
    const added = Array.isArray(result?.created) ? result.created.length : 0;
    const alreadyPresent = Array.isArray(result?.already_present) ? result.already_present.length : 0;
    await ctx.reply(`✅ Knowledge tools are ready for this agent (${added} added, ${alreadyPresent} already configured).`);
  } catch (error) {
    if (error instanceof OperationCancelledError) throw error;
    await ctx.reply(`${formatScriptsApiError(error, 'Could not configure Speko knowledge tools')} Refresh the agent tool list before retrying if the request timed out.`);
  }
}

async function collectSpekoAgentBinding(conversation, ctx, options = {}, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  let catalog = { agents: [], defaultAgentId: '' };
  try {
    catalog = await fetchSpekoAgentCatalog();
    safeEnsureActive();
  } catch (error) {
    if (error instanceof OperationCancelledError) throw error;
    console.warn('Could not load Speko agents for script binding:', error?.message || error);
    await ctx.reply('⚠️ Speko agents could not be loaded. You can still use the workspace default or save without a pinned agent.');
  }

  const choices = [{ id: 'runtime-default', label: '⚙️ Use workspace default at call time' }];
  if (options.currentAgentId && catalog.agents.some((agent) => agent.id === options.currentAgentId)) {
    choices.unshift({ id: 'keep-current', label: `🔁 Keep current agent (${String(options.currentAgentId).slice(0, 32)})` });
  }
  if (catalog.defaultAgentId) {
    choices.push({ id: 'pinned-default', label: `📌 Pin workspace default (${catalog.defaultAgentId.slice(0, 28)})` });
  }
  catalog.agents.slice(0, 18).forEach((agent) => {
    const index = choices.filter((choice) => choice.id.startsWith('agent-')).length;
    choices.push({ id: `agent-${index}`, label: `🧠 ${String(agent.label || agent.id).slice(0, 52)}` });
  });
  if (String(options.prompt || '').trim()) {
    choices.push({ id: 'create', label: '➕ Create Speko agent from this script' });
  }
  choices.push({ id: 'skip', label: '↩️ Leave current setting' });
  choices.push({ id: 'cancel', label: '❌ Cancel' });

  const selection = await askOptionWithButtons(
    conversation,
    ctx,
    '🧠 *Speko agent for this script*\nChoose an available agent, create one from this script, or use the workspace default.',
    choices,
    { prefix: 'script-speko-agent', columns: 1, ensureActive: safeEnsureActive },
  );
  safeEnsureActive();
  if (!selection || selection.id === 'cancel') return { cancelled: true };
  if (selection.id === 'skip') return { unchanged: true };
  if (selection.id === 'keep-current') {
    await offerSpekoKnowledgeToolsSetup(conversation, ctx, options.currentAgentId, safeEnsureActive);
    return { unchanged: true };
  }
  if (selection.id === 'runtime-default') return { speko_agent_id: null, speko_agent_version: null };
  if (selection.id === 'pinned-default') {
    await offerSpekoKnowledgeToolsSetup(conversation, ctx, catalog.defaultAgentId, safeEnsureActive);
    return { speko_agent_id: catalog.defaultAgentId, speko_agent_version: null };
  }
  if (selection.id.startsWith('agent-')) {
    const index = Number(selection.id.slice('agent-'.length));
    const agentId = Number.isInteger(index) ? catalog.agents[index]?.id : null;
    if (!agentId) return { unchanged: true };
    await offerSpekoKnowledgeToolsSetup(conversation, ctx, agentId, safeEnsureActive);
    return { speko_agent_id: agentId, speko_agent_version: null };
  }
  if (selection.id !== 'create') return { unchanged: true };

  const defaultName = `${String(options.scriptName || 'Call Script').trim().slice(0, 100)} Agent`;
  const nameInput = await promptText(conversation, ctx, '🆕 Enter the Speko agent name.', {
    allowEmpty: false, defaultValue: defaultName, parse: (value) => value.trim(), ensureActive: safeEnsureActive,
  });
  if (!nameInput) return { cancelled: true };
  const name = nameInput === undefined ? defaultName : nameInput;
  const languageInput = await promptText(conversation, ctx, '🌐 Enter the agent language tag (for example, en or en-US).', {
    allowEmpty: false, defaultValue: 'en', parse: (value) => value.trim(), ensureActive: safeEnsureActive,
  });
  if (!languageInput) return { cancelled: true };
  const language = languageInput === undefined ? 'en' : languageInput;
  const optimize = await askOptionWithButtons(conversation, ctx, 'Choose the agent’s optimization target.', [
    { id: 'latency', label: '⚡ Latency' },
    { id: 'quality', label: '✨ Quality' },
    { id: 'cost', label: '💰 Cost' },
    { id: 'cancel', label: '❌ Cancel' },
  ], { prefix: 'script-speko-optimize', columns: 2, ensureActive: safeEnsureActive });
  safeEnsureActive();
  if (!optimize || optimize.id === 'cancel') return { cancelled: true };

  let voice;
  try {
    const voiceData = await scriptsApiRequest({ method: 'get', url: '/admin/speko/tts/voices' });
    const voices = Array.isArray(voiceData?.voices?.voices) ? voiceData.voices.voices : [];
    if (voices.length) {
      const voiceSelection = await askVoiceModelWithPagination(conversation, ctx, {
        prompt: '🎙️ Select a Speko voice for the new agent.',
        models: voices.map((entry) => ({ id: String(entry?.id || '').trim(), gender: 'unknown' })).filter((entry) => entry.id),
        topOptions: [
          { id: 'auto', label: '⚙️ Use workspace default voice' },
          ...(options.scriptVoice && voices.some((entry) => String(entry?.id || '').trim() === options.scriptVoice)
            ? [{ id: 'script', label: `🎤 Use script voice (${options.scriptVoice})` }]
            : []),
        ],
        bottomOptions: [{ id: 'cancel', label: '❌ Cancel' }],
        prefix: 'script-speko-agent-voice',
        ensureActive: safeEnsureActive,
      });
      safeEnsureActive();
      if (!voiceSelection || voiceSelection.id === 'cancel') return { cancelled: true };
      if (voiceSelection.id === 'script') voice = options.scriptVoice;
      else if (voiceSelection.id.startsWith('model:')) voice = voiceSelection.id.slice('model:'.length);
    }
  } catch (error) {
    if (error instanceof OperationCancelledError) throw error;
    console.warn('Speko voice catalog unavailable during agent setup:', error?.message || error);
    await ctx.reply('⚠️ Speko voices could not be loaded. The new agent will use its workspace default voice.');
  }

  const confirmed = await confirm(
    conversation,
    ctx,
    `Create Speko agent *${escapeMarkdown(name)}* from this script? This creates an agent in the Speko workspace; it does not place a call.`,
    safeEnsureActive,
  );
  if (!confirmed) return { cancelled: true };
  try {
    const agent = await createSpekoAgentFromScript({
      name,
      systemPrompt: String(options.prompt || '').trim(),
      ...(voice ? { voice } : {}),
      intent: { language, optimizeFor: optimize.id },
      confirm_create_agent: name,
    }, ctx.from?.id);
    safeEnsureActive();
    if (!agent?.id) throw new Error('Agent creation returned no ID; refresh the agent catalog before retrying.');
    await ctx.reply(`✅ Speko agent created: ${escapeMarkdown(agent.id)}.`);
    await offerSpekoKnowledgeToolsSetup(conversation, ctx, String(agent.id), safeEnsureActive);
    return { speko_agent_id: String(agent.id), speko_agent_version: null };
  } catch (error) {
    if (error instanceof OperationCancelledError) throw error;
    const message = error.response?.data?.uncertain === true ||
      error.response?.data?.error === 'speko_agent_create_outcome_unknown' ||
      (!error.response && Boolean(error.request))
      ? 'No response confirmed Speko agent creation. Refresh the agent list before retrying to avoid duplicates.'
      : formatScriptsApiError(error, 'Failed to create Speko agent');
    await ctx.reply(message);
    return { creationFailed: true };
  }
}

async function collectDigitCaptureConfig(conversation, ctx, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const selection = await askOptionWithButtons(
    conversation,
    ctx,
    '🔢 Add digit capture to this script?',
    [
      { id: 'none', label: '🚫 None' },
      { id: 'otp', label: '🔐 OTP (code)' },
      { id: 'pin', label: '🔑 PIN' },
      { id: 'routing', label: '🏦 Routing number' },
      { id: 'account', label: '🏦 Account number' },
      { id: 'banking', label: '🏦 Banking group (routing + account)' },
      { id: 'card', label: '💳 Card group (card + expiry + zip + cvv)' },
      { id: 'custom', label: '⚙️ Custom profile' }
    ],
    { prefix: 'call-script-capture', columns: 2, ensureActive: safeEnsureActive }
  );

  if (!selection || selection.id === 'none') {
    return {
      requires_otp: false,
      default_profile: null,
      expected_length: null,
      allow_terminator: false,
      terminator_char: null,
      capture_group: null
    };
  }

  const capture = {
    requires_otp: false,
    default_profile: null,
    expected_length: null,
    allow_terminator: false,
    terminator_char: null,
    capture_group: null
  };

  if (selection.id === 'otp') {
    capture.requires_otp = true;
    const length = await promptText(
      conversation,
      ctx,
      '🔢 OTP length (4-8 digits).',
      { allowEmpty: false, parse: (value) => Number(value), ensureActive: safeEnsureActive }
    );
    if (!length || Number.isNaN(length)) return null;
    capture.expected_length = length;
    return capture;
  }

  if (selection.id === 'banking') {
    capture.capture_group = 'banking';
    return capture;
  }
  if (selection.id === 'card') {
    capture.capture_group = 'card';
    return capture;
  }

  if (selection.id === 'custom') {
    const profile = await promptText(
      conversation,
      ctx,
      'Enter a profile id (e.g., routing_number, account_number, card_number, cvv).',
      { allowEmpty: false, parse: (value) => value.trim(), ensureActive: safeEnsureActive }
    );
    if (!profile) return null;
    capture.default_profile = profile;
  } else {
    const profileMap = {
      pin: 'pin',
      routing: 'routing_number',
      account: 'account_number'
    };
    capture.default_profile = profileMap[selection.id] || selection.id;
  }

  const expectedLength = await promptText(
    conversation,
    ctx,
    'Optional expected length (or type skip).',
    { allowEmpty: true, allowSkip: true, parse: (value) => Number(value), ensureActive: safeEnsureActive }
  );
  if (expectedLength === null) return null;
  if (expectedLength !== undefined && !Number.isNaN(expectedLength)) {
    capture.expected_length = expectedLength;
  }

  const allowTerminator = await confirm(conversation, ctx, 'Allow terminator key (#)?', safeEnsureActive);
  capture.allow_terminator = !!allowTerminator;
  if (capture.allow_terminator) {
    const term = await promptText(
      conversation,
      ctx,
      'Terminator key (default #).',
      { allowEmpty: true, allowSkip: true, defaultValue: '#', parse: (value) => value.trim() || '#', ensureActive: safeEnsureActive }
    );
    if (term === null) return null;
    capture.terminator_char = term === undefined ? '#' : term;
  }

  return capture;
}

async function collectCallFlowType(conversation, ctx, defaults = {}, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const currentFlow = normalizeCallScriptFlowType(
    defaults.flow_type || getCallScriptPrimaryFlowType(defaults)
  );
  const currentLabel = currentFlow
    ? getCallScriptFlowLabel(currentFlow)
    : 'Auto-detect';

  const selection = await askOptionWithButtons(
    conversation,
    ctx,
    `🧭 Select call flow type for this script.\n_Current: ${currentLabel}_\n_This controls runtime behavior (for example, digit capture or profile context tools)._`,
    CALL_SCRIPT_FLOW_CREATE_OPTIONS,
    { prefix: 'call-script-flow-type', columns: 1, ensureActive: safeEnsureActive }
  );

  if (!selection || !selection.id) {
    return null;
  }
  if (selection.id === 'auto') {
    return null;
  }
  return normalizeCallScriptFlowType(selection.id);
}

async function fetchCallScripts({ flowType = null } = {}) {
  const params = {};
  if (flowType && flowType !== 'all') {
    params.flow_type = flowType;
  }
  const data = await scriptsApiRequest({
    method: 'get',
    url: '/api/call-scripts',
    params: Object.keys(params).length ? params : undefined
  });
  return data.scripts || [];
}

async function fetchCallScriptById(id) {
  const data = await scriptsApiRequest({ method: 'get', url: `/api/call-scripts/${id}` });
  return data.script;
}

async function fetchInboundDefaultScript() {
  const data = await scriptsApiRequest({ method: 'get', url: '/api/inbound/default-script' });
  return data || {};
}

async function setInboundDefaultScript(scriptId, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'put',
    url: '/api/inbound/default-script',
    data: { script_id: scriptId },
    telegramUserId,
  });
  return data;
}

async function clearInboundDefaultScript(telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'delete',
    url: '/api/inbound/default-script',
    telegramUserId,
  });
  return data;
}

async function createCallScript(payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post', url: '/api/call-scripts', data: payload, telegramUserId,
  });
  return data.script;
}

async function fetchSpekoAgentCatalog() {
  const data = await scriptsApiRequest({ method: 'get', url: '/admin/speko/agents' });
  return normalizeSpekoAgentCatalog(data);
}

async function fetchSpekoAgentDetails(agentId) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}`,
  });
  return data.agent;
}

async function fetchSpekoAgentVersions(agentId) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/versions`,
  });
  if (!Array.isArray(data?.versions)) {
    throw new Error('Speko returned an invalid agent version list.');
  }
  return data.versions;
}

async function fetchSpekoAgentOperations(agentId, limit = 100, offset = 0, activeOnly = false) {
  const data = /** @type {SpekoAgentOperationsResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/operations`,
    params: { limit, offset, ...(activeOnly ? { active_only: 1 } : {}) },
  }));
  if (!Array.isArray(data?.operations)) {
    throw new Error('Speko returned an invalid agent operation list.');
  }
  return data.operations;
}

function hasNamedSpekoReleaseApprovalToken(telegramUserId) {
  return Boolean(getNamedApprovalToken(config.admin.namedApiTokensByTelegramUserId, telegramUserId));
}

async function recordSpekoReleaseApproval(agentId, releaseId, payload, telegramUserId, requestId) {
  return scriptsApiRequest(buildReleaseApprovalRequest({
    agentId,
    releaseId,
    payload,
    telegramUserId,
    requestId,
    tokensByTelegramUserId: config.admin.namedApiTokensByTelegramUserId,
  }));
}

/** @returns {Promise<SpekoReleaseApprovalHistoryResponse>} */
async function fetchSpekoReleaseApprovalHistory(agentId, releaseId, limit = 20, offset = 0) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases/${encodeURIComponent(releaseId)}/approvals`,
    params: { limit, offset },
  });
  if (!Array.isArray(data?.approvals) || !data?.pagination || !Number.isSafeInteger(data.pagination.total)) {
    throw new Error('Speko returned an invalid release approval history.');
  }
  return /** @type {SpekoReleaseApprovalHistoryResponse} */ (data);
}

async function fetchSpekoAgentCalls(agentId, cursor, since) {
  const data = /** @type {SpekoAgentCallsResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/calls`,
    params: {
      limit: 10,
      ...(cursor ? { cursor } : {}),
      ...(since ? { since } : {}),
    },
  }));
  if (!Array.isArray(data?.calls) || (data.next_cursor !== null && typeof data.next_cursor !== 'string')) {
    throw new Error('Speko returned an invalid agent call list.');
  }
  return { calls: data.calls, nextCursor: data.next_cursor };
}

async function fetchSpekoAgentWorkflowGraph(agentId) {
  const data = /** @type {SpekoAgentWorkflowResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/workflow`,
  }));
  const workflow = data?.workflow;
  if (!workflow?.graph || !Array.isArray(workflow.graph.nodes) || !Array.isArray(workflow.graph.edges)
    || typeof workflow.graph.entryNodeId !== 'string' || !Number.isSafeInteger(workflow.version)
    || workflow.version < 1 || !((Number.isSafeInteger(workflow.revision) && workflow.revision >= 0)
      || (typeof workflow.revision === 'string' && workflow.revision.trim()))) {
    throw new Error('Speko returned an invalid agent workflow graph.');
  }
  return workflow;
}

async function fetchSpekoAgentDraftSummary(agentId) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/draft/summary`,
  });
  return data.summary;
}

async function fetchSpekoAgentCatalogValidation(agentId, phoneCall = true) {
  try {
    const data = await scriptsApiRequest({
      method: 'get',
      url: `/admin/speko/agents/${encodeURIComponent(agentId)}/catalog-validation`,
      params: phoneCall ? { phone_call: '1' } : undefined,
    });
    return data.validation;
  } catch (error) {
    if (error.response?.status === 409 && error.response.data?.validation) {
      return error.response.data.validation;
    }
    throw error;
  }
}

async function fetchSpekoAgentTools(agentId, available = true) {
  const data = /** @type {SpekoAgentToolsResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/tools`,
    params: available ? { available: '1' } : undefined,
  }));
  if (!Array.isArray(data?.tools)) {
    throw new Error('Speko returned an invalid agent tool list.');
  }
  return data.tools;
}

async function fetchSpekoVoiceCatalog() {
  const data = await scriptsApiRequest({ method: 'get', url: '/admin/speko/voices' });
  return data.catalog;
}

async function fetchSpekoRouterModels(kind) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: '/admin/speko/models',
    params: kind ? { kind } : undefined,
  });
  const models = Array.isArray(data?.models?.models)
    ? data.models.models
    : data?.models;
  if (!Array.isArray(models)) {
    throw new Error('Speko returned an invalid language-model catalog.');
  }
  return models;
}

async function fetchSpekoAgentEvaluationReports(agentId, versionNumber) {
  const data = /** @type {SpekoAgentEvaluationReportsResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/evaluation-reports`,
    params: versionNumber ? { version_number: versionNumber, limit: 10 } : { limit: 10 },
  }));
  if (!Array.isArray(data?.reports)) {
    throw new Error('Speko returned an invalid evaluation report list.');
  }
  return data.reports;
}

/** @returns {Promise<SpekoAgentEvaluationReportsResponse>} */
async function fetchSpekoAgentEvaluationReportPage(agentId, versionNumber, cursor = null) {
  const data = /** @type {SpekoAgentEvaluationReportsResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/evaluation-reports`,
    params: {
      version_number: versionNumber,
      limit: 50,
      ...(cursor !== null ? { cursor } : {}),
    },
  }));
  if (!Array.isArray(data?.reports)
    || (data.next_cursor !== null && typeof data.next_cursor !== 'string')) {
    throw new Error('Speko returned an invalid evaluation report page.');
  }
  return { reports: data.reports, nextCursor: data.next_cursor };
}

async function fetchSpekoAgentLifecycleEvents(agentId, filters = {}) {
  const data = /** @type {SpekoAgentLifecycleAuditResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: '/admin/speko/agent-lifecycle-audit',
    params: {
      limit: 100,
      agent_id: agentId,
      ...Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== null && value !== undefined && value !== ''),
      ),
    },
  }));
  if (!Array.isArray(data?.events)) {
    throw new Error('The Speko lifecycle audit returned an invalid event list.');
  }
  return data.events;
}

async function recordSpekoAgentReadinessAcknowledgements(agentId, findingKeys, snapshotFingerprint, liveVersion, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/readiness-acknowledgements`,
    data: {
      finding_keys: findingKeys,
      snapshot_fingerprint: snapshotFingerprint,
      ...(Number.isSafeInteger(liveVersion) && liveVersion > 0 ? { live_version: liveVersion } : {}),
    },
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    retry: { retries: 0 },
  });
  return data;
}

async function recordSpekoAgentLifecycleReconciliation(agentId, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/lifecycle-reconciliation`,
    data: payload,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    retry: { retries: 0 },
  });
  return data;
}

async function recordSpekoAgentEvaluationReport(agentId, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/evaluation-reports`,
    data: payload,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    retry: { retries: 0 },
  });
  return data.report;
}

async function fetchSpekoAgentKnowledgeBases(agentId) {
  const data = /** @type {SpekoKnowledgeBasesResponse} */ (await scriptsApiRequest({
    method: 'get',
    url: '/admin/speko/knowledge-bases',
    params: { agentId },
  }));
  if (!Array.isArray(data?.knowledge_bases)) {
    throw new Error('Speko returned an invalid knowledge-base list.');
  }
  return data.knowledge_bases;
}

async function fetchSpekoKnowledgeBaseDetails(knowledgeBaseId) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/admin/speko/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}`,
  });
  return { knowledgeBase: data.knowledge_base, documents: data.documents };
}

async function updateSpekoAgentDraft(
  agentId,
  payload,
  auditReason = 'manual_draft_edit',
  expectedDraftVersion,
  telegramUserId,
) {
  const data = await scriptsApiRequest({
    method: 'put',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/draft`,
    data: {
      ...payload,
      audit_reason: auditReason,
      ...(expectedDraftVersion !== undefined
        ? { expected_draft_version: expectedDraftVersion }
        : {}),
    },
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    retry: { retries: 0 },
  });
  return data.draft;
}

async function deploySpekoAgentDraft(agentId, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/deploy`,
    data: payload,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    includeRequestId: true,
    retry: { retries: 0 },
  });
  return { ...data.deployment, operation_id: data.operation_id || null, request_id: data.request_id };
}

async function previewSpekoAgentRelease(agentId, telegramUserId) {
  const data = await scriptsApiRequest({ method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases`, data: {},
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    includeRequestId: true, retry: { retries: 0 } });
  return data;
}

async function revalidateSpekoAgentRelease(agentId, releaseId, telegramUserId) {
  return scriptsApiRequest({ method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases/${encodeURIComponent(releaseId)}/revalidate`,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    data: {}, includeRequestId: true, retry: { retries: 0 } });
}

async function fetchSpekoReleaseOperations(agentId, releaseId) {
  const data = await scriptsApiRequest(buildReleaseOperationsRequest({ agentId, releaseId }));
  return /** @type {SpekoReleaseOperationHistoryResponse} */ (data).operations;
}

async function reconcileSpekoReleaseOperation(agentId, releaseId, operationId, telegramUserId) {
  return scriptsApiRequest({ method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/releases/${encodeURIComponent(releaseId)}/operations/${encodeURIComponent(operationId)}/reconcile`,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    data: {}, includeRequestId: true, retry: { retries: 0 } });
}

async function rollbackSpekoAgent(agentId, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/admin/speko/agents/${encodeURIComponent(agentId)}/rollback`,
    data: payload,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    includeRequestId: true,
    retry: { retries: 0 },
  });
  return { ...data.rollback, request_id: data.request_id, operation_id: data.operation_id };
}

async function createSpekoAgentFromScript(payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: '/admin/speko/agents',
    data: payload,
    headers: {
      'x-admin-token': getAdminTokenForTelegramUser(
        config.admin.namedApiTokensByTelegramUserId,
        telegramUserId,
        config.admin.apiToken,
      ),
    },
    retry: { retries: 0 },
  });
  return data.agent;
}

async function updateCallScript(id, payload, requestOptions = {}) {
  const data = await scriptsApiRequest({
    ...requestOptions,
    method: 'put',
    url: `/api/call-scripts/${id}`,
    data: payload,
  });
  return data.script;
}

async function deleteCallScript(id, telegramUserId) {
  await scriptsApiRequest({
    method: 'delete', url: `/api/call-scripts/${id}`,
    telegramUserId,
  });
}

async function cloneCallScript(id, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post', url: `/api/call-scripts/${id}/clone`, data: payload, telegramUserId,
  });
  return data.script;
}

async function submitCallScriptForReview(id, expectedVersion, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/call-scripts/${id}/submit-review`,
    data: { expected_version: expectedVersion },
    telegramUserId,
  });
  return data.script;
}

async function reviewCallScript(id, decision, note = null, expectedVersion, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/call-scripts/${id}/review`,
    data: { expected_version: expectedVersion, decision, note },
    telegramUserId,
  });
  return data.script;
}

async function promoteCallScriptLive(id, expectedVersion, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/call-scripts/${id}/promote-live`,
    data: { expected_version: expectedVersion },
    telegramUserId,
  });
  return data.script;
}

async function fetchCallScriptReleaseEvidence(id) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/release-evidence`,
  });
  return data;
}

async function fetchCallScriptReleaseReadiness(id) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/release-readiness`,
  });
  return data;
}

async function fetchCallScriptGovernanceEvents(id) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/governance-events`,
    params: { limit: 50 },
  });
  return data.events || [];
}

async function saveCallScriptReleaseEvidence(id, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'put',
    url: `/api/call-scripts/${id}/release-evidence`,
    data: payload,
    telegramUserId,
    retry: { retries: 0 },
  });
  return data.evidence;
}

async function fetchCallScriptAnalytics(id, hours = 24 * 30) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/analytics`,
    params: { hours },
  });
  return data;
}

async function listCallScriptApiVersions(id) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/versions`,
  });
  return data.versions || [];
}

async function getCallScriptApiVersion(id, version) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/versions/${version}`,
  });
  return data.script;
}

async function diffCallScriptApiVersions(id, fromVersion, toVersion) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/call-scripts/${id}/diff`,
    params: {
      from_version: fromVersion,
      to_version: toVersion,
    },
  });
  return data;
}

async function rollbackCallScriptApiVersion(id, version, expectedVersion, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/call-scripts/${id}/rollback`,
    data: { version, expected_version: expectedVersion },
    telegramUserId,
  });
  return data.script;
}

async function simulateCallScriptApi(id, variables = {}, version = null, telegramUserId) {
  const request = buildCallScriptSimulationRequest(id, variables, version);
  const data = await scriptsApiRequest(
    { ...request, telegramUserId },
  );
  return data.simulation || {};
}

function getCallScriptLifecycleState(script = {}) {
  const raw = script?.lifecycle?.lifecycle_state || script?.lifecycle_state || 'draft';
  return String(raw || 'draft').trim().toLowerCase();
}

function getCallScriptLifecycleBadge(script = {}) {
  const state = getCallScriptLifecycleState(script);
  switch (state) {
    case 'review':
      return '🟠 In Review';
    case 'approved':
      return '✅ Approved';
    case 'live':
      return '🟢 Live';
    default:
      return '📝 Draft';
  }
}

function formatCallScriptSummary(script) {
  const summary = [];
  const flowTypes = getCallScriptFlowTypes(script);
  const objectiveTags = getEffectiveObjectiveTags(script);
  summary.push(`📛 *${escapeMarkdown(script.name)}*`);
  summary.push(`🧾 Lifecycle: ${escapeMarkdown(getCallScriptLifecycleBadge(script))}`);
  if (script?.lifecycle?.review_note) {
    summary.push(`🗒️ Review note: ${escapeMarkdown(String(script.lifecycle.review_note).slice(0, 180))}`);
  }
  summary.push(`🧭 Flow type: ${escapeMarkdown(getCallScriptFlowLabel(flowTypes[0] || 'general'))}`);
  if (flowTypes.length > 1) {
    summary.push(`🗂️ Flow coverage: ${flowTypes.slice(1).map((flow) => escapeMarkdown(getCallScriptFlowLabel(flow))).join(', ')}`);
  }
  summary.push(
    `🏷️ Objective tags: ${escapeMarkdown(objectiveTags.length ? objectiveTags.join(', ') : 'none')}`
  );
  if (script.description) {
    summary.push(`📝 ${escapeMarkdown(script.description)}`);
  }
  if (script.business_id) {
    const business = findBusinessOption(script.business_id);
    summary.push(`🏢 Persona: ${escapeMarkdown(business ? business.label : script.business_id)}`);
  }
  const personaSummary = buildPersonaSummaryFromConfig(script);
  if (personaSummary.length) {
    personaSummary.forEach((line) => summary.push(`• ${escapeMarkdown(line)}`));
  }

  const captureSummary = buildDigitCaptureSummary(script);
  summary.push(`🔢 Digit capture: ${escapeMarkdown(captureSummary)}`);

  if (script.voice_model) {
    summary.push(`🎤 Voice model: ${escapeMarkdown(script.voice_model)}`);
  }
  if (script.speko_agent_id) {
    summary.push(`🧠 Speko agent template: ${escapeMarkdown(script.speko_agent_id)}${script.speko_agent_version ? ` (v${Number(script.speko_agent_version)})` : ''}`);
  }

  const placeholders = new Set([
    ...extractScriptVariables(script.prompt || ''),
    ...extractScriptVariables(script.first_message || '')
  ]);
  if (placeholders.size > 0) {
    summary.push(`🧩 Placeholders: ${Array.from(placeholders).map(escapeMarkdown).join(', ')}`);
  }

  if (script.prompt) {
    const snippet = script.prompt.substring(0, 160);
    summary.push(`📜 Prompt snippet: ${escapeMarkdown(snippet)}${script.prompt.length > 160 ? '…' : ''}`);
  }
  if (script.first_message) {
    const snippet = script.first_message.substring(0, 160);
    summary.push(`🗨️ First message: ${escapeMarkdown(snippet)}${script.first_message.length > 160 ? '…' : ''}`);
  }
  summary.push(
    `📅 Updated: ${escapeMarkdown(new Date(script.updated_at || script.created_at).toLocaleString())}`
  );
  return summary.join('\n');
}

function formatScriptProfileLockState(lockValue) {
  if (lockValue === true) {
    return 'Locked';
  }
  if (lockValue === false) {
    return 'Unlocked';
  }
  return 'Not set';
}

function getExplicitScriptAttachedProfile(script = {}) {
  const explicitProfile =
    script?.attached_profile ||
    script?.call_profile ||
    script?.conversation_profile ||
    null;
  return explicitProfile ? String(explicitProfile).trim() : null;
}

function getScriptProfileLabel(profileType) {
  if (!profileType) {
    return 'none';
  }
  return getCallScriptFlowLabel(profileType);
}

function getCallScriptSupportedProvidersLabel(scriptProfileRouting = {}) {
  if (scriptProfileRouting.primaryFlow === 'payment_collection') {
    return 'Twilio preferred';
  }
  return 'Configured call providers';
}

function buildCallScriptDiagnostics(
  script = {},
  scriptProfileRouting = resolveScriptProfileRouting(script)
) {
  const diagnostics = ['🧪 *Script diagnostics*'];
  const explicitProfile = getExplicitScriptAttachedProfile(script);
  const inferredProfile = !explicitProfile ? scriptProfileRouting.attachedProfile : null;
  const warnings = [...(scriptProfileRouting.warnings || [])];

  if (!explicitProfile && inferredProfile) {
    warnings.push(
      `Profile is inferred from flow metadata (${getScriptProfileLabel(inferredProfile)}) because the script does not declare an explicit attached profile.`
    );
  }

  diagnostics.push(
    `🧭 Primary flow: ${escapeMarkdown(getCallScriptFlowLabel(scriptProfileRouting.primaryFlow))}`
  );
  diagnostics.push(
    `🗂️ Flow types: ${escapeMarkdown(
      scriptProfileRouting.flowTypes.length
        ? scriptProfileRouting.flowTypes.map((flowType) => getCallScriptFlowLabel(flowType)).join(', ')
        : 'none'
    )}`
  );
  diagnostics.push(
    `🏷️ Objective tags: ${escapeMarkdown(
      scriptProfileRouting.objectiveTags.length ? scriptProfileRouting.objectiveTags.join(', ') : 'none'
    )}`
  );
  diagnostics.push(
    `🔒 Attached profile: ${escapeMarkdown(
      explicitProfile ? getScriptProfileLabel(explicitProfile) : 'none'
    )}`
  );
  diagnostics.push(
    `🧠 Inferred profile: ${escapeMarkdown(
      inferredProfile ? getScriptProfileLabel(inferredProfile) : 'none'
    )}`
  );
  diagnostics.push(
    `🔐 Lock state: ${escapeMarkdown(
      formatScriptProfileLockState(scriptProfileRouting.conversationProfileLock)
    )}`
  );
  diagnostics.push(
    `📡 Supported providers: ${escapeMarkdown(
      getCallScriptSupportedProvidersLabel(scriptProfileRouting)
    )}`
  );
  diagnostics.push(
    `⚠️ Warnings: ${escapeMarkdown(warnings.length ? warnings.join(' | ') : 'none')}`
  );

  return diagnostics.join('\n');
}

async function previewCallScript(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const phonePrompt =
    '📞 Enter the test phone number (E.164 format, e.g., +1234567890) to receive a preview call.';
  const testNumber = await promptText(conversation, ctx, phonePrompt, {
    allowEmpty: false,
    ensureActive: safeEnsureActive
  });
  if (!testNumber) {
    await ctx.reply('❌ Preview cancelled.');
    return;
  }

  if (!/^\+[1-9]\d{1,14}$/.test(testNumber)) {
    await ctx.reply('❌ Invalid phone number format. Preview cancelled.');
    return;
  }

  const placeholderSet = new Set();
  extractScriptVariables(script.prompt || '').forEach((token) => placeholderSet.add(token));
  extractScriptVariables(script.first_message || '').forEach((token) => placeholderSet.add(token));

  let prompt = script.prompt;
  let firstMessage = script.first_message;

  if (placeholderSet.size > 0) {
    await ctx.reply('🧩 This script has placeholders. Provide values where needed (type skip to leave unchanged).');
    const values = await collectPlaceholderValues(conversation, ctx, Array.from(placeholderSet), safeEnsureActive);
    if (values === null) {
      await ctx.reply('❌ Preview cancelled.');
      return;
    }
    if (prompt) {
      prompt = replacePlaceholders(prompt, values);
    }
    if (firstMessage) {
      firstMessage = replacePlaceholders(firstMessage, values);
    }
  }

  const payload = {
    number: testNumber,
    user_chat_id: ctx.from.id.toString(),
    idempotency_key: crypto.randomUUID(),
  };
  try {
    const providerStatus = await scriptsApiRequest({
      method: 'get',
      url: '/admin/provider',
      params: { channel: 'call' },
    });
    const provider = String(providerStatus?.provider || '').trim().toLowerCase();
    if (!provider) throw new Error('The API did not report an active call provider.');
    payload.preferred_provider = provider;
    if (provider === 'speko') {
      if (script.speko_agent_id) payload.speko_agent_id = script.speko_agent_id;
      if (script.speko_agent_version) payload.speko_agent_version = script.speko_agent_version;
      if (script.voice_model) {
        const voiceData = await scriptsApiRequest({ method: 'get', url: '/admin/speko/tts/voices' });
        const voices = Array.isArray(voiceData?.voices?.voices) ? voiceData.voices.voices : [];
        if (voices.some((voice) => String(voice?.id || '').trim() === String(script.voice_model).trim())) {
          payload.voice_model = script.voice_model;
        } else {
          await ctx.reply('ℹ️ The script voice is not in the Speko catalog; preview will use the agent/workspace default voice.');
        }
      }
    }
  } catch (error) {
    await ctx.reply(`❌ Preview stopped before submission: ${formatScriptsApiError(error, 'Could not verify provider settings')}`);
    return;
  }
  const scriptProfileRouting = resolveScriptProfileRouting(script);

  if (script.business_id) {
    payload.business_id = script.business_id;
  }
  const persona = script.persona_config || {};
  if (prompt) {
    payload.prompt = prompt;
  }
  if (firstMessage) {
    payload.first_message = firstMessage;
  }
  if (script.voice_model) {
    payload.voice_model = script.voice_model;
  }
  if (persona.purpose) {
    payload.purpose = persona.purpose;
  }
  if (persona.emotion) {
    payload.emotion = persona.emotion;
  }
  if (persona.urgency) {
    payload.urgency = persona.urgency;
  }
  if (persona.technical_level) {
    payload.technical_level = persona.technical_level;
  }
  if (scriptProfileRouting.callProfile) {
    payload.call_profile = scriptProfileRouting.callProfile;
  }
  if (scriptProfileRouting.attachedProfile) {
    payload.attached_profile = scriptProfileRouting.attachedProfile;
  }
  if (scriptProfileRouting.autoAttachProfile !== null && scriptProfileRouting.autoAttachProfile !== undefined) {
    payload.auto_attach_profile = scriptProfileRouting.autoAttachProfile;
  }
  if (scriptProfileRouting.conversationProfile) {
    payload.conversation_profile = scriptProfileRouting.conversationProfile;
  }
  if (scriptProfileRouting.conversationProfileLock !== null && scriptProfileRouting.conversationProfileLock !== undefined) {
    payload.conversation_profile_lock = scriptProfileRouting.conversationProfileLock;
  }
  if (scriptProfileRouting.profileLockMode) {
    payload.profile_lock_mode = scriptProfileRouting.profileLockMode;
  }
  if (scriptProfileRouting.purpose) {
    payload.purpose = scriptProfileRouting.purpose;
  }

  await ctx.reply(buildCallScriptDiagnostics(script, scriptProfileRouting), {
    parse_mode: 'Markdown'
  });

  try {
    await httpClient.post(null, `${config.apiUrl}/outbound-call`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 30000
    });

    await ctx.reply('✅ Preview call launched! You should receive a call shortly.');
  } catch (error) {
    console.error('Failed to launch preview call:', error?.response?.data || error.message);
    await ctx.reply(`❌ Preview failed: ${error?.response?.data?.error || error.message}`);
  }
}

async function createCallScriptFlow(conversation, ctx, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const name = await promptText(
    conversation,
    ctx,
    '🆕 *Script name*\nEnter a unique name for this call script.',
    {
      allowEmpty: false,
      parse: (value) => value.trim(),
      ensureActive: safeEnsureActive
    }
  );

  if (!name) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const flowType = await collectCallFlowType(conversation, ctx, {}, safeEnsureActive);
  const isProfileFlow = PROFILE_FLOW_TYPE_SET.has(flowType);
  const starterTemplate = getCallScriptStarterTemplate(flowType);
  const profileFlowNotice = buildProfileFlowNotice(flowType);
  if (starterTemplate) {
    const flowLabel = getCallScriptFlowLabel(flowType);
    await ctx.reply(
      `🧩 Starter template loaded for ${flowLabel}. Use skip to keep the suggested description, prompt, and opening line.`
    );
  }
  if (profileFlowNotice) {
    await ctx.reply(profileFlowNotice);
  }

  const description = await promptText(
    conversation,
    ctx,
    '📝 Provide an optional description for this script (or type skip).',
    {
      allowEmpty: true,
      allowSkip: true,
      defaultValue: starterTemplate?.description || null,
      parse: (value) => value.trim(),
      ensureActive: safeEnsureActive
    }
  );
  if (description === null) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const personaResult = await collectPersonaConfig(conversation, ctx, {}, { allowCancel: true, ensureActive: safeEnsureActive });
  if (!personaResult) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const promptAndVoice = await collectPromptAndVoice(
    conversation,
    ctx,
    {
      prompt: starterTemplate?.prompt || null,
      first_message: starterTemplate?.first_message || null
    },
    safeEnsureActive
  );
  if (!promptAndVoice) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  let captureConfig = {
    requires_otp: false,
    default_profile: null,
    expected_length: null,
    allow_terminator: false,
    terminator_char: null,
    capture_group: null
  };

  if (isProfileFlow) {
    const addCapture = await confirm(
      conversation,
      ctx,
      'Add optional digit capture settings to this profile-backed script?',
      safeEnsureActive
    );
    if (addCapture) {
      const optionalCaptureConfig = await collectDigitCaptureConfig(conversation, ctx, safeEnsureActive);
      if (!optionalCaptureConfig) {
        await ctx.reply('❌ Script creation cancelled.');
        return;
      }
      captureConfig = optionalCaptureConfig;
    }
  } else {
    captureConfig = await collectDigitCaptureConfig(conversation, ctx, safeEnsureActive);
    if (!captureConfig) {
      await ctx.reply('❌ Script creation cancelled.');
      return;
    }
  }

  if (captureConfig.capture_group) {
    await ctx.reply('ℹ️ Capture groups are guidance-only; the API still infers groups from the prompt text.');
  }

  const objectiveTags = buildObjectiveTagsForFlow(flowType, []);
  const scriptProfileRouting = resolveScriptProfileRouting({
    flow_type: flowType || null,
    objective_tags: objectiveTags,
  });

  const scriptPayload = {
    name,
    description: description === undefined ? null : (description.length ? description : null),
    business_id: personaResult.business_id,
    persona_config: personaResult.persona_config,
    prompt: promptAndVoice.prompt,
    first_message: promptAndVoice.first_message,
    voice_model: promptAndVoice.voice_model || null,
    requires_otp: captureConfig.requires_otp || false,
    default_profile: captureConfig.default_profile || null,
    expected_length: captureConfig.expected_length || null,
    allow_terminator: captureConfig.allow_terminator || false,
    terminator_char: captureConfig.terminator_char || null,
    capture_group: captureConfig.capture_group || null,
    flow_type: flowType || null,
    objective_tags: objectiveTags,
    attached_profile: scriptProfileRouting.attachedProfile || null,
    auto_attach_profile: scriptProfileRouting.autoAttachProfile,
    profile_lock_mode: scriptProfileRouting.profileLockMode || null,
  };

  if (scriptProfileRouting.purpose && scriptPayload.persona_config) {
    scriptPayload.persona_config = {
      ...scriptPayload.persona_config,
      purpose: scriptProfileRouting.purpose
    };
  }

  const validation = validateCallScriptPayload(scriptPayload);
  if (validation.errors.length) {
    await ctx.reply(`❌ Fix the following issues:\n• ${validation.errors.join('\n• ')}`);
    return;
  }
  if (validation.warnings.length) {
    await ctx.reply(`⚠️ Warnings:\n• ${validation.warnings.join('\n• ')}`);
    const proceed = await confirm(conversation, ctx, 'Proceed anyway?', safeEnsureActive);
    if (!proceed) {
      await ctx.reply('❌ Script creation cancelled.');
      return;
    }
  }

  let spekoAgentBinding = {};
  const configureSpekoAgent = await confirm(
    conversation,
    ctx,
    'Would you like to attach an existing Speko agent or create one from this script?',
    safeEnsureActive,
  );
  if (configureSpekoAgent) {
    spekoAgentBinding = await collectSpekoAgentBinding(
      conversation,
      ctx,
      { scriptName: name, prompt: promptAndVoice.prompt, scriptVoice: promptAndVoice.voice_model },
      safeEnsureActive,
    );
    if (spekoAgentBinding.cancelled) {
      await ctx.reply('❌ Script creation cancelled.');
      return;
    }
    if (spekoAgentBinding.creationFailed) {
      const saveWithoutAgent = await confirm(
        conversation,
        ctx,
        'Save this call script without a linked Speko agent?',
        safeEnsureActive,
      );
      if (!saveWithoutAgent) {
        await ctx.reply('❌ Script creation cancelled.');
        return;
      }
      spekoAgentBinding = {};
    } else if (spekoAgentBinding.speko_agent_id !== undefined) {
      scriptPayload.speko_agent_id = spekoAgentBinding.speko_agent_id;
      scriptPayload.speko_agent_version = spekoAgentBinding.speko_agent_version || null;
    }
  }

  try {
    const apiPayload = { ...scriptPayload };
    delete apiPayload.capture_group;
    if (!apiPayload.flow_type) {
      delete apiPayload.flow_type;
    }
    const script = await createCallScript(apiPayload, ctx.from?.id);
    const needsCaptureUpdate = scriptPayload.requires_otp
      || scriptPayload.default_profile
      || scriptPayload.expected_length
      || scriptPayload.allow_terminator
      || scriptPayload.terminator_char;
    if (needsCaptureUpdate) {
      try {
        await updateCallScript(script.id, stripUndefined({
          requires_otp: scriptPayload.requires_otp,
          default_profile: scriptPayload.default_profile,
          expected_length: scriptPayload.expected_length,
          allow_terminator: scriptPayload.allow_terminator,
          terminator_char: scriptPayload.terminator_char,
          expected_version: Number(script.version) || 1,
        }), { telegramUserId: ctx.from?.id });
      } catch (updateError) {
        console.warn('Capture settings update failed:', updateError.message);
      }
    }
    await ctx.reply(`✅ Script *${escapeMarkdown(script.name)}* created successfully!`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to create script:', error);
    const orphanNote = spekoAgentBinding.speko_agent_id
      ? ` Speko agent ${spekoAgentBinding.speko_agent_id} was created separately and remains available to link later.`
      : '';
    await ctx.reply(`${formatScriptsApiError(error, 'Failed to create script')}${orphanNote}`);
  }
}

async function editCallScriptFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const updates = {};

  const name = await promptText(
    conversation,
    ctx,
    '✏️ Update script name (or type skip to keep current).',
    {
      allowEmpty: false,
      allowSkip: true,
      defaultValue: script.name,
      parse: (value) => value.trim(),
      ensureActive: safeEnsureActive
    }
  );
  if (name === null) {
    await ctx.reply('❌ Update cancelled.');
    return;
  }
  if (name !== undefined) {
    if (!name.length) {
      await ctx.reply('❌ Script name cannot be empty.');
      return;
    }
    updates.name = name;
  }

  const description = await promptText(
    conversation,
    ctx,
    '📝 Update description (or type skip).',
    {
      allowEmpty: true,
      allowSkip: true,
      defaultValue: script.description || '',
      parse: (value) => value.trim(),
      ensureActive: safeEnsureActive
    }
  );
  if (description === null) {
    await ctx.reply('❌ Update cancelled.');
    return;
  }
  if (description !== undefined) {
    updates.description = description.length ? description : null;
  }

  const adjustPersona = await confirm(conversation, ctx, 'Would you like to update the persona settings?', safeEnsureActive);
  if (adjustPersona) {
    const personaResult = await collectPersonaConfig(conversation, ctx, script, { allowCancel: true, ensureActive: safeEnsureActive });
    if (!personaResult) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    updates.business_id = personaResult.business_id;
    updates.persona_config = personaResult.persona_config;
  }

  const adjustPrompt = await confirm(conversation, ctx, 'Update prompt, first message, or voice settings?', safeEnsureActive);
  if (adjustPrompt) {
    const promptAndVoice = await collectPromptAndVoice(conversation, ctx, script, safeEnsureActive);
    if (!promptAndVoice) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    updates.prompt = promptAndVoice.prompt;
    updates.first_message = promptAndVoice.first_message;
    updates.voice_model = promptAndVoice.voice_model || null;
  }

  const adjustCapture = await confirm(conversation, ctx, 'Update digit capture settings?', safeEnsureActive);
  if (adjustCapture) {
    const captureConfig = await collectDigitCaptureConfig(conversation, ctx, safeEnsureActive);
    if (!captureConfig) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    updates.requires_otp = captureConfig.requires_otp || false;
    updates.default_profile = captureConfig.default_profile || null;
    updates.expected_length = captureConfig.expected_length || null;
    updates.allow_terminator = captureConfig.allow_terminator || false;
    updates.terminator_char = captureConfig.terminator_char || null;
    updates.capture_group = captureConfig.capture_group || null;
  }

  const adjustFlow = await confirm(conversation, ctx, 'Update flow type settings?', safeEnsureActive);
  if (adjustFlow) {
    const flowType = await collectCallFlowType(conversation, ctx, script, safeEnsureActive);
    updates.flow_type = flowType || null;
    updates.objective_tags = buildObjectiveTagsForFlow(
      flowType,
      Array.isArray(script.objective_tags) ? script.objective_tags : []
    );
    const scriptProfileRouting = resolveScriptProfileRouting({
      flow_type: flowType,
      objective_tags: updates.objective_tags,
    });

    updates.attached_profile = scriptProfileRouting.attachedProfile || null;
    updates.auto_attach_profile = scriptProfileRouting.autoAttachProfile;
    updates.profile_lock_mode = scriptProfileRouting.profileLockMode || null;

    if (scriptProfileRouting.attachedProfile) {
      const flowNotice = buildProfileFlowNotice(flowType);
      if (flowNotice) {
        await ctx.reply(flowNotice);
      }
      updates.persona_config = {
        ...(updates.persona_config || script.persona_config || {}),
        purpose: scriptProfileRouting.purpose
      };
    }
  }

  const merged = { ...script, ...updates };
  const validation = validateCallScriptPayload(merged);
  if (validation.errors.length) {
    await ctx.reply(`❌ Fix the following issues:\n• ${validation.errors.join('\n• ')}`);
    return;
  }
  if (validation.warnings.length) {
    await ctx.reply(`⚠️ Warnings:\n• ${validation.warnings.join('\n• ')}`);
    const proceed = await confirm(conversation, ctx, 'Proceed anyway?', safeEnsureActive);
    if (!proceed) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
  }

  const adjustSpekoAgent = await confirm(
    conversation,
    ctx,
    'Update this script’s linked Speko agent or create one from its prompt?',
    safeEnsureActive,
  );
  if (adjustSpekoAgent) {
    const binding = await collectSpekoAgentBinding(
      conversation,
      ctx,
      {
        scriptName: updates.name || script.name,
        prompt: updates.prompt || script.prompt,
        scriptVoice: updates.voice_model || script.voice_model,
        currentAgentId: script.speko_agent_id || null,
        currentAgentVersion: script.speko_agent_version || null,
      },
      safeEnsureActive,
    );
    if (binding.cancelled) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    if (!binding.unchanged && !binding.creationFailed) {
      updates.speko_agent_id = binding.speko_agent_id;
      updates.speko_agent_version = binding.speko_agent_version || null;
    } else if (binding.creationFailed) {
      const continueWithoutAgent = await confirm(
        conversation,
        ctx,
        'Continue saving other script edits without changing the Speko agent link?',
        safeEnsureActive,
      );
      if (!continueWithoutAgent) {
        await ctx.reply('❌ Update cancelled.');
        return;
      }
    }
  }

  if (Object.keys(updates).length === 0) {
    await ctx.reply('ℹ️ No changes made.');
    return;
  }

  const changedFields = Object.entries(updates)
    .filter(([field, value]) => stableStringify(script[field] ?? null) !== stableStringify(value ?? null))
    .map(([field]) => field);
  if (!changedFields.length) {
    await ctx.reply('ℹ️ No effective changes detected.');
    return;
  }
  const lifecycleState = getCallScriptLifecycleState(script);
  const impactLines = [
    `Script version: v${Number(script.version) || 1} → v${(Number(script.version) || 1) + 1}`,
    `Changed fields: ${changedFields.join(', ')}`,
    `Lifecycle: ${lifecycleState === 'draft' ? 'remains Draft' : `${lifecycleState} resets to Draft`}`,
    'Release evidence for the current version will not apply to the new version.',
  ];
  if (Object.prototype.hasOwnProperty.call(updates, 'speko_agent_id')
    || Object.prototype.hasOwnProperty.call(updates, 'speko_agent_version')) {
    impactLines.push('The script-to-agent binding changes; this will not deploy or mutate the Speko agent.');
  }
  const proceedWithChanges = await confirm(
    conversation,
    ctx,
    `Review change impact before saving:\n${impactLines.map((line) => `• ${line}`).join('\n')}\n\nContinue?`,
    safeEnsureActive,
  );
  if (!proceedWithChanges) {
    await ctx.reply('❌ Update cancelled.');
    return;
  }

  try {
    const apiUpdates = stripUndefined({ ...updates });
    delete apiUpdates.capture_group;
    apiUpdates.expected_version = Number(script.version) || 1;
    if (!apiUpdates.flow_type) {
      delete apiUpdates.flow_type;
    }
    const updated = await updateCallScript(script.id, apiUpdates, { telegramUserId: ctx.from?.id });
    await ctx.reply(`✅ Script *${escapeMarkdown(updated.name)}* updated.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to update script:', error);
    const unattachedAgent = updates.speko_agent_id && updates.speko_agent_id !== script.speko_agent_id
      ? ` Speko agent ${updates.speko_agent_id} remains available in the agent list and can be linked later.`
      : '';
    await ctx.reply(`${formatScriptsApiError(error, 'Failed to update script')}${unattachedAgent}`);
  }
}

async function cloneCallScriptFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const name = await promptText(
    conversation,
    ctx,
    `🆕 Enter a name for the clone of *${escapeMarkdown(script.name)}*.`,
    {
      allowEmpty: false,
      parse: (value) => value.trim(),
      defaultValue: null,
      ensureActive: safeEnsureActive
    }
  );
  if (!name) {
    await ctx.reply('❌ Clone cancelled.');
    return;
  }

  const description = await promptText(
    conversation,
    ctx,
    '📝 Optionally provide a description for the new script (or type skip).',
    {
      allowEmpty: true,
      allowSkip: true,
      defaultValue: script.description || '',
      parse: (value) => value.trim(),
      ensureActive: safeEnsureActive
    }
  );
  if (description === null) {
    await ctx.reply('❌ Clone cancelled.');
    return;
  }

  try {
    const cloned = await cloneCallScript(script.id, {
      name,
      description: description === undefined ? script.description : (description.length ? description : null)
    }, ctx.from?.id);
    await ctx.reply(`✅ Script cloned as *${escapeMarkdown(cloned.name)}*.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to clone script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to clone script'));
  }
}

async function deleteCallScriptFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const confirmed = await confirm(
    conversation,
    ctx,
    `Are you sure you want to delete *${escapeMarkdown(script.name)}*?`,
    safeEnsureActive
  );
  if (!confirmed) {
    await ctx.reply('Deletion cancelled.');
    return;
  }

  try {
    await deleteCallScript(script.id, ctx.from?.id);
    await ctx.reply(`🗑️ Script *${escapeMarkdown(script.name)}* deleted.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to delete script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to delete script'));
  }
}

async function collectCallScriptReleaseEvidence(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const release = await fetchCallScriptReleaseEvidence(script.id);
  safeEnsureActive();
  const version = Number(release.current_script_version);
  if (!Number.isSafeInteger(version) || version !== Number(script.version)) {
    throw new Error('Script version changed. Refresh the script before preparing release evidence.');
  }

  const eligibleRuns = (Array.isArray(release.test_runs) ? release.test_runs : [])
    .filter((run) => (
      run.status === 'passed'
      && run.validation_type === 'template_render'
      && Number(run.template_version) === version
      && Number(run.missing_variable_count) === 0
      && (run.speko_agent_version == null ? null : Number(run.speko_agent_version))
        === (release.expected_agent_version == null ? null : Number(release.expected_agent_version))
    ));
  if (!eligibleRuns.length) {
    await ctx.reply('❌ Run a successful simulation for this exact script and linked-agent version first. Simulations validate template rendering only; they do not evaluate conversation quality.');
    return false;
  }
  const selectedRun = await askOptionWithButtons(
    conversation,
    ctx,
    'Select a completed, passing simulation run for this exact version.',
    [
      ...eligibleRuns.slice(0, 10).map((run) => ({
        id: run.run_id,
        label: `✅ ${run.run_id.slice(0, 8)} · ${new Date(run.created_at).toLocaleString()}`,
      })),
      { id: 'back', label: '⬅️ Cancel' },
    ],
    { prefix: 'call-script-release-test-run', columns: 1, ensureActive: safeEnsureActive },
  );
  if (!selectedRun?.id || selectedRun.id === 'back'
    || !eligibleRuns.some((run) => run.run_id === selectedRun.id)) return false;

  const checks = [
    ['draft_diff_reviewed', 'I reviewed the current script diff.'],
    ['simulation_reviewed', 'I reviewed the test/simulation result for this version.'],
    ['failure_paths_reviewed', 'I checked the expected failure and escalation paths.'],
  ];
  for (const [, prompt] of checks) {
    const confirmed = await confirm(conversation, ctx, prompt, safeEnsureActive);
    if (!confirmed) {
      await ctx.reply('Release evidence was not saved; every checklist item must be confirmed.');
      return false;
    }
  }

  const initialRelease = version === 1;
  let rollbackScriptVersion = null;
  let rollbackAgentVersion = null;
  if (initialRelease) {
    const acknowledged = await confirm(
      conversation,
      ctx,
      'This is the initial script version. Confirm there is no prior script version available for rollback.',
      safeEnsureActive,
    );
    if (!acknowledged) return false;
  } else {
    const options = Array.isArray(release.rollback_versions) ? release.rollback_versions : [];
    if (!options.length) {
      await ctx.reply('❌ No valid prior version is available. Create/repair a version snapshot before review.');
      return false;
    }
    const selection = await askOptionWithButtons(
      conversation,
      ctx,
      'Choose a prior script version as the rollback target.',
      [
        ...options.slice(0, 12).map((entry) => ({
          id: String(entry.version),
          label: `Rollback to v${entry.version}${entry.speko_agent_version ? ` · agent v${entry.speko_agent_version}` : ''}`,
        })),
        { id: 'back', label: '⬅️ Cancel' },
      ],
      { prefix: 'call-script-release-rollback', columns: 2, ensureActive: safeEnsureActive },
    );
    if (!selection || selection.id === 'back') return false;
    rollbackScriptVersion = Number(selection.id);
    const rollback = options.find((entry) => Number(entry.version) === rollbackScriptVersion);
    if (!rollback) {
      await ctx.reply('❌ Invalid rollback target.');
      return false;
    }
    rollbackAgentVersion = rollback.speko_agent_version ?? null;
  }

  const rollbackConfirmed = await confirm(
    conversation,
    ctx,
    initialRelease
      ? 'Confirm the rollback plan is understood for this initial release.'
      : `Confirm script v${rollbackScriptVersion} is an acceptable rollback target.`,
    safeEnsureActive,
  );
  if (!rollbackConfirmed) return false;

  await saveCallScriptReleaseEvidence(script.id, {
    expected_script_version: version,
    test_run_id: selectedRun.id,
    rollback_script_version: rollbackScriptVersion,
    rollback_agent_version: rollbackAgentVersion,
    initial_release_no_rollback: initialRelease,
    checks: Object.fromEntries([...checks, ['rollback_ready', '']].map(([key]) => [key, true])),
  }, ctx.from?.id);
  safeEnsureActive();
  await ctx.reply(`✅ Version-bound release evidence saved for script v${version}.`);
  return true;
}

async function showCallScriptCompatibility(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const agentId = String(script.speko_agent_id || '').trim();
  if (!agentId) {
    await ctx.reply('ℹ️ No Speko agent is linked. Link an agent to run the phone-call compatibility checks.');
    return;
  }
  try {
    const results = await Promise.allSettled([
      fetchSpekoAgentDetails(agentId),
      fetchSpekoAgentVersions(agentId),
      fetchSpekoAgentCatalogValidation(agentId, true),
    ]);
    safeEnsureActive();
    const labels = ['Agent profile', 'Agent versions', 'Phone-call catalog validation'];
    const lines = [`🔎 Compatibility for script v${Number(script.version) || 1} · agent ${agentId}`];
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        lines.push(`${labels[index]}: unavailable (${formatScriptsApiError(result.reason, 'check failed')})`);
      }
    });

    const [profile, versions, validation] = results.map((result) => (
      result.status === 'fulfilled' ? result.value : null
    ));
    const liveVersion = Number(profile?.version_number ?? profile?.versionNumber);
    const pinnedVersion = Number(script.speko_agent_version);
    const pinned = Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0;
    const boundVersion = pinned ? pinnedVersion : liveVersion;
    if (profile) {
      lines.push(`Agent: ${profile.name || agentId}${Number.isSafeInteger(liveVersion) ? ` · live v${liveVersion}` : ''}`);
    } else if (results[0].status === 'fulfilled') {
      lines.push('Agent profile: invalid response');
    }
    if (Array.isArray(versions)) {
      const versionRecord = pinned
        ? versions.find((entry) => Number(entry?.version_number) === pinnedVersion)
        : versions.find((entry) => String(entry?.status || '').toLowerCase() === 'live');
      lines.push(pinned
        ? `Pinned agent version: v${pinnedVersion} ${versionRecord ? '(available)' : '(missing)'}`
        : `Agent binding: follows live version${versionRecord ? ` v${versionRecord.version_number}` : ' (unavailable)'}`);
    } else if (results[1].status === 'fulfilled') {
      lines.push('Agent versions: invalid response');
    }
    const comparisonVersions = [...new Set([boundVersion, liveVersion]
      .filter((version) => Number.isSafeInteger(version) && version > 0))];
    if (comparisonVersions.length) {
      const reportResults = await Promise.allSettled(comparisonVersions.map((version) => (
        fetchSpekoAgentEvaluationReports(agentId, version)
      )));
      safeEnsureActive();
      lines.push(`Script agent binding: ${pinned ? `pinned to v${pinnedVersion}` : 'follows the current live version'}${Number.isSafeInteger(liveVersion) ? ` · current live v${liveVersion}` : ''}`);
      for (const [index, reportResult] of reportResults.entries()) {
        const version = comparisonVersions[index];
        if (reportResult.status === 'rejected') {
          lines.push(`Evaluation v${version}: unavailable (${formatScriptsApiError(reportResult.reason, 'check failed')})`);
          continue;
        }
        const reports = Array.isArray(reportResult.value) ? reportResult.value : [];
        const latest = reports
          .filter((report) => Number(report?.version_number) === version)
          .sort((left, right) => String(right?.reported_at || '').localeCompare(String(left?.reported_at || '')))[0];
        lines.push(latest
          ? `Evaluation v${version}: ${String(latest.outcome || 'unknown')} · ${latest.target || 'target unknown'} · ${latest.verified_by_speko === true ? 'Speko-verified' : 'operator-reported'}${latest.report_id ? ` · ${String(latest.report_id).slice(0, 64)}` : ''}`
          : `Evaluation v${version}: no exact-version report recorded`);
      }
    } else {
      lines.push('Version comparison: unavailable because neither the script binding nor the live profile supplied a valid version number.');
    }
    if (validation && typeof validation === 'object') {
      const checks = Array.isArray(validation.checks)
        ? validation.checks.map((check) => `${check.layer}: ${check.status}`).join(', ')
        : '';
      lines.push(`Current live-agent phone-call compatibility: ${validation.status || 'unknown'}${checks ? ` · ${checks}` : ''}`);
      if (validation.reason) lines.push(`Reason: ${String(validation.reason).slice(0, 240)}`);
    } else if (results[2].status === 'fulfilled') {
      lines.push('Phone-call catalog validation: invalid response');
    }
    lines.push('This checks the current live agent/catalog, not historical pinned configuration; it does not deploy or place a call.');
    await ctx.reply(lines.join('\n'));
  } catch (error) {
    await ctx.reply(formatScriptsApiError(error, 'Compatibility check failed'));
  }
}

async function showCallScriptAnalytics(ctx, script) {
  try {
    const analytics = await fetchCallScriptAnalytics(script.id);
    if (!Array.isArray(analytics?.versions)) {
      throw new Error('Analytics response was invalid.');
    }
    if (!analytics.versions.length) {
      await ctx.reply(`ℹ️ No version cohorts meet the minimum sample of ${analytics.minimum_sample_size || 5} calls.`);
      return;
    }
    const lines = analytics.versions.map((row) => (
      row.outcome_summary_suppressed
        ? `• v${row.script_version}: ${row.calls_total} calls · outcome breakdown suppressed (small subcohort) · disposition coverage ${row.disposition_coverage_rate_pct == null ? 'suppressed' : `${row.disposition_coverage_rate_pct}%`} · avg ${row.average_duration_seconds ?? 'n/a'}s · agent-version metadata ${row.agent_version_metadata_status || 'unknown'}`
        : `• v${row.script_version}: ${row.calls_total} calls · ${row.completed} completed (${row.completion_rate_pct}% of all calls) · ${row.unsuccessful} unsuccessful · disposition coverage ${row.disposition_coverage_rate_pct == null ? 'suppressed' : `${row.disposition_coverage_rate_pct}%`} · avg ${row.average_duration_seconds ?? 'n/a'}s · agent-version metadata ${row.agent_version_metadata_status || 'unknown'}`
    ));
    analytics.versions.forEach((row) => {
      const dispositions = Array.isArray(row.dispositions) ? row.dispositions : [];
      if (dispositions.length) {
        lines.push(`  v${row.script_version} dispositions: ${dispositions.map((entry) => `${entry.disposition} (${entry.calls})`).join(', ')}`);
      } else if (row.disposition_summary_suppressed) {
        lines.push(`  v${row.script_version} disposition breakdown suppressed (small subcohort)`);
      }
      const trends = Array.isArray(row.trends) ? row.trends.slice(-5) : [];
      if (trends.length) {
        lines.push(`  v${row.script_version} recent daily trend: ${trends.map((day) => `${day.day} ${day.calls_total} calls/${day.completion_rate_pct}% complete`).join(' · ')}`);
      } else if (row.trend_suppressed) {
        lines.push(`  v${row.script_version} daily trends suppressed (small subcohort)`);
      }
    });
    await ctx.reply(
      `📊 Privacy-safe call insights (${analytics.window_hours}h)\n${lines.join('\n')}\n${analytics.note || ''}`,
    );
  } catch (error) {
    await ctx.reply(formatScriptsApiError(error, 'Failed to load call insights'));
  }
}

async function showCallScriptReleaseReadiness(ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const readiness = await fetchCallScriptReleaseReadiness(script.id);
    safeEnsureActive();
    const labels = {
      script_prompt_missing: 'Add a system prompt.',
      script_greeting_missing: 'Add a first message/greeting.',
      linked_agent_version_unavailable: 'The linked agent version could not be verified.',
      verified_simulation_run_missing: 'Run a passing simulation for this exact script and agent version.',
      rollback_target_missing: 'No prior script version is available as a rollback target.',
      release_attestations_incomplete_or_stale: 'Complete or refresh the release checklist.',
      release_evidence_validation_unavailable: 'Release evidence could not be validated.',
      linked_agent_catalog_incompatible: 'The linked agent does not currently pass phone-call catalog validation.',
      linked_agent_catalog_validation_unavailable: 'The linked agent catalog check could not be completed.',
    };
    const blockers = Array.isArray(readiness.blockers) ? readiness.blockers : [];
    const lines = [
      `🚦 Release readiness · ${script.name}`,
      `Script v${readiness.script_version} · ${readiness.lifecycle_state}`,
      `Status: ${readiness.readiness_status}`,
      `Next action: ${String(readiness.next_action || 'none').replaceAll('_', ' ')}`,
      `Phone-call compatibility: ${readiness.agent_compatibility?.status || 'unknown'}${Array.isArray(readiness.agent_compatibility?.checks) && readiness.agent_compatibility.checks.length
        ? ` · ${readiness.agent_compatibility.checks.map((check) => `${check.layer}: ${check.status}`).join(', ')}`
        : ''}`,
      `Simulation: ${readiness.verified_simulation
        ? `✅ ${readiness.verified_simulation.run_id} (${readiness.verified_simulation.created_at || 'completed'})`
        : '❌ No matching passing run'}`,
      `Rollback targets: ${readiness.rollback_target_count}`,
      `Evidence: ${readiness.release_evidence_valid ? '✅ current' : '❌ missing/stale'}`,
      readiness.release_evidence
        ? `Checklist: ${Object.entries(readiness.release_evidence.checks || {}).map(([key, confirmed]) => `${key.replaceAll('_', ' ')} ${confirmed ? '✅' : '❌'}`).join(' · ')} · rollback ${readiness.release_evidence.rollback_script_version ?? 'not applicable'}`
        : 'Checklist: not recorded',
      blockers.length
        ? `Blockers:\n${blockers.map((code) => `• ${labels[code] || code}`).join('\n')}`
        : 'No release blockers detected.',
      ...(Array.isArray(readiness.notes) ? readiness.notes : []),
    ];
    await ctx.reply(lines.join('\n'));
  } catch (error) {
    await ctx.reply(formatScriptsApiError(error, 'Failed to load release readiness'));
  }
}

async function showCallScriptGovernanceHistory(ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const events = await fetchCallScriptGovernanceEvents(script.id);
    safeEnsureActive();
    if (!events.length) {
      await ctx.reply('ℹ️ No governance events have been recorded yet.');
      return;
    }
    const lines = events.map((event) => {
      const actor = event.actor_id
        ? `${event.actor_id} (${event.actor_source || 'admin'})`
        : `unattributed (${event.actor_source || 'shared token'})`;
      const testRunId = event.details?.test_run_id
        || event.details?.evidence_snapshot?.test_run_id;
      const runId = testRunId
        ? ` · test ${String(testRunId).slice(0, 8)}`
        : '';
      return `• v${event.script_version} · ${event.event_type} · ${actor} · ${event.created_at || 'time unavailable'}${runId}`;
    });
    await ctx.reply(`🧾 Governance history · ${script.name}\n${lines.join('\n')}`);
  } catch (error) {
    await ctx.reply(formatScriptsApiError(error, 'Failed to load governance history'));
  }
}

async function showCallScriptVersions(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const versions = await listCallScriptApiVersions(script.id);
    safeEnsureActive();
    if (!versions.length) {
      await ctx.reply('ℹ️ No governance versions found yet.');
      return;
    }
    const currentVersion = Number(script.version);
    const lines = versions.map((v) => {
      const reason = v.reason ? ` • ${v.reason}` : '';
      const current = Number(v.version) === currentVersion ? ' • current' : '';
      return `v${v.version}${current} • ${new Date(v.created_at).toLocaleString()}${reason}`;
    });
    await ctx.reply(`🗂️ API versions (restore creates a new Draft version)\n${lines.join('\n')}`);
  } catch (error) {
    console.error('Version list failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to list versions'));
  }
}

async function rollbackCallScriptVersionFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const versions = await listCallScriptApiVersions(script.id);
    safeEnsureActive();
    if (!versions.length) {
      await ctx.reply('ℹ️ No versions available for rollback.');
      return script;
    }
    const options = versions.slice(0, 12).map((v) => ({
      id: String(v.version),
      label: `↩️ Rollback to v${v.version}`
    }));
    options.push({ id: 'back', label: '⬅️ Back' });
    const selection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select a version to rollback to.',
      options,
      { prefix: 'call-script-rollback', columns: 2, ensureActive: safeEnsureActive }
    );
    if (!selection || selection.id === 'back') return script;
    const versionNumber = Number(selection.id);
    if (Number.isNaN(versionNumber)) {
      await ctx.reply('❌ Invalid version selected.');
      return script;
    }
    const currentVersion = Number(script.version);
    const diff = Number.isSafeInteger(currentVersion) && currentVersion > versionNumber
      ? await diffCallScriptApiVersions(script.id, currentVersion, versionNumber)
      : null;
    const changedFields = Array.isArray(diff?.changes)
      ? diff.changes.map((entry) => entry.field).slice(0, 12)
      : [];
    const preview = changedFields.length
      ? `\nFields to restore: ${changedFields.join(', ')}${diff.changes.length > 12 ? ', …' : ''}`
      : '';
    const ok = await confirm(
      conversation,
      ctx,
      `Restore *${escapeMarkdown(script.name)}* from v${currentVersion || 'current'} to v${versionNumber}?${preview}\nThis creates a new script version as Draft; existing history is retained.`,
      safeEnsureActive
    );
    if (!ok) {
      await ctx.reply('Rollback cancelled.');
      return script;
    }
    const updated = await rollbackCallScriptApiVersion(
      script.id,
      versionNumber,
      Number(script.version) || 1,
      ctx.from?.id,
    );
    await ctx.reply(
      `✅ Rolled back to v${versionNumber} (${escapeMarkdown(updated.name)}).`,
      { parse_mode: 'Markdown' }
    );
    return updated || script;
  } catch (error) {
    console.error('Rollback flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to rollback version'));
    return script;
  }
}

async function showCallScriptVersionDiffFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const versions = await listCallScriptApiVersions(script.id);
    safeEnsureActive();
    if (versions.length < 2) {
      await ctx.reply('ℹ️ At least two versions are required to compare changes.');
      return;
    }
    const options = versions.slice(0, 12).map((v) => ({
      id: String(v.version),
      label: `v${v.version}`
    }));
    const fromSelection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select the *from* version.',
      [...options, { id: 'back', label: '⬅️ Back' }],
      { prefix: 'call-script-diff-from', columns: 3, ensureActive: safeEnsureActive }
    );
    if (!fromSelection || fromSelection.id === 'back') return;
    const toSelection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select the *to* version.',
      [...options, { id: 'back', label: '⬅️ Back' }],
      { prefix: 'call-script-diff-to', columns: 3, ensureActive: safeEnsureActive }
    );
    if (!toSelection || toSelection.id === 'back') return;

    const fromVersion = Number(fromSelection.id);
    const toVersion = Number(toSelection.id);
    if (!Number.isFinite(fromVersion) || !Number.isFinite(toVersion) || fromVersion === toVersion) {
      await ctx.reply('❌ Select two different versions to compare.');
      return;
    }

    const diff = await diffCallScriptApiVersions(script.id, fromVersion, toVersion);
    const changes = Array.isArray(diff?.changes) ? diff.changes : [];
    if (!changes.length) {
      await ctx.reply(`ℹ️ No differences between v${fromVersion} and v${toVersion}.`);
      return;
    }
    const lines = changes
      .slice(0, 20)
      .map((entry) => `• *${escapeMarkdown(entry.field)}*: \`${escapeMarkdown(stableStringify(entry.from))}\` → \`${escapeMarkdown(stableStringify(entry.to))}\``);
    await ctx.reply(
      `🧮 Version diff v${fromVersion} → v${toVersion}\n${lines.join('\n')}${changes.length > 20 ? '\n… (truncated)' : ''}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error('Diff flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to diff versions'));
  }
}

async function simulateCallScriptFlow(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  try {
    const versions = await listCallScriptApiVersions(script.id);
    safeEnsureActive();
    let simulationScript = script;
    let simulationVersion = Number(script.version) || null;
    if (versions.length > 0) {
      const options = versions.slice(0, 12).map((entry) => ({
        id: String(entry.version),
        label: Number(entry.version) === simulationVersion
          ? `🟢 Current v${entry.version}`
          : `v${entry.version}`,
      }));
      options.push({ id: 'back', label: '⬅️ Back' });
      const selection = await askOptionWithButtons(
        conversation,
        ctx,
        'Select the immutable script version to simulate.',
        options,
        { prefix: 'call-script-simulate-version', columns: 2, ensureActive: safeEnsureActive }
      );
      if (!selection || selection.id === 'back') return;
      simulationVersion = Number(selection.id);
      if (!Number.isSafeInteger(simulationVersion) || simulationVersion < 1) {
        await ctx.reply('❌ Invalid version selected.');
        return;
      }
      simulationScript = await getCallScriptApiVersion(script.id, simulationVersion);
      safeEnsureActive();
    }
    const placeholders = Array.from(new Set([
      ...extractScriptVariables(simulationScript.prompt || ''),
      ...extractScriptVariables(simulationScript.first_message || '')
    ]));
    let values = {};
    if (placeholders.length > 0) {
      await ctx.reply('🧪 Simulation mode: provide placeholder values (or type skip).');
      const collected = await collectPlaceholderValues(conversation, ctx, placeholders, safeEnsureActive);
      safeEnsureActive();
      if (collected === null) {
        await ctx.reply('❌ Simulation cancelled.');
        return;
      }
      values = collected;
    }
    const simulation = await simulateCallScriptApi(script.id, values, simulationVersion, ctx.from?.id);
    const missing = Array.isArray(simulation.missing_variables)
      ? simulation.missing_variables
      : [];
    const renderedPrompt = String(simulation.rendered_prompt || '').slice(0, 300);
    const renderedFirstMessage = String(simulation.rendered_first_message || '').slice(0, 300);
    await ctx.reply(
      `🧪 Simulation result\n` +
      `Version: v${escapeMarkdown(simulation.script_version || simulation.version || simulationVersion || script.version || 'latest')}\n` +
      `Validation: ${escapeMarkdown(simulation.validation_status || 'unknown')} · run ${escapeMarkdown(simulation.test_run_id || 'not persisted')}\n` +
      `${escapeMarkdown(simulation.validation_note || 'Simulation result')}\n` +
      `Lifecycle: ${escapeMarkdown(getCallScriptLifecycleBadge(simulationScript))}\n` +
      `Missing variables: ${escapeMarkdown(missing.length ? missing.join(', ') : 'none')}\n` +
      `\n📜 Prompt:\n${escapeMarkdown(renderedPrompt)}${String(simulation.rendered_prompt || '').length > 300 ? '…' : ''}\n` +
      `\n🗨️ First message:\n${escapeMarkdown(renderedFirstMessage)}${String(simulation.rendered_first_message || '').length > 300 ? '…' : ''}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error('Simulation flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to simulate script'));
  }
}

async function showCallScriptDetail(conversation, ctx, script, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  let summaryMessage = null;
  let viewing = true;
  try {
    while (viewing) {
      const summary = formatCallScriptSummary(script);
      summaryMessage = await upsertMenuMessage(ctx, summaryMessage, summary, { parse_mode: 'Markdown' });
      const lifecycleState = getCallScriptLifecycleState(script);
      const actions = [
        { id: 'preview', label: '📞 Preview' },
        { id: 'simulate', label: '🧪 Simulate' },
        { id: 'compatibility', label: '🔎 Compatibility' },
        { id: 'analytics', label: '📊 Insights' },
        { id: 'readiness', label: '🚦 Release readiness' },
        { id: 'governance', label: '🧾 Governance history' },
        { id: 'edit', label: '✏️ Edit' },
        { id: 'clone', label: '🧬 Clone' },
        { id: 'versions', label: '🗂️ Versions' },
        { id: 'diff', label: '🧮 Diff' },
        { id: 'rollback', label: '↩️ Rollback' }
      ];
      if (lifecycleState === 'draft') {
        actions.push({ id: 'submit_review', label: '📨 Submit Review' });
      } else if (lifecycleState === 'review') {
        actions.push({ id: 'approve', label: '✅ Approve' });
        actions.push({ id: 'reject', label: '↩️ Reject' });
      } else if (lifecycleState === 'approved') {
        actions.push({ id: 'promote_live', label: '🚀 Promote Live' });
      }
      actions.push({ id: 'delete', label: '🗑️ Delete' });
      actions.push({ id: 'back', label: '⬅️ Back' });

      const action = await askOptionWithButtons(
        conversation,
        ctx,
        'Choose an action for this script.',
        actions,
        {
          prefix: 'call-script-action',
          columns: 2,
          ensureActive: safeEnsureActive,
          keepMessage: summaryMessage
        }
      );

      if (!action?.id) {
        await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
        continue;
      }

      switch (action.id) {
        case 'preview':
          await previewCallScript(conversation, ctx, script, safeEnsureActive);
          break;
        case 'simulate':
          await simulateCallScriptFlow(conversation, ctx, script, safeEnsureActive);
          break;
        case 'compatibility':
          await showCallScriptCompatibility(conversation, ctx, script, safeEnsureActive);
          break;
        case 'analytics':
          await showCallScriptAnalytics(ctx, script);
          break;
        case 'readiness':
          await showCallScriptReleaseReadiness(ctx, script, safeEnsureActive);
          break;
        case 'governance':
          await showCallScriptGovernanceHistory(ctx, script, safeEnsureActive);
          break;
        case 'edit':
          await editCallScriptFlow(conversation, ctx, script, safeEnsureActive);
          try {
            script = await fetchCallScriptById(script.id);
          } catch (error) {
            console.error('Failed to refresh call script after edit:', error);
            await ctx.reply(formatScriptsApiError(error, 'Failed to refresh script details'));
            viewing = false;
          }
          break;
        case 'clone':
          await cloneCallScriptFlow(conversation, ctx, script, safeEnsureActive);
          break;
        case 'versions':
          await showCallScriptVersions(conversation, ctx, script, safeEnsureActive);
          break;
        case 'diff':
          await showCallScriptVersionDiffFlow(conversation, ctx, script, safeEnsureActive);
          break;
        case 'rollback':
          script = await rollbackCallScriptVersionFlow(conversation, ctx, script, safeEnsureActive);
          break;
        case 'submit_review':
          try {
            const evidenceSaved = await collectCallScriptReleaseEvidence(
              conversation,
              ctx,
              script,
              safeEnsureActive,
            );
            if (!evidenceSaved) break;
            script = await submitCallScriptForReview(script.id, Number(script.version) || 1, ctx.from?.id);
            await ctx.reply('✅ Script submitted for review.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to submit review'));
          }
          break;
        case 'approve': {
          const note = await promptText(
            conversation,
            ctx,
            'Optional approval note (type skip to leave blank).',
            { allowEmpty: true, allowSkip: true, parse: (value) => value.trim(), ensureActive: safeEnsureActive }
          );
          if (note === null) {
            await ctx.reply('Approval cancelled.');
            break;
          }
          try {
            script = await reviewCallScript(
              script.id,
              'approve',
              note === undefined ? null : note,
              Number(script.version) || 1,
              ctx.from?.id,
            );
            await ctx.reply('✅ Script approved.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to approve script'));
          }
          break;
        }
        case 'reject': {
          const note = await promptText(
            conversation,
            ctx,
            'Optional rejection note (type skip to use default).',
            { allowEmpty: true, allowSkip: true, parse: (value) => value.trim(), ensureActive: safeEnsureActive }
          );
          if (note === null) {
            await ctx.reply('Rejection cancelled.');
            break;
          }
          try {
            script = await reviewCallScript(
              script.id,
              'reject',
              note === undefined ? null : note,
              Number(script.version) || 1,
              ctx.from?.id,
            );
            await ctx.reply('↩️ Script returned to draft.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to reject script'));
          }
          break;
        }
        case 'promote_live': {
          const ok = await confirm(
            conversation,
            ctx,
            `Promote *${escapeMarkdown(script.name)}* to live?`,
            safeEnsureActive
          );
          if (!ok) {
            await ctx.reply('Promotion cancelled.');
            break;
          }
          try {
            script = await promoteCallScriptLive(script.id, Number(script.version) || 1, ctx.from?.id);
            await ctx.reply('🚀 Script promoted to live.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to promote script'));
          }
          break;
        }
        case 'delete':
          await deleteCallScriptFlow(conversation, ctx, script, safeEnsureActive);
          viewing = false;
          break;
        case 'back':
          viewing = false;
          break;
        default:
          break;
      }
    }
  } finally {
    if (summaryMessage) {
      await dismissMenuMessage(ctx, summaryMessage);
    }
  }
}

async function listCallScriptsFlow(conversation, ctx, ensureActive, options = {}) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  const selectedFlow = normalizeCallScriptFlowType(options.flowType);
  let headerMessage = null;
  try {
    await clearMenuMessages(ctx);
    const scripts = await fetchCallScripts({ flowType: selectedFlow });
    safeEnsureActive();
    const list = Array.isArray(scripts) ? scripts : [];
    const validScripts = list.filter((script) => script && typeof script.id !== 'undefined' && script.id !== null);

    if (!validScripts.length) {
      if (scripts && scripts.length && scripts.some((t) => !t || typeof t.id === 'undefined')) {
        console.warn('Script list contained invalid entries, ignoring malformed records.');
      }
      if (selectedFlow) {
        await ctx.reply(`ℹ️ No call scripts found for flow: ${getCallScriptFlowLabel(selectedFlow)}.`);
      } else {
        await ctx.reply('ℹ️ No call scripts found. Use the create action to add one.');
      }
      return;
    }

    const header = selectedFlow
      ? `☎️ Call Scripts (${getCallScriptFlowLabel(selectedFlow)})`
      : '☎️ Call Scripts';
    headerMessage = await upsertMenuMessage(
      ctx,
      headerMessage,
      `${header}\n\n${validScripts.length} script${validScripts.length === 1 ? '' : 's'} found. Use Search to filter quickly.`
    );

    const selection = await askScriptSelectionWithPagination(
      conversation,
      ctx,
      {
        prompt: 'Choose a call script to manage.',
        items: validScripts,
        prefix: 'call-script-select',
        pageSize: 8,
        ensureActive: safeEnsureActive,
        searchLabel: 'script name or flow',
        getItemId: (script) => String(script.id),
        getItemLabel: (script) => {
          const flowLabel = getCallScriptFlowLabel(getCallScriptPrimaryFlowType(script));
          return `${getCallScriptFlowBadge(script)} ${script.name} · ${flowLabel}`;
        }
      }
    );

    if (!selection || !selection.id) {
      await ctx.reply('❌ No selection received. Please try again.');
      return;
    }

    if (selection.id === 'back') {
      return;
    }

    const scriptId = Number(selection.id);
    if (Number.isNaN(scriptId)) {
      await ctx.reply('❌ Invalid script selection.');
      return;
    }

    try {
      const script = await fetchCallScriptById(scriptId);
      safeEnsureActive();
      if (!script) {
        await ctx.reply('❌ Script not found.');
        return;
      }

      if (headerMessage) {
        await dismissMenuMessage(ctx, headerMessage);
        headerMessage = null;
      }
      await showCallScriptDetail(conversation, ctx, script, safeEnsureActive);
    } catch (error) {
      console.error('Failed to load call script details:', error);
      await ctx.reply(formatScriptsApiError(error, 'Failed to load script details'));
    }
  } catch (error) {
    console.error('Failed to list scripts:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to list call scripts'));
  } finally {
    if (headerMessage) {
      await dismissMenuMessage(ctx, headerMessage);
    }
  }
}

async function inboundDefaultScriptMenu(conversation, ctx, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  let open = true;
  while (open) {
    let current = null;
    try {
      current = await fetchInboundDefaultScript();
      safeEnsureActive();
    } catch (error) {
      console.error('Failed to fetch inbound default script:', error);
      await ctx.reply(formatScriptsApiError(error, 'Failed to load inbound default script'));
      return;
    }

    const currentLabel = current?.mode === 'script' && current?.script
      ? `📥 Current inbound default: ${current.script.name} (ID ${current.script_id})`
      : '📥 Current inbound default: Built-in default';
    const previewLine = current?.mode === 'script' && current?.script?.first_message
      ? `🗨️ First message: ${current.script.first_message.slice(0, 140)}${current.script.first_message.length > 140 ? '…' : ''}`
      : null;

    const action = await askOptionWithButtons(
      conversation,
      ctx,
      `${currentLabel}${previewLine ? `\n${previewLine}` : ''}\n\nChoose an action.`,
      [
        { id: 'set', label: '✅ Set default' },
        { id: 'clear', label: '↩️ Revert to built-in' },
        { id: 'back', label: '⬅️ Back' }
      ],
      { prefix: 'inbound-default', columns: 1, ensureActive: safeEnsureActive }
    );

    if (!action?.id) {
      await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
      continue;
    }

    switch (action.id) {
      case 'set': {
        let scripts;
        try {
          scripts = await fetchCallScripts();
          safeEnsureActive();
        } catch (error) {
          console.error('Failed to fetch call scripts:', error);
          await ctx.reply(formatScriptsApiError(error, 'Failed to load call scripts'));
          break;
        }

        if (!scripts.length) {
          await ctx.reply('ℹ️ No call scripts available. Create one first.');
          break;
        }
        const eligibleScripts = scripts.filter((script) => {
          const state = getCallScriptLifecycleState(script);
          return state === 'approved' || state === 'live';
        });
        if (!eligibleScripts.length) {
          await ctx.reply('ℹ️ No approved/live scripts are available. Approve a script first.');
          break;
        }

        const selection = await askScriptSelectionWithPagination(
          conversation,
          ctx,
          {
            prompt: 'Select a script to use as the inbound default.',
            items: eligibleScripts,
            prefix: 'inbound-default-select',
            pageSize: 8,
            ensureActive: safeEnsureActive,
            searchLabel: 'script name or flow',
            getItemId: (script) => String(script.id),
            getItemLabel: (script) => {
              const flowType = getCallScriptPrimaryFlowType(script);
              return `${getCallScriptFlowBadge(script)} ${script.name} · ${getCallScriptFlowLabel(flowType)} · ${getCallScriptLifecycleBadge(script)}`;
            }
          }
        );

        if (!selection || !selection.id || selection.id === 'back') {
          break;
        }

        const scriptId = Number(selection.id);
        if (Number.isNaN(scriptId)) {
          await ctx.reply('❌ Invalid script selection.');
          break;
        }

        try {
          const result = await setInboundDefaultScript(scriptId, ctx.from?.id);
          safeEnsureActive();
          await ctx.reply(`✅ Inbound default set to ${result?.script?.name || 'selected script'}.`);
        } catch (error) {
          console.error('Failed to set inbound default script:', error);
          await ctx.reply(formatScriptsApiError(error, 'Failed to set inbound default script'));
        }
        break;
      }
      case 'clear':
        try {
          await clearInboundDefaultScript(ctx.from?.id);
          safeEnsureActive();
          await ctx.reply('✅ Inbound default reverted to built-in settings.');
        } catch (error) {
          console.error('Failed to clear inbound default script:', error);
          await ctx.reply(formatScriptsApiError(error, 'Failed to clear inbound default script'));
        }
        break;
      case 'back':
        open = false;
        break;
      default:
        break;
    }
  }
}

async function callScriptsMenu(conversation, ctx, ensureActive) {
  const safeEnsureActive = typeof ensureActive === 'function'
    ? ensureActive
    : () => ensureOperationActive(ctx, getCurrentOpId(ctx));
  let open = true;
  while (open) {
    const action = await askOptionWithButtons(
      conversation,
      ctx,
      '☎️ *Call Script Designer*\nChoose an action.',
      [
        { id: 'list', label: '📄 List scripts' },
        { id: 'create', label: '➕ Create script' },
        { id: 'flow', label: '🧭 List by flow type' },
        { id: 'incoming', label: '📥 Incoming default' },
        { id: 'back', label: '⬅️ Back to Script Designer' }
      ],
      { prefix: 'call-script-main', columns: 1, ensureActive: safeEnsureActive }
    );

    if (!action?.id) {
      await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
      continue;
    }

    switch (action.id) {
      case 'list':
        await listCallScriptsFlow(conversation, ctx, safeEnsureActive);
        break;
      case 'create':
        await createCallScriptFlow(conversation, ctx, safeEnsureActive);
        break;
      case 'flow': {
        const flowSelection = await askOptionWithButtons(
          conversation,
          ctx,
          'Select the flow type to list.',
          [
            ...CALL_SCRIPT_FLOW_FILTER_OPTIONS,
            { id: 'back', label: '⬅️ Back to Call Scripts' }
          ],
          { prefix: 'call-script-flow', columns: 1, ensureActive: safeEnsureActive }
        );
        if (flowSelection?.id && flowSelection.id !== 'back') {
          await listCallScriptsFlow(conversation, ctx, safeEnsureActive, { flowType: flowSelection.id });
        }
        break;
      }
      case 'incoming':
        await inboundDefaultScriptMenu(conversation, ctx, safeEnsureActive);
        break;
      case 'back':
        open = false;
        break;
      default:
        break;
    }
  }
}

/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['SmsScript']} SmsScript */
/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['SmsScriptListResponse']} SmsScriptListResponse */
/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['SmsScriptDetailResponse']} SmsScriptDetailResponse */
/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['CreateSmsScriptRequest']} CreateSmsScriptRequest */
/** @typedef {import('../contracts/generated/botSmsScripts').components['schemas']['UpdateSmsScriptRequest']} UpdateSmsScriptRequest */

/** @param {{ includeContent?: boolean }} [options] @returns {Promise<SmsScript[]>} */
async function fetchSmsScripts({ includeContent = false } = {}) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: '/api/sms/scripts',
    params: {
      include_builtins: true,
      detailed: includeContent
    }
  });

  const custom = (data.scripts || []).map((script) => ({
    ...script,
    is_builtin: !!script.is_builtin,
    metadata: script.metadata || {}
  }));

  const builtin = (data.builtin || []).map((script) => ({
    ...script,
    is_builtin: true,
    metadata: script.metadata || {}
  }));

  return [...custom, ...builtin];
}

/** @param {string} name @param {{ detailed?: boolean }} [options] @returns {Promise<SmsScript|undefined>} */
async function fetchSmsScriptByName(name, { detailed = true } = {}) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/sms/scripts/${encodeURIComponent(name)}`,
    params: { detailed }
  });

  const script = data.script;
  if (script) {
    script.is_builtin = !!script.is_builtin;
    script.metadata = script.metadata || {};
  }
  return script;
}

/** @param {CreateSmsScriptRequest} payload @param {number|string} telegramUserId @returns {Promise<SmsScript>} */
async function createSmsScript(payload, telegramUserId) {
  const data = await scriptsApiRequest({ method: 'post', url: '/api/sms/scripts', data: payload, telegramUserId });
  return data.script;
}

/** @param {string} name @param {UpdateSmsScriptRequest} payload @param {number|string} telegramUserId @returns {Promise<SmsScript>} */
async function updateSmsScript(name, payload, telegramUserId) {
  const data = await scriptsApiRequest({ method: 'put', url: `/api/sms/scripts/${encodeURIComponent(name)}`, data: payload, telegramUserId });
  return data.script;
}

/** @param {string} name @param {number|string} telegramUserId @returns {Promise<void>} */
async function deleteSmsScript(name, telegramUserId) {
  await scriptsApiRequest({ method: 'delete', url: `/api/sms/scripts/${encodeURIComponent(name)}`, telegramUserId });
}

async function requestSmsScriptPreview(name, payload, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/preview`,
    data: payload,
    telegramUserId
  });
  return data.preview;
}

async function submitSmsScriptForReview(name, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/submit-review`,
    data: {},
    telegramUserId,
  });
  return data.script;
}

async function reviewSmsScript(name, decision, note = null, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/review`,
    data: { decision, note },
    telegramUserId,
  });
  return data.script;
}

async function promoteSmsScriptLive(name, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/promote-live`,
    data: {},
    telegramUserId,
  });
  return data.script;
}

async function listSmsScriptApiVersions(name) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/versions`,
  });
  return data.versions || [];
}

async function diffSmsScriptApiVersions(name, fromVersion, toVersion) {
  const data = await scriptsApiRequest({
    method: 'get',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/diff`,
    params: {
      from_version: fromVersion,
      to_version: toVersion,
    },
  });
  return data;
}

async function rollbackSmsScriptApiVersion(name, version, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/rollback`,
    data: { version },
    telegramUserId,
  });
  return data.script;
}

async function simulateSmsScriptApi(name, variables = {}, telegramUserId) {
  const data = await scriptsApiRequest({
    method: 'post',
    url: `/api/sms/scripts/${encodeURIComponent(name)}/simulate`,
    data: { variables },
    telegramUserId,
  });
  return data.simulation || {};
}

function getSmsScriptLifecycleState(script = {}) {
  if (script?.is_builtin) return 'builtin';
  const raw = script?.lifecycle?.lifecycle_state || script?.lifecycle_state || 'draft';
  return String(raw || 'draft').trim().toLowerCase();
}

function getSmsScriptLifecycleBadge(script = {}) {
  if (script?.is_builtin) {
    return 'Built-in';
  }
  const state = getSmsScriptLifecycleState(script);
  switch (state) {
    case 'review':
      return 'In Review';
    case 'approved':
      return 'Approved';
    case 'live':
      return 'Live';
    default:
      return 'Draft';
  }
}

function formatSmsScriptSummary(script) {
  const summary = [];
  summary.push(`${script.is_builtin ? '📦' : '📛'} *${escapeMarkdown(script.name)}*`);
  if (script.description) {
    summary.push(`📝 ${escapeMarkdown(script.description)}`);
  }
  summary.push(script.is_builtin ? '🏷️ Type: Built-in (read-only)' : '🏷️ Type: Custom script');
  if (!script.is_builtin) {
    summary.push(`🧾 Lifecycle: ${escapeMarkdown(getSmsScriptLifecycleBadge(script))}`);
    if (script?.lifecycle?.review_note) {
      summary.push(`🗒️ Review note: ${escapeMarkdown(String(script.lifecycle.review_note).slice(0, 180))}`);
    }
  }

  const personaSummary = buildPersonaSummaryFromOverrides(script.metadata?.persona);
  if (personaSummary.length) {
    personaSummary.forEach((line) => summary.push(`• ${escapeMarkdown(line)}`));
  }

  const placeholders = extractScriptVariables(script.content || '');
  if (placeholders.length) {
    summary.push(`🧩 Placeholders: ${placeholders.map(escapeMarkdown).join(', ')}`);
  }

  if (script.content) {
    const snippet = script.content.substring(0, 160);
    summary.push(`💬 Preview: ${escapeMarkdown(snippet)}${script.content.length > 160 ? '…' : ''}`);
  }

  summary.push(
    `📅 Updated: ${escapeMarkdown(new Date(script.updated_at || script.created_at).toLocaleString())}`
  );

  return summary.join('\n');
}

async function createSmsScriptFlow(conversation, ctx) {
  const name = await promptText(
    conversation,
    ctx,
    '🆕 *Script name*\nUse lowercase letters, numbers, dashes, or underscores.',
    {
      allowEmpty: false,
      parse: (value) => {
        const trimmed = value.trim().toLowerCase();
        if (!/^[a-z0-9_-]+$/.test(trimmed)) {
          throw new Error('Use only letters, numbers, underscores, or dashes.');
        }
        return trimmed;
      }
    }
  );
  if (!name) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const description = await promptText(
    conversation,
    ctx,
    '📝 Optional description (or type skip).',
    { allowEmpty: true, allowSkip: true, parse: (value) => value.trim() }
  );
  if (description === null) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const content = await promptText(
    conversation,
    ctx,
    '💬 Provide the SMS content. You can include placeholders like {code}.',
    { allowEmpty: false, parse: (value) => value.trim() }
  );
  if (!content) {
    await ctx.reply('❌ Script creation cancelled.');
    return;
  }

  const metadata = {};
  const configurePersona = await confirm(conversation, ctx, 'Add persona guidance for this script?');
  if (configurePersona) {
    const personaResult = await collectPersonaConfig(conversation, ctx, {}, { allowCancel: true });
    if (!personaResult) {
      await ctx.reply('❌ Script creation cancelled.');
      return;
    }
    const overrides = toPersonaOverrides(personaResult);
    if (overrides) {
      metadata.persona = overrides;
    }
  }

  const payload = {
    name,
    description: description === undefined ? null : (description.length ? description : null),
    content,
    metadata: Object.keys(metadata).length ? metadata : undefined,
    created_by: ctx.from.id.toString()
  };

  try {
    const script = await createSmsScript(payload, ctx.from?.id);
    await ctx.reply(`✅ SMS script *${escapeMarkdown(script.name)}* created.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to create SMS script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to create SMS script'));
  }
}

async function editSmsScriptFlow(conversation, ctx, script) {
  if (script.is_builtin) {
    await ctx.reply('ℹ️ Built-in scripts are read-only. Clone the script to modify it.');
    return;
  }

  const updates = { updated_by: ctx.from.id.toString() };

  const description = await promptText(
    conversation,
    ctx,
    '📝 Update description (or type skip).',
    { allowEmpty: true, allowSkip: true, defaultValue: script.description || '', parse: (value) => value.trim() }
  );
  if (description === null) {
    await ctx.reply('❌ Update cancelled.');
    return;
  }
  if (description !== undefined) {
    updates.description = description.length ? description : null;
  }

  const updateContent = await confirm(conversation, ctx, 'Update the SMS content?');
  if (updateContent) {
    const content = await promptText(
      conversation,
      ctx,
      '💬 Enter the new SMS content.',
      { allowEmpty: false, defaultValue: script.content, parse: (value) => value.trim() }
    );
    if (!content) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    updates.content = content;
  }

  const adjustPersona = await confirm(conversation, ctx, 'Update persona guidance for this script?');
  if (adjustPersona) {
    const personaResult = await collectPersonaConfig(conversation, ctx, {}, { allowCancel: true });
    if (!personaResult) {
      await ctx.reply('❌ Update cancelled.');
      return;
    }
    const overrides = toPersonaOverrides(personaResult);
    const metadata = { ...(script.metadata || {}) };
    if (overrides) {
      metadata.persona = overrides;
    } else {
      delete metadata.persona;
    }
    updates.metadata = metadata;
  } else if (script.metadata?.persona) {
    const clearPersona = await confirm(conversation, ctx, 'Remove existing persona guidance?');
    if (clearPersona) {
      const metadata = { ...(script.metadata || {}) };
      delete metadata.persona;
      updates.metadata = metadata;
    }
  }

  const updateKeys = Object.keys(updates).filter((key) => key !== 'updated_by');
  if (!updateKeys.length) {
    await ctx.reply('ℹ️ No changes made.');
    return;
  }

  try {
    const updated = await updateSmsScript(script.name, stripUndefined(updates), ctx.from?.id);
    await ctx.reply(`✅ SMS script *${escapeMarkdown(updated.name)}* updated.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to update SMS script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to update SMS script'));
  }
}

async function cloneSmsScriptFlow(conversation, ctx, script) {
  const name = await promptText(
    conversation,
    ctx,
    `🆕 Enter a name for the clone of *${escapeMarkdown(script.name)}*.`,
    {
      allowEmpty: false,
      parse: (value) => {
        const trimmed = value.trim().toLowerCase();
        if (!/^[a-z0-9_-]+$/.test(trimmed)) {
          throw new Error('Use only letters, numbers, underscores, or dashes.');
        }
        return trimmed;
      }
    }
  );
  if (!name) {
    await ctx.reply('❌ Clone cancelled.');
    return;
  }

  const description = await promptText(
    conversation,
    ctx,
    '📝 Optional description for the cloned script (or type skip).',
    { allowEmpty: true, allowSkip: true, defaultValue: script.description || '', parse: (value) => value.trim() }
  );
  if (description === null) {
    await ctx.reply('❌ Clone cancelled.');
    return;
  }

  const payload = {
    name,
    description: description === undefined ? script.description : (description.length ? description : null),
    content: script.content,
    metadata: script.metadata,
    created_by: ctx.from.id.toString()
  };

  try {
    const cloned = await createSmsScript(payload, ctx.from?.id);
    await ctx.reply(`✅ Script cloned as *${escapeMarkdown(cloned.name)}*.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to clone SMS script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to clone SMS script'));
  }
}

async function deleteSmsScriptFlow(conversation, ctx, script) {
  if (script.is_builtin) {
    await ctx.reply('ℹ️ Built-in scripts cannot be deleted.');
    return;
  }

  const confirmed = await confirm(conversation, ctx, `Delete SMS script *${escapeMarkdown(script.name)}*?`);
  if (!confirmed) {
    await ctx.reply('Deletion cancelled.');
    return;
  }

  try {
    await deleteSmsScript(script.name, ctx.from?.id);
    await ctx.reply(`🗑️ Script *${escapeMarkdown(script.name)}* deleted.`, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('Failed to delete SMS script:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to delete SMS script'));
  }
}

async function showSmsScriptVersions(conversation, ctx, script) {
  try {
    const versions = await listSmsScriptApiVersions(script.name);
    if (!versions.length) {
      await ctx.reply('ℹ️ No governance versions found yet.');
      return;
    }
    const lines = versions.map((v) => {
      const reason = v.reason ? ` • ${v.reason}` : '';
      return `v${v.version} • ${new Date(v.created_at).toLocaleString()}${reason}`;
    });
    await ctx.reply(`🗂️ API versions\n${lines.join('\n')}`);
  } catch (error) {
    console.error('SMS version list failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to list versions'));
  }
}

async function rollbackSmsScriptVersionFlow(conversation, ctx, script) {
  try {
    const versions = await listSmsScriptApiVersions(script.name);
    if (!versions.length) {
      await ctx.reply('ℹ️ No versions available for rollback.');
      return script;
    }
    const options = versions.slice(0, 12).map((v) => ({
      id: String(v.version),
      label: `↩️ Rollback to v${v.version}`
    }));
    options.push({ id: 'back', label: '⬅️ Back' });
    const selection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select a version to rollback to.',
      options,
      { prefix: 'sms-script-rollback', columns: 2 }
    );
    if (!selection || selection.id === 'back') return script;
    const versionNumber = Number(selection.id);
    if (Number.isNaN(versionNumber)) {
      await ctx.reply('❌ Invalid version selected.');
      return script;
    }
    const ok = await confirm(
      conversation,
      ctx,
      `Rollback *${escapeMarkdown(script.name)}* to v${versionNumber}?`
    );
    if (!ok) {
      await ctx.reply('Rollback cancelled.');
      return script;
    }
    const updated = await rollbackSmsScriptApiVersion(script.name, versionNumber, ctx.from?.id);
    await ctx.reply(
      `✅ Rolled back to v${versionNumber} (${escapeMarkdown(updated.name)}).`,
      { parse_mode: 'Markdown' }
    );
    return updated || script;
  } catch (error) {
    console.error('SMS rollback flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to rollback version'));
    return script;
  }
}

async function showSmsScriptVersionDiffFlow(conversation, ctx, script) {
  try {
    const versions = await listSmsScriptApiVersions(script.name);
    if (versions.length < 2) {
      await ctx.reply('ℹ️ At least two versions are required to compare changes.');
      return;
    }
    const options = versions.slice(0, 12).map((v) => ({
      id: String(v.version),
      label: `v${v.version}`
    }));
    const fromSelection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select the *from* version.',
      [...options, { id: 'back', label: '⬅️ Back' }],
      { prefix: 'sms-script-diff-from', columns: 3 }
    );
    if (!fromSelection || fromSelection.id === 'back') return;
    const toSelection = await askOptionWithButtons(
      conversation,
      ctx,
      'Select the *to* version.',
      [...options, { id: 'back', label: '⬅️ Back' }],
      { prefix: 'sms-script-diff-to', columns: 3 }
    );
    if (!toSelection || toSelection.id === 'back') return;
    const fromVersion = Number(fromSelection.id);
    const toVersion = Number(toSelection.id);
    if (!Number.isFinite(fromVersion) || !Number.isFinite(toVersion) || fromVersion === toVersion) {
      await ctx.reply('❌ Select two different versions to compare.');
      return;
    }
    const diff = await diffSmsScriptApiVersions(script.name, fromVersion, toVersion);
    const changes = Array.isArray(diff?.changes) ? diff.changes : [];
    if (!changes.length) {
      await ctx.reply(`ℹ️ No differences between v${fromVersion} and v${toVersion}.`);
      return;
    }
    const lines = changes
      .slice(0, 20)
      .map((entry) => `• *${escapeMarkdown(entry.field)}*: \`${escapeMarkdown(stableStringify(entry.from))}\` → \`${escapeMarkdown(stableStringify(entry.to))}\``);
    await ctx.reply(
      `🧮 Version diff v${fromVersion} → v${toVersion}\n${lines.join('\n')}${changes.length > 20 ? '\n… (truncated)' : ''}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error('SMS diff flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to diff versions'));
  }
}

async function simulateSmsScriptFlow(conversation, ctx, script) {
  try {
    const placeholders = extractScriptVariables(script.content || '');
    let values = {};
    if (placeholders.length > 0) {
      await ctx.reply('🧪 Simulation mode: provide placeholder values (or type skip).');
      const collected = await collectPlaceholderValues(conversation, ctx, placeholders);
      if (collected === null) {
        await ctx.reply('❌ Simulation cancelled.');
        return;
      }
      values = collected;
    }
    const simulation = await simulateSmsScriptApi(script.name, values, ctx.from?.id);
    const missing = Array.isArray(simulation.missing_variables)
      ? simulation.missing_variables
      : [];
    const renderedContent = String(simulation.rendered_content || '').slice(0, 450);
    await ctx.reply(
      `🧪 Simulation result\n` +
      `Lifecycle: ${escapeMarkdown(getSmsScriptLifecycleBadge(script))}\n` +
      `Missing variables: ${escapeMarkdown(missing.length ? missing.join(', ') : 'none')}\n` +
      `\n💬 Content:\n${escapeMarkdown(renderedContent)}${String(simulation.rendered_content || '').length > 450 ? '…' : ''}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error('SMS simulation flow failed:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to simulate script'));
  }
}

async function previewSmsScript(conversation, ctx, script) {
  const to = await promptText(
    conversation,
    ctx,
    '📱 Enter the destination number (E.164 format, e.g., +1234567890).',
    { allowEmpty: false, parse: (value) => value.trim() }
  );
  if (!to) {
    await ctx.reply('❌ Preview cancelled.');
    return;
  }

  if (!/^\+[1-9]\d{1,14}$/.test(to)) {
    await ctx.reply('❌ Invalid phone number format. Preview cancelled.');
    return;
  }

  const placeholders = extractScriptVariables(script.content || '');
  let variables = {};
  if (placeholders.length > 0) {
    await ctx.reply('🧩 This script includes placeholders. Provide values or type skip to leave unchanged.');
    const values = await collectPlaceholderValues(conversation, ctx, placeholders);
    if (values === null) {
      await ctx.reply('❌ Preview cancelled.');
      return;
    }
    variables = values;
  }

  const payload = {
    to,
    variables,
    persona_overrides: script.metadata?.persona
  };

  if (!Object.keys(variables).length) {
    payload.variables = {};
  }

  if (!payload.persona_overrides) {
    delete payload.persona_overrides;
  }

  try {
    const preview = await requestSmsScriptPreview(script.name, payload, ctx.from?.id);
    const snippet = preview.content.substring(0, 200);
    await ctx.reply(
      `✅ Preview SMS sent!\n\n📱 To: ${preview.to}\n🆔 Message SID: \`${preview.message_sid}\`\n💬 Content: ${escapeMarkdown(snippet)}${preview.content.length > 200 ? '…' : ''}`,
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    console.error('Failed to send SMS preview:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to send SMS preview'));
  }
}

async function showSmsScriptDetail(conversation, ctx, script) {
  let summaryMessage = null;
  let viewing = true;
  try {
    while (viewing) {
      const summary = formatSmsScriptSummary(script);
      summaryMessage = await upsertMenuMessage(ctx, summaryMessage, summary, { parse_mode: 'Markdown' });

      const actions = [
        { id: 'preview', label: '📲 Preview' },
        { id: 'simulate', label: '🧪 Simulate' },
        { id: 'clone', label: '🧬 Clone' }
      ];

      if (!script.is_builtin) {
        const lifecycleState = getSmsScriptLifecycleState(script);
        actions.splice(2, 0, { id: 'edit', label: '✏️ Edit' });
        actions.splice(3, 0, { id: 'versions', label: '🗂️ Versions' });
        actions.splice(4, 0, { id: 'diff', label: '🧮 Diff' });
        actions.splice(5, 0, { id: 'rollback', label: '↩️ Rollback' });
        if (lifecycleState === 'draft') {
          actions.push({ id: 'submit_review', label: '📨 Submit Review' });
        } else if (lifecycleState === 'review') {
          actions.push({ id: 'approve', label: '✅ Approve' });
          actions.push({ id: 'reject', label: '↩️ Reject' });
        } else if (lifecycleState === 'approved') {
          actions.push({ id: 'promote_live', label: '🚀 Promote Live' });
        }
        actions.push({ id: 'delete', label: '🗑️ Delete' });
      }

      actions.push({ id: 'back', label: '⬅️ Back' });

      const action = await askOptionWithButtons(
        conversation,
        ctx,
        'Choose an action for this SMS script.',
        actions,
        {
          prefix: 'sms-script-action',
          columns: 2,
          keepMessage: summaryMessage
        }
      );

      if (!action?.id) {
        await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
        continue;
      }

      switch (action.id) {
        case 'preview':
          await previewSmsScript(conversation, ctx, script);
          break;
        case 'simulate':
          await simulateSmsScriptFlow(conversation, ctx, script);
          break;
        case 'edit':
          await editSmsScriptFlow(conversation, ctx, script);
          try {
            script = await fetchSmsScriptByName(script.name, { detailed: true });
          } catch (error) {
            console.error('Failed to refresh SMS script after edit:', error);
            await ctx.reply(formatScriptsApiError(error, 'Failed to refresh script details'));
            viewing = false;
          }
          break;
        case 'clone':
          await cloneSmsScriptFlow(conversation, ctx, script);
          break;
        case 'versions':
          await showSmsScriptVersions(conversation, ctx, script);
          break;
        case 'diff':
          await showSmsScriptVersionDiffFlow(conversation, ctx, script);
          break;
        case 'rollback':
          script = await rollbackSmsScriptVersionFlow(conversation, ctx, script);
          break;
        case 'submit_review':
          try {
            script = await submitSmsScriptForReview(script.name, ctx.from?.id);
            await ctx.reply('✅ SMS script submitted for review.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to submit review'));
          }
          break;
        case 'approve': {
          const note = await promptText(
            conversation,
            ctx,
            'Optional approval note (type skip to leave blank).',
            { allowEmpty: true, allowSkip: true, parse: (value) => value.trim() }
          );
          if (note === null) {
            await ctx.reply('Approval cancelled.');
            break;
          }
          try {
            script = await reviewSmsScript(
              script.name,
              'approve',
              note === undefined ? null : note,
              ctx.from?.id
            );
            await ctx.reply('✅ SMS script approved.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to approve script'));
          }
          break;
        }
        case 'reject': {
          const note = await promptText(
            conversation,
            ctx,
            'Optional rejection note (type skip to use default).',
            { allowEmpty: true, allowSkip: true, parse: (value) => value.trim() }
          );
          if (note === null) {
            await ctx.reply('Rejection cancelled.');
            break;
          }
          try {
            script = await reviewSmsScript(
              script.name,
              'reject',
              note === undefined ? null : note,
              ctx.from?.id
            );
            await ctx.reply('↩️ SMS script returned to draft.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to reject script'));
          }
          break;
        }
        case 'promote_live': {
          const ok = await confirm(
            conversation,
            ctx,
            `Promote *${escapeMarkdown(script.name)}* to live?`
          );
          if (!ok) {
            await ctx.reply('Promotion cancelled.');
            break;
          }
          try {
            script = await promoteSmsScriptLive(script.name, ctx.from?.id);
            await ctx.reply('🚀 SMS script promoted to live.');
          } catch (error) {
            await ctx.reply(formatScriptsApiError(error, 'Failed to promote script'));
          }
          break;
        }
        case 'delete':
          await deleteSmsScriptFlow(conversation, ctx, script);
          viewing = false;
          break;
        case 'back':
          viewing = false;
          break;
        default:
          break;
      }
    }
  } finally {
    if (summaryMessage) {
      await dismissMenuMessage(ctx, summaryMessage);
    }
  }
}

async function listSmsScriptsFlow(conversation, ctx) {
  let headerMessage = null;
  try {
    await clearMenuMessages(ctx);
    const scripts = await fetchSmsScripts();
    if (!scripts.length) {
      await ctx.reply('ℹ️ No SMS scripts found. Use the create action to add one.');
      return;
    }

    const customCount = scripts.filter((script) => !script.is_builtin).length;
    const builtinCount = scripts.length - customCount;
    headerMessage = await upsertMenuMessage(
      ctx,
      headerMessage,
      `💬 SMS Scripts\n\n${scripts.length} script${scripts.length === 1 ? '' : 's'} found (${customCount} custom, ${builtinCount} built-in). Use Search to filter quickly.`
    );

    const selection = await askScriptSelectionWithPagination(
      conversation,
      ctx,
      {
        prompt: 'Choose an SMS script to manage.',
        items: scripts,
        prefix: 'sms-script-select',
        pageSize: 8,
        searchLabel: 'script name',
        getItemId: (script) => script.name,
        getItemLabel: (script) => {
          const lifecycleLabel = script.is_builtin
            ? 'Built-in'
            : getSmsScriptLifecycleBadge(script);
          return `${script.is_builtin ? '📦' : '📝'} ${script.name}${script.description ? ` · ${script.description}` : ''} · ${lifecycleLabel}`;
        }
      }
    );

    if (!selection || selection.id === 'back') {
      return;
    }

    try {
      const script = await fetchSmsScriptByName(selection.id, { detailed: true });
      if (!script) {
        await ctx.reply('❌ Script not found.');
        return;
      }

      if (headerMessage) {
        await dismissMenuMessage(ctx, headerMessage);
        headerMessage = null;
      }
      await showSmsScriptDetail(conversation, ctx, script);
    } catch (error) {
      console.error('Failed to load SMS script details:', error);
      await ctx.reply(formatScriptsApiError(error, 'Failed to load script details'));
    }
  } catch (error) {
    console.error('Failed to list SMS scripts:', error);
    await ctx.reply(formatScriptsApiError(error, 'Failed to list SMS scripts'));
  } finally {
    if (headerMessage) {
      await dismissMenuMessage(ctx, headerMessage);
    }
  }
}

async function smsScriptsMenu(conversation, ctx) {
  let open = true;
  while (open) {
    const action = await askOptionWithButtons(
      conversation,
      ctx,
      '💬 *SMS Script Designer*\nChoose an action.',
      [
        { id: 'list', label: '📄 List scripts' },
        { id: 'create', label: '➕ Create script' },
        { id: 'back', label: '⬅️ Back to Script Designer' }
      ],
      { prefix: 'sms-script-main', columns: 1 }
    );

    if (!action?.id) {
      await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
      continue;
    }

    switch (action.id) {
      case 'list':
        await listSmsScriptsFlow(conversation, ctx);
        break;
      case 'create':
        await createSmsScriptFlow(conversation, ctx);
        break;
      case 'back':
        open = false;
        break;
      default:
        break;
    }
  }
}

const agentFlowsMenu = createAgentFlowsMenu({
  fetchAgentCatalog: fetchSpekoAgentCatalog,
  fetchAgentDetails: fetchSpekoAgentDetails,
  fetchAgentVersions: fetchSpekoAgentVersions,
  fetchAgentOperations: fetchSpekoAgentOperations,
  hasNamedReleaseApprovalToken: hasNamedSpekoReleaseApprovalToken,
  recordReleaseApproval: recordSpekoReleaseApproval,
  fetchReleaseApprovalHistory: fetchSpekoReleaseApprovalHistory,
  fetchAgentCalls: fetchSpekoAgentCalls,
  fetchDraftSummary: fetchSpekoAgentDraftSummary,
  previewAgentRelease: previewSpekoAgentRelease,
  revalidateAgentRelease: revalidateSpekoAgentRelease,
  fetchReleaseOperations: fetchSpekoReleaseOperations,
  reconcileReleaseOperation: reconcileSpekoReleaseOperation,
  fetchVoiceCatalog: fetchSpekoVoiceCatalog,
  fetchModelCatalog: fetchSpekoRouterModels,
  fetchCatalogValidation: fetchSpekoAgentCatalogValidation,
  fetchAgentTools: (agentId) => fetchSpekoAgentTools(agentId, false),
  fetchAvailableAgentTools: (agentId) => fetchSpekoAgentTools(agentId, true),
  fetchEvaluationReports: fetchSpekoAgentEvaluationReports,
  fetchEvaluationReportPage: fetchSpekoAgentEvaluationReportPage,
  fetchLifecycleEvents: fetchSpekoAgentLifecycleEvents,
  recordReadinessAcknowledgements: recordSpekoAgentReadinessAcknowledgements,
  recordLifecycleReconciliation: recordSpekoAgentLifecycleReconciliation,
  recordEvaluationReport: recordSpekoAgentEvaluationReport,
  fetchAgentWorkflowGraph: fetchSpekoAgentWorkflowGraph,
  fetchKnowledgeBases: fetchSpekoAgentKnowledgeBases,
  fetchKnowledgeBaseDetails: fetchSpekoKnowledgeBaseDetails,
  fetchCallScripts,
  updateCallScript,
  updateAgentDraft: updateSpekoAgentDraft,
  deployAgentDraft: deploySpekoAgentDraft,
  rollbackAgent: rollbackSpekoAgent,
  askOptionWithButtons,
  askScriptSelectionWithPagination,
  confirm,
  promptText,
  previewCallScript: simulateCallScriptFlow,
  formatApiError: formatScriptsApiError,
  escapeMarkdown,
  getCallScriptLifecycleState,
});

async function scriptsFlow(conversation, ctx) {
  const opId = startOperation(ctx, 'scripts');
  const ensureActive = () => ensureOperationActive(ctx, opId);

  try {
    const access = await getAccessProfile(ctx);
    ensureActive();
    if (!access.isAuthorized) {
      await ctx.reply('❌ Access denied. Your account is not authorized for this action.');
      return;
    }

    const adminStatus = Boolean(access.isAdmin);
    ensureActive();
    if (!adminStatus) {
      await ctx.reply('❌ Access denied. This action is available to administrators only.');
      return;
    }

    // Warm persona cache so downstream selections have up-to-date personas.
    await getBusinessOptions();
    ensureActive();

    let active = true;
    while (active) {
      const selection = await askOptionWithButtons(
        conversation,
        ctx,
        '🧰 *Script Designer*\nChoose which scripts to manage.\n\n💡 List views support inline *Search* + *Previous/Next* navigation.',
        [
          { id: 'call', label: '☎️ Call scripts' },
          { id: 'sms', label: '💬 SMS scripts' },
          { id: 'email', label: '📧 Email templates' },
          { id: 'agents', label: '🤖 Agent flows' },
          { id: 'exit', label: '⬅️ Main Menu' }
        ],
        { prefix: 'script-channel', columns: 1, ensureActive }
      );

      if (!selection?.id) {
        await ctx.reply(selectionExpiredMessage(), { parse_mode: 'Markdown' });
        continue;
      }

      switch (selection.id) {
        case 'call':
          await callScriptsMenu(conversation, ctx, ensureActive);
          break;
        case 'sms':
          await smsScriptsMenu(conversation, ctx, ensureActive);
          break;
        case 'email':
          await emailTemplatesFlow(conversation, ctx, { ensureActive });
          break;
        case 'agents':
          await agentFlowsMenu(conversation, ctx, ensureActive);
          break;
        case 'exit':
          active = false;
          break;
        default:
          break;
      }
    }

    await ctx.reply('✅ Script designer closed.', {
      reply_markup: buildMainMenuReplyMarkup(ctx)
    });
  } catch (error) {
    if (error instanceof OperationCancelledError) {
      console.log('Scripts flow cancelled:', error.message);
      return;
    }
    throw error;
  } finally {
    if (ctx.session?.currentOp?.id === opId) {
      ctx.session.currentOp = null;
    }
  }
}

function registerScriptsCommand(bot) {
  bot.command('scripts', async (ctx) => {
    const access = await getAccessProfile(ctx);
    if (!access.isAuthorized) {
      return ctx.reply('❌ Access denied. Your account is not authorized for this action.');
    }

    if (!access.isAdmin) {
      return ctx.reply('❌ Access denied. This action is available to administrators only.');
    }

    await ctx.conversation.enter('scripts-conversation');
  });
}

module.exports = {
  scriptsFlow,
  registerScriptsCommand,
  __testables: { scriptsApiRequest },
};
