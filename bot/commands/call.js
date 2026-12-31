const { randomUUID } = require('crypto');
const config = require('../config');
const httpClient = require('../utils/httpClient');
const { getCallScriptForBot, listCallScriptsForBot } = require('../utils/callScriptReadApi');
const { getOutboundCallAttempt } = require('../utils/callAttemptReadApi');
const { getSpekoAgentCatalog } = require('../utils/spekoAgentCatalogApi');
const { listSpekoTtsVoices } = require('../utils/spekoTtsVoicesApi');
const { getOperatorProviderStatus } = require('../utils/operatorProviderApi');
const { getProviderPreflight } = require('../utils/providerPreflightApi');
const { getCallToolCapabilities } = require('../utils/callToolCapabilitiesApi');
const { getSpekoCallPreflight } = require('../utils/spekoCallPreflightApi');
const { getAdminTokenForTelegramUser } = require('../utils/releaseApprovalApi');
const {
  isCallOutcomeUncertain,
  getCallFailureMessage,
  getCallCancellationMessage,
} = require('../utils/callError');
const { normalizeSpekoAgentCatalog, normalizeSpekoVoiceCatalog } = require('../utils/callProviderCatalogs');
const { preflightWithSpekoAgentRecovery } = require('../utils/spekoAgentRecovery');
const { buildOutboundCallPayload } = require('../utils/callPayload');
const { assertSpekoExclusivePayload } = require('../utils/callProviderInvariant');
const { buildOutboundCallHeaders, pollOutboundCallAttempt, submitCallAfterAttemptGuard } = require('../utils/callAttemptGuard');
const { formatSpekoModelCatalogStatus } = require('../utils/providerReadiness');
const { sanitizeRecipientName, buildPersonalizedFirstMessage } = require('../utils/callGreeting');
const { getPendingCallAttempt, savePendingCallAttempt, clearPendingCallAttempt, resolvePendingCallAttempt } = require('../db/db');
const { getAccessProfile } = require('../utils/capabilities');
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
  registerAbortController,
  OperationCancelledError,
  ensureFlow,
  safeReset,
  guardAgainstCommandInterrupt
} = require('../utils/sessionState');
const {
  PROFILE_FLOW_TYPES,
  deriveConversationProfile,
} = require('../../api/functions/Dating');
const {
  getCallScriptFlowTypes: getCallScriptFlowTypesShared,
  getPrimaryFlowType: getPrimaryFlowTypeShared,
  getEffectiveObjectiveTags: getEffectiveObjectiveTagsShared,
  getAutoAttachedScriptProfileFlow: getAutoAttachedScriptProfileFlowShared,
  resolveScriptProfileRouting: resolveScriptProfileRoutingShared,
  isProfileFlowType,
} = require('../../api/functions/FlowMetadata');
const {
  section,
  escapeMarkdown,
  tipLine,
  buildLine,
  renderMenu,
  dismissMenuMessage,
  sendEphemeral,
  buildBackToMenuReplyMarkup,
  cancelledMessage,
  setupStepMessage
} = require('../utils/ui');

async function notifyCallError(ctx, lines = [], requestId = null) {
  const body = Array.isArray(lines) ? lines : [lines];
  if (requestId) body.push(`Support reference: ${requestId}`);
  await ctx.reply(section('❌ Call Alert', body), {
    reply_markup: buildBackToMenuReplyMarkup(ctx, {
      backAction: 'CALL',
      backLabel: '⬅️ Back to Call'
    })
  });
}
const { buildCallbackData } = require('../utils/actions');

const scriptsApiBase = config.apiUrl;
function buildCallAdminHeaders(telegramUserId) {
  return {
    'x-admin-token': getAdminTokenForTelegramUser(
      config.admin?.namedApiTokensByTelegramUserId,
      telegramUserId,
      config.admin?.apiToken,
    ),
  };
}

const DEFAULT_FIRST_MESSAGE = 'Hello! This is an automated call. How can I help you today?';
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
  payment_collection: '💳',
  identity_verification: '🔐',
  appointment_confirmation: '📅',
  service_recovery: '🛠️',
  general_outreach: '📣',
  general: '🧩'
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
  dating: '💕',
  celebrity: '⭐',
  fan: '🌟',
  creator: '🎬',
  friendship: '🤝',
  networking: '📇',
  community: '👥',
  marketplace_seller: '🛍️',
  real_estate_agent: '🏡'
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
    acc[flowType] = PROFILE_FLOW_BADGE_OVERRIDES[flowType] || '💬';
    return acc;
  }, {})
);

const CALL_SCRIPT_FLOW_LABELS = Object.freeze({
  ...CORE_FLOW_LABELS,
  ...PROFILE_FLOW_LABELS
});

const CALL_SCRIPT_FLOW_BADGES = Object.freeze({
  ...CORE_FLOW_BADGES,
  ...PROFILE_FLOW_BADGES
});

const FOLLOW_UP_MODE_LABELS = Object.freeze({
  tax_support: 'Callback or review case',
  tax_resolution: 'Review case, callback, or secure follow-up',
  bank_servicing: 'Secure follow-up, callback, or review case',
  fraud_review: 'Secure follow-up, callback, or review case',
  collections_servicing: 'Callback, review case, or secure follow-up',
  identity_verification_plus: 'Secure follow-up or callback'
});

function isValidPhoneNumber(number) {
  const e164Regex = /^\+[1-9]\d{1,14}$/;
  return e164Regex.test((number || '').trim());
}

function getCallScriptFlowTypes(script = {}) {
  return getCallScriptFlowTypesShared(script);
}

function getPrimaryCallScriptFlowType(script = {}) {
  return getPrimaryFlowTypeShared(script);
}

function getEffectiveObjectiveTags(script = {}) {
  return getEffectiveObjectiveTagsShared(script);
}

function getAutoAttachedScriptProfileFlow(script = {}) {
  return getAutoAttachedScriptProfileFlowShared(script);
}

function resolveScriptProfileRouting(script = {}, overrides = {}) {
  return resolveScriptProfileRoutingShared(script, overrides);
}

function getCallScriptFlowLabel(script = {}) {
  const flowType = getPrimaryCallScriptFlowType(script);
  return CALL_SCRIPT_FLOW_LABELS[flowType] || CALL_SCRIPT_FLOW_LABELS.general;
}

function getCallScriptFlowBadge(script = {}) {
  const flowType = getPrimaryCallScriptFlowType(script);
  return CALL_SCRIPT_FLOW_BADGES[flowType] || CALL_SCRIPT_FLOW_BADGES.general;
}

function formatCallProfileLockState(lockValue) {
  if (lockValue === true) {
    return 'Locked';
  }
  if (lockValue === false) {
    return 'Unlocked';
  }
  return 'Not set';
}

function formatPlaceholderSummary(placeholderValues = {}) {
  const entries = Object.entries(placeholderValues || {}).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (entries.length === 0) {
    return 'None';
  }
  return entries.map(([key, value]) => `${key}=${value}`).join(', ');
}

function getExpectedFollowUpMode(profileFlow) {
  if (!profileFlow) {
    return 'Runtime-managed';
  }
  return FOLLOW_UP_MODE_LABELS[profileFlow] || 'Runtime-managed';
}

function replacePlaceholders(text = '', values = {}) {
  let output = text;
  for (const [token, value] of Object.entries(values)) {
    const pattern = new RegExp(`{${token}}`, 'g');
    output = output.replace(pattern, value);
  }
  return output;
}

async function getCallScriptById(scriptId, telegramUserId) {
  return getCallScriptForBot(httpClient, scriptsApiBase, scriptId, buildCallAdminHeaders(telegramUserId));
}

async function getCallScripts(telegramUserId) {
  return listCallScriptsForBot(httpClient, scriptsApiBase, buildCallAdminHeaders(telegramUserId));
}

async function getActiveCallProvider(telegramUserId) {
  const status = await getOperatorProviderStatus(httpClient, scriptsApiBase,
    buildCallAdminHeaders(telegramUserId), { channel: 'call' });
  return String(status?.provider || '').trim().toLowerCase() || null;
}

async function collectPlaceholderValues(conversation, ctx, placeholders, ensureActive) {
  const values = {};
  for (const placeholder of placeholders) {
    await ctx.reply(`✏️ Enter value for *${placeholder}* (type skip to leave unchanged):`, { parse_mode: 'Markdown' });
    const update = await conversation.wait();
    ensureActive();
    const text = update?.message?.text?.trim();
    if (text) {
      await guardAgainstCommandInterrupt(ctx, text);
    }
    if (!text || text.toLowerCase() === 'skip') {
      continue;
    }
    values[placeholder] = text;
  }
  return values;
}

async function fetchCallScripts(telegramUserId) {
  const data = await getCallScripts(telegramUserId);
  return data.scripts || [];
}

async function fetchCallScriptById(id, telegramUserId) {
  const data = await getCallScriptById(id, telegramUserId);
  return data.script;
}

async function selectSpekoAgentForCall(conversation, ctx, script = {}, ensureActive) {
  const response = await getSpekoAgentCatalog(httpClient, scriptsApiBase,
    buildCallAdminHeaders(ctx.from?.id));
  ensureActive();
  const { agents, defaultAgentId } = normalizeSpekoAgentCatalog(response);
  if (!agents.length) {
    throw new Error('Speko returned no available agents.');
  }
  const listedAgentIds = new Set(agents.map((agent) => agent.id));
  const selectableAgents = agents.slice(0, 20);
  const agentIdByOption = new Map();
  const agentOptions = selectableAgents.map((agent, index) => {
    const optionId = `agent-${index}`;
    agentIdByOption.set(optionId, agent.id);
    return { id: optionId, label: `🧠 ${String(agent.label || agent.id).slice(0, 52)}` };
  });
  const scriptAgentId = String(script.speko_agent_id || '').trim();
  if (scriptAgentId && !listedAgentIds.has(scriptAgentId)) {
    await ctx.reply('⚠️ This script’s Speko agent is no longer in the workspace. Choose an available agent below.');
  }
  if ((scriptAgentId && listedAgentIds.has(scriptAgentId)) || (!scriptAgentId && defaultAgentId)) {
    agentOptions.unshift({
      id: 'script',
      label: scriptAgentId
        ? `Script agent template (${scriptAgentId.slice(0, 32)})`
        : `Script default (${defaultAgentId.slice(0, 32)})`,
    });
  }
  if (defaultAgentId) {
    agentOptions.push({ id: 'default', label: `Workspace default (${defaultAgentId.slice(0, 32)})` });
  }
  agentOptions.push({ id: 'cancel', label: '❌ Cancel' });
  const agentSelection = await askOptionWithButtons(
    conversation,
    ctx,
    '🧠 *Speko agent selection*\nChoose an available agent or this script’s agent template.',
    agentOptions,
    { prefix: 'call-speko-agent', columns: 1, ensureActive }
  );
  ensureActive();
  if (!agentSelection || agentSelection.id === 'cancel') {
    throw new OperationCancelledError('Speko agent selection cancelled');
  }
  if (agentSelection.id === 'script') {
    return {
      speko_agent_id: scriptAgentId || defaultAgentId,
      speko_agent_version: script.speko_agent_version || null,
    };
  }
  if (agentSelection.id === 'default') {
    return { speko_agent_id: defaultAgentId, speko_agent_version: null };
  }
  const selectedAgentId = agentIdByOption.get(agentSelection.id);
  if (!selectedAgentId) throw new Error('Speko agent selection expired. Restart call setup and choose an available agent.');
  return { speko_agent_id: selectedAgentId, speko_agent_version: null };
}

async function selectCallScript(conversation, ctx, ensureActive, providerSnapshot) {
  let scripts;
  try {
    scripts = await fetchCallScripts(ctx.from?.id);
    ensureActive();
  } catch (error) {
    await ctx.reply(httpClient.getUserMessage(error, 'Unable to load call scripts.'));
    return { status: 'error' };
  }

  if (!scripts.length) {
    await ctx.reply('ℹ️ No call scripts found. Use /scripts to create one.');
    return { status: 'empty' };
  }

  const options = scripts.map((script) => ({
    id: script.id.toString(),
    label: `${getCallScriptFlowBadge(script)} ${script.name}`
  }));
  options.push({ id: 'back', label: '⬅️ Back' });
  options.push({ id: 'cancel', label: '❌ Cancel' });

  const selection = await askOptionWithButtons(
    conversation,
    ctx,
    '📚 *Call Scripts*\nChoose a script to use for this call.',
    options,
    { prefix: 'call-script', columns: 1 }
  );
  ensureActive();
  if (!selection || !selection.id) {
    await ctx.reply('❌ No script selected.');
    return { status: 'back' };
  }

  if (selection.id === 'back') {
    return { status: 'back' };
  }
  if (selection.id === 'cancel') {
    return { status: 'cancel' };
  }

  const scriptId = Number(selection.id);
  if (Number.isNaN(scriptId)) {
    await ctx.reply('❌ Invalid script selection.');
    return null;
  }

  let script;
  try {
    script = await fetchCallScriptById(scriptId, ctx.from?.id);
    ensureActive();
  } catch (error) {
    await ctx.reply(httpClient.getUserMessage(error, 'Unable to load the selected script.'));
    return { status: 'error' };
  }

  if (!script) {
    await ctx.reply('❌ Script not found.');
    return { status: 'error' };
  }

  if (!script.first_message) {
    await ctx.reply('⚠️ This script does not define a first message. Please edit it before using.');
    return { status: 'error' };
  }

  const scriptFlowTypes = getCallScriptFlowTypes(script);
  const scriptProfileRouting = resolveScriptProfileRouting(script);
  const scriptObjectiveTags = scriptProfileRouting.objectiveTags;
  if (scriptFlowTypes.includes('payment_collection')) {
    if (providerSnapshot !== 'twilio') {
      const providerGuard = await askOptionWithButtons(
        conversation,
        ctx,
        `⚠️ *Payment flow selected*\nActive provider is *${providerSnapshot}*.\nPayment capture is most reliable on *twilio*.`,
        [
          { id: 'continue', label: '✅ Continue anyway' },
          { id: 'reselect', label: '↩️ Choose another script' },
          { id: 'cancel', label: '❌ Cancel' }
        ],
        { prefix: 'call-script-provider-guard', columns: 1 }
      );
      ensureActive();
      if (!providerGuard || providerGuard.id === 'cancel') {
        return { status: 'cancel' };
      }
      if (providerGuard.id === 'reselect') {
        return { status: 'back' };
      }
    }
  }

  const placeholderSet = new Set();
  extractScriptVariables(script.prompt || '').forEach((token) => placeholderSet.add(token));
  extractScriptVariables(script.first_message || '').forEach((token) => placeholderSet.add(token));

  const placeholderValues = {};
  if (placeholderSet.size > 0) {
    await ctx.reply('🧩 This script contains placeholders. Provide values where applicable (type skip to leave as-is).');
    Object.assign(placeholderValues, await collectPlaceholderValues(conversation, ctx, Array.from(placeholderSet), ensureActive));
  }

  const filledPrompt = script.prompt ? replacePlaceholders(script.prompt, placeholderValues) : undefined;
  const filledFirstMessage = replacePlaceholders(script.first_message, placeholderValues);

  const payloadUpdates = {
    channel: 'voice',
    business_id: script.business_id || config.defaultBusinessId,
    prompt: filledPrompt,
    first_message: filledFirstMessage,
    voice_model: script.voice_model || null,
    speko_agent_id: script.speko_agent_id || null,
    speko_agent_version: script.speko_agent_version || null,
    script: script.name,
    script_id: script.id
  };
  if (scriptProfileRouting.callProfile) {
    payloadUpdates.call_profile = scriptProfileRouting.callProfile;
  }
  if (scriptProfileRouting.conversationProfile) {
    payloadUpdates.conversation_profile = scriptProfileRouting.conversationProfile;
  }
  if (scriptProfileRouting.attachedProfile) {
    payloadUpdates.attached_profile = scriptProfileRouting.attachedProfile;
  }
  if (scriptProfileRouting.autoAttachProfile !== null && scriptProfileRouting.autoAttachProfile !== undefined) {
    payloadUpdates.auto_attach_profile = scriptProfileRouting.autoAttachProfile;
  }
  if (scriptProfileRouting.profileLockMode) {
    payloadUpdates.profile_lock_mode = scriptProfileRouting.profileLockMode;
  }
  if (scriptProfileRouting.conversationProfileLock !== null && scriptProfileRouting.conversationProfileLock !== undefined) {
    payloadUpdates.conversation_profile_lock = scriptProfileRouting.conversationProfileLock;
  }
  if (scriptProfileRouting.purpose) {
    payloadUpdates.purpose = scriptProfileRouting.purpose;
  }

  if (providerSnapshot === 'speko') {
    try {
      Object.assign(payloadUpdates, await selectSpekoAgentForCall(
        conversation,
        ctx,
        script,
        ensureActive,
      ));
    } catch (error) {
      if (error instanceof OperationCancelledError) throw error;
      console.warn('Failed to load Speko agents:', error?.message || error);
      if (/no available agents/i.test(String(error?.message || ''))) {
        throw new Error('Speko has no selectable agents or verified default configured. Ask an administrator to configure an active agent before placing a call.');
      }
      throw new Error('Could not load Speko agents. Call setup was stopped; try again when the API is available.');
    }
  }

  const summary = [
    `Script: ${script.name}`,
    `Flow: ${getCallScriptFlowLabel(script)}`,
    `Objective tags: ${scriptObjectiveTags.length ? scriptObjectiveTags.join(', ') : 'none'}`
  ];
  if (script.description) {
    summary.push(`Description: ${script.description}`);
  }

  const businessOption = script.business_id ? findBusinessOption(script.business_id) : null;
  if (businessOption) {
    summary.push(`Persona: ${businessOption.label}`);
  } else if (script.business_id) {
    summary.push(`Persona: ${script.business_id}`);
  }

  if (!payloadUpdates.purpose && businessOption?.defaultPurpose) {
    payloadUpdates.purpose = businessOption.defaultPurpose;
  }

  const personaConfig = script.persona_config || {};
  if (personaConfig.purpose) {
    summary.push(`Purpose: ${personaConfig.purpose}`);
    payloadUpdates.purpose = personaConfig.purpose;
  }
  if (personaConfig.emotion) {
    summary.push(`Tone: ${personaConfig.emotion}`);
    payloadUpdates.emotion = personaConfig.emotion;
  }
  if (personaConfig.urgency) {
    summary.push(`Urgency: ${personaConfig.urgency}`);
    payloadUpdates.urgency = personaConfig.urgency;
  }
  if (personaConfig.technical_level) {
    summary.push(`Technical level: ${personaConfig.technical_level}`);
    payloadUpdates.technical_level = personaConfig.technical_level;
  }

  if (Object.keys(placeholderValues).length > 0) {
    summary.push(`Variables: ${Object.entries(placeholderValues).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }

  if (!payloadUpdates.purpose) {
    payloadUpdates.purpose = config.defaultPurpose;
  }

  return {
    status: 'ok',
    payloadUpdates,
    summary,
    meta: {
      scriptName: script.name,
      scriptDescription: script.description || 'No description provided',
      personaLabel: businessOption?.label || script.business_id || 'Custom',
      scriptVoiceModel: script.voice_model || null,
      scriptFlowLabel: getCallScriptFlowLabel(script),
      scriptObjectiveTags,
      placeholderValues
    }
  };
}

async function promptScriptFallback(conversation, ctx, reason = 'empty') {
  const message = reason === 'empty'
    ? '⚠️ No call scripts found. You can create one with /scripts or build a custom persona now.'
    : 'No script selected. You can build a custom persona or cancel.';
  const selection = await askOptionWithButtons(
    conversation,
    ctx,
    message,
    [
      { id: 'custom', label: '🛠️ Build custom persona' },
      { id: 'cancel', label: '❌ Cancel' }
    ],
    { prefix: 'call-script-fallback', columns: 1 }
  );
  return selection?.id || null;
}

async function buildCustomCallConfig(conversation, ctx, ensureActive, businessOptions) {
  const personaOptions = Array.isArray(businessOptions) && businessOptions.length ? businessOptions : await getBusinessOptions();
  const selectedBusiness = await askOptionWithButtons(
    conversation,
    ctx,
    '🎭 *Select service type / persona:*\nTap the option that best matches this call.',
    personaOptions,
    {
      prefix: 'persona',
      columns: 2,
      formatLabel: (option) => (option.custom ? '✍️ Custom Prompt' : option.label)
    }
  );
  ensureActive();

  if (!selectedBusiness) {
    await ctx.reply('❌ Invalid persona selection. Please try again.');
    return null;
  }

  const resolvedBusinessId = selectedBusiness.id || config.defaultBusinessId;
  const payloadUpdates = {
    channel: 'voice',
    business_id: resolvedBusinessId,
    voice_model: null,
    script: selectedBusiness.custom ? 'custom' : resolvedBusinessId,
    purpose: selectedBusiness.defaultPurpose || config.defaultPurpose
  };
  const summary = [];

  if (selectedBusiness.custom) {
    await ctx.reply('✍️ Enter the agent prompt (describe how the AI should behave):');
    const promptMsg = await conversation.wait();
    ensureActive();
    const prompt = promptMsg?.message?.text?.trim();
    if (prompt) {
      await guardAgainstCommandInterrupt(ctx, prompt);
    }
    if (!prompt) {
      await ctx.reply('❌ Please provide a valid prompt.');
      return null;
    }

    await ctx.reply('💬 Enter the first message the agent will say:');
    const firstMsg = await conversation.wait();
    ensureActive();
    const firstMessage = firstMsg?.message?.text?.trim();
    if (firstMessage) {
      await guardAgainstCommandInterrupt(ctx, firstMessage);
    }
    if (!firstMessage) {
      await ctx.reply('❌ Please provide a valid first message.');
      return null;
    }

    payloadUpdates.prompt = prompt;
    payloadUpdates.first_message = firstMessage;
    summary.push('Persona: Custom prompt');
    summary.push(`Prompt: ${prompt.substring(0, 120)}${prompt.length > 120 ? '...' : ''}`);
    summary.push(`First message: ${firstMessage.substring(0, 120)}${firstMessage.length > 120 ? '...' : ''}`);
    const inferredProfile = deriveConversationProfile({
      purpose: null,
      prompt,
      firstMessage,
      fallback: 'general',
    });

    const customFlowOptions = [
      { id: 'general', label: `🧩 ${CALL_SCRIPT_FLOW_LABELS.general || 'General'}` },
      ...PROFILE_FLOW_TYPES.map((flowType) => ({
        id: flowType,
        label: CALL_SCRIPT_FLOW_BADGES[flowType]
          ? `${CALL_SCRIPT_FLOW_BADGES[flowType]} ${CALL_SCRIPT_FLOW_LABELS[flowType] || flowType}`
          : CALL_SCRIPT_FLOW_LABELS[flowType] || flowType
      }))
    ];

    const recommendedLabel = CALL_SCRIPT_FLOW_LABELS[inferredProfile] || inferredProfile || 'General';
    const selectedFlow = await askOptionWithButtons(
      conversation,
      ctx,
      `🧭 *Select call flow for this custom prompt*\nRecommended from prompt text: *${recommendedLabel}*.\nThis will be applied explicitly during call setup.`,
      customFlowOptions,
      {
        prefix: 'custom-flow',
        columns: 1
      }
    );
    ensureActive();

    if (!selectedFlow?.id) {
      await ctx.reply('❌ Flow selection is required for custom prompt mode.');
      return null;
    }

    if (isProfileFlowType(selectedFlow.id)) {
      payloadUpdates.call_profile = selectedFlow.id;
      payloadUpdates.conversation_profile = selectedFlow.id;
      payloadUpdates.conversation_profile_lock = true;
      payloadUpdates.purpose = selectedFlow.id;
      summary.push(`Flow: ${CALL_SCRIPT_FLOW_LABELS[selectedFlow.id] || selectedFlow.id}`);
    } else {
      payloadUpdates.purpose = 'general';
      summary.push(`Flow: ${CALL_SCRIPT_FLOW_LABELS.general || 'General'}`);
    }
  } else {
    const availablePurposes = selectedBusiness.purposes || [];
    let selectedPurpose = availablePurposes.find((p) => p.id === selectedBusiness.defaultPurpose) || availablePurposes[0];

    if (availablePurposes.length > 1) {
      selectedPurpose = await askOptionWithButtons(
        conversation,
        ctx,
        '🎯 *Select call purpose:*\nChoose the specific workflow for this call.',
        availablePurposes,
        {
          prefix: 'purpose',
          columns: 1,
          formatLabel: (option) => `${option.emoji || '•'} ${option.label}`
        }
      );
      ensureActive();
    }

    selectedPurpose = selectedPurpose || availablePurposes[0];
    if (selectedPurpose?.id && selectedPurpose.id !== 'general') {
      payloadUpdates.purpose = selectedPurpose.id;
    }

    const recommendedEmotion = selectedPurpose?.defaultEmotion || 'neutral';
    const moodSelection = await askOptionWithButtons(
      conversation,
      ctx,
      `🎙️ *Tone preference*\nRecommended: *${recommendedEmotion}*.`,
      MOOD_OPTIONS,
      { prefix: 'tone', columns: 2 }
    );
    ensureActive();
    if (moodSelection.id !== 'auto') {
      payloadUpdates.emotion = moodSelection.id;
    }

    const recommendedUrgency = selectedPurpose?.defaultUrgency || 'normal';
    const urgencySelection = await askOptionWithButtons(
      conversation,
      ctx,
      `⏱️ *Urgency level*\nRecommended: *${recommendedUrgency}*.`,
      URGENCY_OPTIONS,
      { prefix: 'urgency', columns: 2 }
    );
    ensureActive();
    if (urgencySelection.id !== 'auto') {
      payloadUpdates.urgency = urgencySelection.id;
    }

    const techSelection = await askOptionWithButtons(
      conversation,
      ctx,
      '🧠 *Caller technical level*\nHow comfortable is the caller with technical details?',
      TECH_LEVEL_OPTIONS,
      { prefix: 'tech', columns: 2 }
    );
    ensureActive();
    if (techSelection.id !== 'auto') {
      payloadUpdates.technical_level = techSelection.id;
    }

    summary.push(`Persona: ${selectedBusiness.label}`);
    if (selectedPurpose?.label) {
      summary.push(`Purpose: ${selectedPurpose.label}`);
    }

    const toneSummary = moodSelection.id === 'auto'
      ? `${moodSelection.label} (${getOptionLabel(MOOD_OPTIONS, recommendedEmotion)})`
      : moodSelection.label;
    const urgencySummary = urgencySelection.id === 'auto'
      ? `${urgencySelection.label} (${getOptionLabel(URGENCY_OPTIONS, recommendedUrgency)})`
      : urgencySelection.label;
    const techSummary = techSelection.id === 'auto'
      ? getOptionLabel(TECH_LEVEL_OPTIONS, 'general')
      : techSelection.label;

    summary.push(`Tone: ${toneSummary}`);
    summary.push(`Urgency: ${urgencySummary}`);
    summary.push(`Technical level: ${techSummary}`);
  }

  return {
    payloadUpdates,
    summary,
    meta: {
      scriptName: personaOptions?.label || 'Custom',
      scriptDescription: 'Custom persona configuration',
      personaLabel: personaOptions?.label || 'Custom',
      scriptVoiceModel: null
    }
  };
}

async function callFlow(conversation, ctx) {
  const opId = startOperation(ctx, 'call');
  const flow = ensureFlow(ctx, 'call', { step: 'start' });
  const ensureActive = () => ensureOperationActive(ctx, opId);

  const waitForMessage = async () => {
    const update = await conversation.wait();
    ensureActive();
    const text = update?.message?.text?.trim();
    if (text) {
      await guardAgainstCommandInterrupt(ctx, text);
    }
    return update;
  };

  let providerSnapshot = null;
  let outboundPayload = null;
  let outboundRequestStarted = false;
  let outboundCallConfirmed = false;
  let outboundResponseCallId = null;
  let outboundResponseRequestId = null;
  let outboundSupportReference = null;
  let outboundAttemptGuardPersisted = false;
  const persistUncertainAttempt = async (requestId) => {
    const attempt = {
      telegram_id: String(ctx.from?.id || ''),
      idempotency_key: String(outboundPayload?.idempotency_key || ''),
      request_id: requestId || outboundSupportReference || null,
      provider: providerSnapshot,
    };
    try {
      await savePendingCallAttempt(attempt);
      return true;
    } catch (persistError) {
      console.error('Failed to persist uncertain call attempt:', {
        code: persistError?.code || 'pending_call_attempt_persist_failed',
        request_id: requestId,
      });
      if (ctx.session) ctx.session.pendingCallAttempt = attempt;
      return false;
    }
  };

  try {
    await sendEphemeral(ctx, 'Starting call process…');
    const access = await getAccessProfile(ctx);
    ensureActive();
    if (!access.isAuthorized) {
      await ctx.reply('❌ Access denied. Your account is not authorized for this action.');
      return;
    }
    const pendingAttempt =
      await getPendingCallAttempt(ctx.from?.id) || ctx.session?.pendingCallAttempt || null;
    ensureActive();
    if (pendingAttempt) {
      if (!access.isAdmin) {
        await notifyCallError(
          ctx,
          'A previous call has an uncertain outcome. No new call was started. Contact an administrator and provide the support reference below.',
          pendingAttempt.request_id,
        );
        return;
      }
      const review = await askOptionWithButtons(
        conversation,
        ctx,
        '⚠️ A previous outbound call is still marked uncertain. Check its API outcome or reconcile it before clearing this block.',
        [
          { id: 'check-api', label: '🔎 Check API outcome' },
          { id: 'keep', label: 'Keep blocked' },
          { id: 'resolved', label: '✅ I verified the outcome' },
        ],
        { prefix: 'call-pending-review', columns: 1, ensureActive },
      );
      ensureActive();
      if (review?.id === 'check-api') {
        const key = String(pendingAttempt.idempotency_key || '').trim();
        if (!key) {
          await notifyCallError(ctx, 'This attempt has no stored lookup key. Keep it blocked and reconcile it from call history.', pendingAttempt.request_id);
          return;
        }
        try {
          const polled = await pollOutboundCallAttempt({
            lookup: () => getOutboundCallAttempt(
              httpClient,
              config.apiUrl,
              ctx,
              key,
              String(ctx.from?.id || ''),
            ),
          });
          ensureActive();
          const result = polled?.result || {};
          if (result.attempt_status === 'completed' && result.call_sid) {
            await clearPendingCallAttempt(ctx.from?.id);
            if (ctx.session) delete ctx.session.pendingCallAttempt;
            await ctx.reply(`✅ The API confirms call ${escapeMarkdown(result.call_sid)} was accepted${result.call_status ? ` (status: ${escapeMarkdown(result.call_status)})` : ''}. No new call was started.`);
          } else if (result.attempt_status === 'failed') {
            await clearPendingCallAttempt(ctx.from?.id);
            if (ctx.session) delete ctx.session.pendingCallAttempt;
            await ctx.reply('✅ The API confirms this attempt failed before a call was accepted. No call is active; you may start a new, explicit attempt.');
          } else {
            const safeStatus = escapeMarkdown(result.attempt_status || 'unknown');
            await notifyCallError(ctx, `The API reports this attempt as ${safeStatus}${result.call_sid ? ` for call ${escapeMarkdown(result.call_sid)}` : ''} after ${polled.attempts} read-only checks. Keep it blocked until the provider outcome is confirmed.`, pendingAttempt.request_id);
          }
        } catch (lookupError) {
          ensureActive();
          await notifyCallError(ctx, 'The API could not confirm this attempt. It remains blocked; check call history or retry the lookup later.', httpClient.getRequestId(lookupError) || pendingAttempt.request_id);
        }
        return;
      }
      if (review?.id !== 'resolved') {
        await notifyCallError(ctx, 'No new call was started. The previous attempt remains blocked until it is reconciled.', pendingAttempt.request_id);
        return;
      }
      await ctx.reply('Describe how the previous call outcome was verified (at least 10 characters).');
      const reasonUpdate = await conversation.wait();
      ensureActive();
      const resolutionReason = String(reasonUpdate?.message?.text || '').trim();
      if (resolutionReason.length < 10 || resolutionReason.length > 500) {
        await notifyCallError(ctx, 'The reconciliation note must be between 10 and 500 characters. The previous attempt remains blocked.', pendingAttempt.request_id);
        return;
      }
      await resolvePendingCallAttempt(ctx.from?.id, ctx.from?.id, resolutionReason);
      if (ctx.session) delete ctx.session.pendingCallAttempt;
      console.info('Pending outbound call block cleared after administrator verification:', {
        telegram_id: String(ctx.from?.id || ''),
        provider: pendingAttempt.provider || null,
        request_id: pendingAttempt.request_id || null,
      });
      await ctx.reply('✅ The previous call outcome was recorded as reconciled. Restart /call when ready; this flow will not create a call automatically.');
      return;
    }
    try {
      providerSnapshot = await getActiveCallProvider(ctx.from?.id);
      ensureActive();
    } catch (error) {
      console.warn('Failed to fetch active provider for call setup:', error?.message || error);
      throw new Error('Could not verify the active call provider. Call setup was stopped; try again when the API is available.');
    }
    if (!providerSnapshot) {
      throw new Error('The API did not report an active call provider. Call setup was stopped until provider status is available.');
    }
    providerSnapshot = String(providerSnapshot).toLowerCase();
    flow.touch('authorized');

    const businessOptions = await getBusinessOptions();
    ensureActive();
    flow.touch('business-options');

    const prefill = ctx.session.meta?.prefill || {};
    let number = prefill.phoneNumber || null;
    let victimName = prefill.victimName || null;

    if (number) {
      await ctx.reply(`📞 Using follow-up number: ${number}`);
      if (ctx.session.meta) {
        delete ctx.session.meta.prefill;
      }
      flow.touch('number-prefilled');
    } else {
      await ctx.reply(setupStepMessage('Call setup', [
        'Enter phone number in E.164 format.',
        'Example: +16125151442'
      ]), { parse_mode: 'Markdown' });
      const numMsg = await waitForMessage();
      number = numMsg?.message?.text?.trim();

      if (!number) {
        await ctx.reply('❌ Please provide a phone number.');
        return;
      }

      if (!isValidPhoneNumber(number)) {
        await ctx.reply('❌ Invalid phone number format. Use E.164 format: +16125151442');
        return;
      }
      flow.touch('number-captured');
    }

    if (victimName) {
      await ctx.reply(`👤 Using victim name: ${victimName}`);
    } else {
      await ctx.reply(setupStepMessage('Caller details', [
        'Enter the recipient name as it should be spoken in the opening greeting.',
        'Type `skip` to leave blank.'
      ]), { parse_mode: 'Markdown' });
      const nameMsg = await waitForMessage();
      const providedName = nameMsg?.message?.text?.trim();
      if (providedName && providedName.toLowerCase() !== 'skip') {
        const sanitized = sanitizeRecipientName(providedName);
        if (sanitized) {
          victimName = sanitized;
          flow.touch('victim-name');
        }
      }
    }

    const configurationMode = await askOptionWithButtons(
      conversation,
      ctx,
      '⚙️ How would you like to configure this call?',
      [
        { id: 'script', label: '📁 Use call script' },
        { id: 'custom', label: '🛠️ Build custom persona' },
        { id: 'cancel', label: '❌ Cancel' }
      ],
      { prefix: 'call-config', columns: 1 }
    );
    ensureActive();
    if (!configurationMode || configurationMode.id === 'cancel') {
      await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
        parse_mode: 'Markdown',
        reply_markup: buildBackToMenuReplyMarkup(ctx, {
          backAction: 'CALL',
          backLabel: '⬅️ Back to Call'
        })
      });
      return;
    }

    let configuration = null;
    if (configurationMode.id === 'script') {
      const selection = await selectCallScript(conversation, ctx, ensureActive, providerSnapshot);
      if (selection?.status === 'ok') {
        configuration = selection;
      } else if (selection?.status === 'cancel') {
        await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
          parse_mode: 'Markdown',
          reply_markup: buildBackToMenuReplyMarkup(ctx, {
            backAction: 'CALL',
            backLabel: '⬅️ Back to Call'
          })
        });
        return;
      } else if (selection?.status === 'empty' || selection?.status === 'back') {
        const fallbackChoice = await promptScriptFallback(
          conversation,
          ctx,
          selection?.status === 'empty' ? 'empty' : 'back'
        );
        ensureActive();
        if (fallbackChoice !== 'custom') {
          await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
            parse_mode: 'Markdown',
            reply_markup: buildBackToMenuReplyMarkup(ctx, {
              backAction: 'CALL',
              backLabel: '⬅️ Back to Call'
            })
          });
          return;
        }
      } else if (selection?.status === 'error') {
        await safeReset(ctx, 'call_script_error', {
          message: '⚠️ Unable to load call scripts.',
          menuHint: '📋 Check API credentials or use /call to try again.'
        });
        return;
      }
    }
    flow.touch('mode-selected');

    if (!configuration) {
      configuration = await buildCustomCallConfig(conversation, ctx, ensureActive, businessOptions);
    }

    if (!configuration) {
      await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
        parse_mode: 'Markdown',
        reply_markup: buildBackToMenuReplyMarkup(ctx, {
          backAction: 'CALL',
          backLabel: '⬅️ Back to Call'
        })
      });
      return;
    }
    if (providerSnapshot === 'speko' && configurationMode.id === 'custom') {
      try {
        configuration.payloadUpdates = configuration.payloadUpdates || {};
        Object.assign(configuration.payloadUpdates, await selectSpekoAgentForCall(
          conversation,
          ctx,
          {},
          ensureActive,
        ));
      } catch (error) {
        if (error instanceof OperationCancelledError) throw error;
        console.warn('Failed to load Speko agents for custom call:', error?.message || error);
        throw new Error(/no available agents/i.test(String(error?.message || ''))
          ? 'Speko has no selectable agents or verified default configured. Ask an administrator to configure an active agent before placing a call.'
          : 'Could not load Speko agents. Call setup was stopped; try again when the API is available.');
      }
    }
    flow.touch('configuration-ready');

    const payload = buildOutboundCallPayload({
      number,
      userChatId: ctx.from.id,
      customerName: victimName,
      payloadUpdates: configuration.payloadUpdates,
      provider: providerSnapshot,
    });
    outboundPayload = payload;
    assertSpekoExclusivePayload({
      exclusiveMode: providerSnapshot === 'speko',
      providerSnapshot,
      payloadProvider: outboundPayload.preferred_provider,
    });

    payload.business_id = payload.business_id || config.defaultBusinessId;
    payload.purpose = payload.purpose || config.defaultPurpose;
    payload.voice_model = payload.voice_model || null;
    payload.script = payload.script || 'custom';
    payload.technical_level = payload.technical_level || 'auto';

    const scriptName =
      configuration.meta?.scriptName ||
      configuration.payloadUpdates?.script ||
      'Custom';
    const personaLabel =
      configuration.meta?.personaLabel ||
      configuration.payloadUpdates?.persona_label ||
      'Custom';
    const scriptVoiceModel = configuration.meta?.scriptVoiceModel || null;
    const scriptFlowLabel = configuration.meta?.scriptFlowLabel || null;
    const scriptObjectiveTags = Array.isArray(configuration.meta?.scriptObjectiveTags)
      ? configuration.meta.scriptObjectiveTags.filter(Boolean)
      : [];

    const defaultVoice = config.defaultVoiceModel;
    const activeProviderForVoice = providerSnapshot;

    let availableVoiceModels = [];
    if (String(activeProviderForVoice || '').toLowerCase() === 'speko') {
      try {
        const response = await listSpekoTtsVoices(httpClient, scriptsApiBase,
          buildCallAdminHeaders(ctx.from?.id));
        ensureActive();
        availableVoiceModels = normalizeSpekoVoiceCatalog(response);
        if (!availableVoiceModels.length) {
          await ctx.reply('ℹ️ Speko returned no selectable voices. Auto voice selection is still available.');
        }
      } catch (error) {
        console.warn('Failed to fetch Speko voice catalogue:', error?.message || error);
        throw new Error('Could not load Speko voices. Call setup was stopped; try again when the API is available.');
      }
    } else {
      const voiceCatalog = await fetchVoiceModelCatalog(ctx);
      availableVoiceModels = Array.isArray(voiceCatalog.models) ? voiceCatalog.models : [];
    }
    if (availableVoiceModels.length > 8) {
      await ctx.reply('🔎 Tip: use Search in the voice picker to filter by model id quickly.');
    }

    const voiceSelection = await askVoiceModelWithPagination(
      conversation,
      ctx,
      {
        prompt: '🎙️ *Voice selection*\nChoose which voice to use for this call.',
        models: availableVoiceModels,
        topOptions: [
          { id: 'auto', label: '⚙️ Auto (best for flow)' },
          ...(scriptVoiceModel && (activeProviderForVoice !== 'speko' || availableVoiceModels.some((entry) => entry.id === scriptVoiceModel))
            ? [{ id: 'script', label: `🎤 Script voice (${scriptVoiceModel})` }]
            : []),
          ...(activeProviderForVoice !== 'speko' && defaultVoice && defaultVoice !== scriptVoiceModel
            ? [{ id: 'default', label: `🎧 Default voice (${defaultVoice})` }]
            : []),
        ],
        bottomOptions: [
          ...(activeProviderForVoice === 'speko' ? [] : [{ id: 'custom', label: '✍️ Custom voice id' }]),
          { id: 'cancel', label: '❌ Cancel' },
        ],
        prefix: 'call-voice',
        pageSize: 8,
        ensureActive,
      }
    );
    ensureActive();
    if (!voiceSelection || voiceSelection.id === 'cancel') {
      await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
        parse_mode: 'Markdown',
        reply_markup: buildBackToMenuReplyMarkup(ctx, {
          backAction: 'CALL',
          backLabel: '⬅️ Back to Call'
        })
      });
      return;
    }

    if (voiceSelection?.id === 'auto') {
      payload.voice_model = null;
    } else if (voiceSelection?.id === 'script' && scriptVoiceModel) {
      payload.voice_model = scriptVoiceModel;
    } else if (voiceSelection?.id === 'default') {
      payload.voice_model = defaultVoice;
    } else if (voiceSelection?.id?.startsWith('model:')) {
      payload.voice_model = voiceSelection.id.slice('model:'.length).trim() || null;
    } else if (voiceSelection?.id === 'custom') {
      await ctx.reply(setupStepMessage('Voice override', [
        'Enter the voice model id to use.',
        'Type `skip` for Auto voice selection.'
      ]), { parse_mode: 'Markdown' });
      const voiceMsg = await waitForMessage();
      let customVoice = voiceMsg?.message?.text?.trim();
      if (customVoice && customVoice.toLowerCase() === 'skip') {
        customVoice = null;
      }
      payload.voice_model = customVoice || null;
    }

    if (!payload.first_message) {
      payload.first_message = DEFAULT_FIRST_MESSAGE;
    }
    payload.first_message = buildPersonalizedFirstMessage(
      payload.first_message,
      victimName,
      personaLabel
    );

    const activeProvider = providerSnapshot;
    let sharedToolSummary = 'Unavailable';
    let modelCatalogSummary = null;
    let providerPreflightSummary = 'Not checked';
    try {
      const toolQuery = { provider: String(activeProvider || '') };
      if (activeProvider === 'speko' && payload.speko_agent_id) {
        toolQuery.agent_id = String(payload.speko_agent_id);
      }
      const toolData = await getCallToolCapabilities(
        httpClient,
        ctx,
        scriptsApiBase,
        toolQuery,
        buildCallAdminHeaders(ctx.from?.id),
      );
      ensureActive();
      if (toolData?.success === true && Array.isArray(toolData.tools)) {
        const toolMode = toolData.mode === 'signed_webhook'
          ? 'provider callback'
          : (toolData.mode === 'native_runtime' ? 'Voicednut runtime' : 'unsupported');
        sharedToolSummary = toolData.mode === 'unsupported'
          ? 'Not supported'
          : `${toolData.tools.length} shared tools (${toolMode})`;
        if (Array.isArray(toolData.agent_tools)) {
          const configured = toolData.agent_tools.filter((tool) => tool.configured === true).length;
          sharedToolSummary += `; ${configured}/${toolData.agent_tools.length} configured on agent`;
        }
        if (activeProvider === 'speko' && toolData.tool_runtime) {
          sharedToolSummary += toolData.tool_runtime.status === 'ready'
            ? '; callback runtime ready'
            : '; callback runtime not ready';
        }
      }
    } catch (error) {
      ensureActive();
      console.warn('Could not load shared tool capability summary:', error?.code || error?.response?.status || 'unavailable');
    }
    if (activeProvider === 'speko') {
      try {
        const scriptForRecovery = configuration?.payloadUpdates?.script_id
          ? {
            speko_agent_id: configuration.payloadUpdates.speko_agent_id,
            speko_agent_version: configuration.payloadUpdates.speko_agent_version,
          }
          : {};
        const preflightResult = await preflightWithSpekoAgentRecovery({
          payload,
          script: scriptForRecovery,
          runPreflight: async (currentPayload) => {
            const query = {
              agent_id: String(currentPayload.speko_agent_id || '').trim(),
              voice_id: String(currentPayload.voice_model || '').trim(),
              number: String(number || '').trim(),
              catalog: '1',
            };
            if (currentPayload.speko_agent_version !== undefined && currentPayload.speko_agent_version !== null &&
                currentPayload.speko_agent_version !== '') {
              query.agent_version = String(currentPayload.speko_agent_version);
            }
            return getSpekoCallPreflight(
              httpClient,
              ctx,
              scriptsApiBase,
              query,
              buildCallAdminHeaders(ctx.from?.id),
            );
          },
          selectAgent: async ({ script }) => selectSpekoAgentForCall(
            conversation,
            ctx,
            script,
            ensureActive,
          ),
        });
        ensureActive();
        const preflight = preflightResult.data;
        if (preflightResult.recovered) {
          sharedToolSummary = 'Not refreshed after agent reselection';
        }
        const catalogCheck = Array.isArray(preflight?.checks)
          ? preflight.checks.find((check) => check?.key === 'model_catalog')
          : null;
        if (catalogCheck) {
          modelCatalogSummary = formatSpekoModelCatalogStatus(catalogCheck.status);
        }
        if (preflight?.success !== true) {
          const failedChecks = Array.isArray(preflight?.checks)
            ? preflight.checks.filter((check) => check?.ready === false)
            : [];
          const summary = failedChecks.map((check) =>
            `• ${escapeMarkdown(String(check.key || 'setup'))}: ${escapeMarkdown(String(check.code || 'not_ready'))}`,
          ).join('\n');
          await ctx.reply(`⚠️ Speko call preflight failed. No call was submitted.${summary ? `\n${summary}` : ''}`);
          return;
        }
        providerPreflightSummary = 'Ready (Speko agent and destination checks passed)';
      } catch (error) {
        if (error instanceof OperationCancelledError) throw error;
        ensureActive();
        const failedChecks = Array.isArray(error?.response?.data?.checks)
          ? error.response.data.checks.filter((check) => check?.ready === false)
          : [];
        const summary = failedChecks.map((check) =>
          `• ${escapeMarkdown(String(check.key || 'setup'))}: ${escapeMarkdown(String(check.code || 'not_ready'))}`,
        ).join('\n');
        await ctx.reply(`⚠️ Speko setup could not be verified. No call was submitted.${summary ? `\n${summary}` : ''}`);
        return;
      }
    } else {
      try {
        const query = new URLSearchParams({
          channel: 'call',
          provider: String(activeProvider || '').trim().toLowerCase(),
          network: '1',
          reachability: '1',
          timeout_ms: '7000',
        });
        const response = await getProviderPreflight(
          httpClient,
          ctx,
          scriptsApiBase,
          Object.fromEntries(query.entries()),
          {
            timeout: 12000,
            retry: { retries: 0 },
            headers: buildCallAdminHeaders(ctx.from?.id),
          },
        );
        ensureActive();
        const preflight = response?.data || {};
        if (preflight.success !== true) {
          const checks = Array.isArray(preflight.report?.checks) ? preflight.report.checks : [];
          const failedChecks = checks.filter((check) => String(check?.status || '').toLowerCase() === 'fail');
          const summary = failedChecks.map((check) =>
            `• ${escapeMarkdown(String(check.key || 'provider_setup'))}: ${escapeMarkdown(String(check.reason || check.suggestedFix || 'not_ready').slice(0, 160))}`,
          ).join('\n');
          await ctx.reply(`⚠️ ${toTitleCase(activeProvider)} call preflight failed. No call was submitted.${summary ? `\n${summary}` : ''}`);
          return;
        }
        providerPreflightSummary = 'Ready (credentials, webhook routing, and reachability checked)';
      } catch (error) {
        if (error instanceof OperationCancelledError) throw error;
        ensureActive();
        const report = error?.response?.data?.report;
        const failedChecks = Array.isArray(report?.checks)
          ? report.checks.filter((check) => String(check?.status || '').toLowerCase() === 'fail')
          : [];
        const summary = failedChecks.map((check) =>
          `• ${escapeMarkdown(String(check.key || 'provider_setup'))}: ${escapeMarkdown(String(check.reason || check.suggestedFix || 'not_ready').slice(0, 160))}`,
        ).join('\n');
        await ctx.reply(`⚠️ ${toTitleCase(activeProvider)} setup could not be verified. No call was submitted.${summary ? `\n${summary}` : ''}`);
        return;
      }
    }

    const toneValue = payload.emotion || 'auto';
    const urgencyValue = payload.urgency || 'auto';
    const techValue = payload.technical_level || 'auto';
    const hasAutoFields = [toneValue, urgencyValue, techValue].some((value) => value === 'auto');
    const attachedProfile = payload.call_profile || payload.conversation_profile || null;
    const placeholderSummary = formatPlaceholderSummary(configuration?.meta?.placeholderValues);
    const providerLabel = activeProvider ? toTitleCase(activeProvider) : 'Unknown';
    const expectedFollowUpMode = getExpectedFollowUpMode(attachedProfile || payload.purpose);

    const detailLines = [
      buildLine('📋', 'To', number),
      victimName ? buildLine('👤', 'Recipient', escapeMarkdown(victimName)) : null,
      buildLine('🧩', 'Script', escapeMarkdown(scriptName)),
      scriptFlowLabel ? buildLine('🧭', 'Flow', escapeMarkdown(scriptFlowLabel)) : null,
      buildLine('🪪', 'Attached profile', escapeMarkdown(attachedProfile || 'None')),
      scriptObjectiveTags.length
        ? buildLine('🏷️', 'Objective tags', escapeMarkdown(scriptObjectiveTags.join(', ')))
        : null,
      buildLine('🎤', 'Voice', escapeMarkdown(payload.voice_model || 'Auto (best for flow)')),
      payload.speko_agent_id
        ? buildLine('🧠', 'Speko agent', escapeMarkdown(payload.speko_agent_id))
        : null,
      payload.purpose ? buildLine('🎯', 'Purpose', escapeMarkdown(payload.purpose)) : null,
      buildLine('📡', 'Provider', escapeMarkdown(providerLabel)),
      buildLine('🧪', 'Preflight', escapeMarkdown(providerPreflightSummary)),
      buildLine('🧰', 'Shared tools', escapeMarkdown(sharedToolSummary)),
      modelCatalogSummary
        ? buildLine('🧪', 'Model compatibility', escapeMarkdown(modelCatalogSummary))
        : null,
      buildLine('🗨️', 'Opening greeting', escapeMarkdown(payload.first_message)),
      buildLine('🔒', 'Profile lock', escapeMarkdown(formatCallProfileLockState(payload.conversation_profile_lock))),
      buildLine('🧩', 'Placeholder values', escapeMarkdown(placeholderSummary)),
      buildLine('🪜', 'Follow-up mode', escapeMarkdown(expectedFollowUpMode))
    ].filter(Boolean);

    if (toneValue !== 'auto') {
      detailLines.push(buildLine('🎙️', 'Tone', toneValue));
    }
    if (urgencyValue !== 'auto') {
      detailLines.push(buildLine('⏱️', 'Urgency', urgencyValue));
    }
    if (techValue !== 'auto') {
      detailLines.push(buildLine('🧠', 'Technical level', techValue));
    }
    if (hasAutoFields) {
      detailLines.push(tipLine('⚙️', 'Mode: Auto'));
    }

    let callBriefKeyboard = null;
    if (hasAutoFields) {
      const detailsKey = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      if (!ctx.session.callDetailsCache) {
        ctx.session.callDetailsCache = {};
      }
      if (!ctx.session.callDetailsKeys) {
        ctx.session.callDetailsKeys = [];
      }
      ctx.session.callDetailsCache[detailsKey] = [
        'ℹ️ Call Details:',
        `• Tone: ${toneValue}`,
        `• Urgency: ${urgencyValue}`,
        `• Technical level: ${techValue}`
      ].join('\n');
      ctx.session.callDetailsKeys.push(detailsKey);
      if (ctx.session.callDetailsKeys.length > 10) {
        const oldestKey = ctx.session.callDetailsKeys.shift();
        if (oldestKey) {
          delete ctx.session.callDetailsCache[oldestKey];
        }
      }
      callBriefKeyboard = {
        inline_keyboard: [[{ text: 'ℹ️ Details', callback_data: buildCallbackData(ctx, `CALL_DETAILS:${detailsKey}`) }]]
      };
    }

    const callBriefMessage = await renderMenu(ctx, section('🔍 Call Launch Summary', detailLines), callBriefKeyboard, {
      payload: { parse_mode: 'Markdown' }
    });
    const launchConfirmation = await askOptionWithButtons(
      conversation,
      ctx,
      section('✅ Confirm Call Launch', [
        'Review the summary above, then confirm the call.',
        'The summary will be cleared once you confirm or cancel.'
      ]),
      [
        { id: 'confirm', label: '✅ Confirm and call' },
        { id: 'cancel', label: '❌ Cancel' }
      ],
      {
        prefix: 'call-launch-confirm',
        columns: 1,
        ensureActive,
        keepMessage: callBriefMessage
      }
    );
    ensureActive();
    await dismissMenuMessage(ctx, callBriefMessage);
    if (!launchConfirmation || launchConfirmation.id !== 'confirm') {
      await ctx.reply(cancelledMessage('Call setup', 'Use /call to start again.'), {
        parse_mode: 'Markdown',
        reply_markup: buildBackToMenuReplyMarkup(ctx, {
          backAction: 'CALL',
          backLabel: '⬅️ Back to Call'
        })
      });
      return;
    }
    await sendEphemeral(ctx, '⏳ Making the call…');

    let providerBeforeSubmit;
    try {
      providerBeforeSubmit = await getActiveCallProvider(ctx.from?.id);
      ensureActive();
    } catch (error) {
      console.warn('Failed to revalidate provider before call submission:', error?.message || error);
      const providerError = new Error('Could not verify the active provider before submission. No call was submitted; restart setup when the API is available.');
      providerError.userMessage = providerError.message;
      throw providerError;
    }
    if (String(providerBeforeSubmit || '').toLowerCase() !== providerSnapshot) {
      const providerError = new Error('Call provider changed during setup. No call was submitted; restart setup using the current provider.');
      providerError.userMessage = providerError.message;
      throw providerError;
    }
    assertSpekoExclusivePayload({
      exclusiveMode: providerSnapshot === 'speko',
      providerSnapshot: providerBeforeSubmit,
      payloadProvider: outboundPayload?.preferred_provider,
    });

    const payloadForLog = { ...payload };
    if (payloadForLog.prompt) {
      payloadForLog.prompt = `${payloadForLog.prompt.substring(0, 50)}${payloadForLog.prompt.length > 50 ? '...' : ''}`;
    }

    console.log('Sending call request to API');

    const controller = new AbortController();
    const release = registerAbortController(ctx, controller);
    outboundSupportReference = providerSnapshot === 'speko' ? randomUUID() : null;
    let data;
    try {
      const response = await submitCallAfterAttemptGuard({
        attempt: {
          telegram_id: String(ctx.from?.id || ''),
          idempotency_key: String(outboundPayload?.idempotency_key || ''),
          request_id: outboundSupportReference,
          provider: providerSnapshot,
        },
        persistAttempt: async (attempt) => {
          await savePendingCallAttempt(attempt);
          outboundAttemptGuardPersisted = true;
        },
        submit: (attempt) => {
          ensureActive();
          outboundRequestStarted = true;
          return httpClient.post(ctx, `${config.apiUrl}/outbound-call`, payload, {
            headers: buildOutboundCallHeaders(attempt.request_id),
            timeout: 30000,
            signal: controller.signal,
            retry: { retries: 0 }
          });
        }
      });
      data = response?.data;
      outboundCallConfirmed = Boolean(data?.success && data?.call_sid);
      outboundResponseCallId = data?.call_sid ? String(data.call_sid) : null;
      outboundResponseRequestId = httpClient.getRequestId({ response }) || outboundSupportReference;
      ensureActive();
    } finally {
      release();
    }
    if (data?.success && data.call_sid) {
      await clearPendingCallAttempt(ctx.from?.id);
      if (ctx.session) delete ctx.session.pendingCallAttempt;
      outboundAttemptGuardPersisted = false;
      flow.touch('completed');
      const supportReference = outboundResponseRequestId || outboundSupportReference;
      await ctx.reply(`✅ Call accepted by ${toTitleCase(providerSnapshot)}. I’ll send status updates as they arrive.\nCall reference: ${escapeMarkdown(data.call_sid)}${supportReference ? `\nSupport reference: ${escapeMarkdown(supportReference)}` : ''}`);
    } else {
      const requestId = httpClient.getRequestId({ response: { data } }) || outboundResponseRequestId || outboundSupportReference;
      await persistUncertainAttempt(requestId);
      await notifyCallError(ctx, 'The API response did not confirm the call. Check call history before trying again; no second call can be started until this attempt is reconciled.', requestId);
    }
  } catch (error) {
    if (error instanceof OperationCancelledError || error?.name === 'AbortError' || error?.name === 'CanceledError') {
      const requestId = httpClient.getRequestId(error) || outboundResponseRequestId || outboundSupportReference;
      if (outboundRequestStarted && !outboundCallConfirmed) {
        const persisted = await persistUncertainAttempt(requestId);
        await notifyCallError(ctx, getCallCancellationMessage({
          submissionStarted: true,
          pendingAttemptPersisted: outboundAttemptGuardPersisted || persisted,
        }), requestId);
      } else if (outboundCallConfirmed) {
        await clearPendingCallAttempt(ctx.from?.id).catch(() => {});
        if (ctx.session) delete ctx.session.pendingCallAttempt;
        outboundAttemptGuardPersisted = false;
        await notifyCallError(ctx, getCallCancellationMessage({
          submissionStarted: true,
          callConfirmed: true,
          callReference: escapeMarkdown(outboundResponseCallId || ''),
        }), requestId);
      }
      console.log('Call flow cancelled');
      return;
    }

    const requestId = httpClient.getRequestId(error) || outboundResponseRequestId || outboundSupportReference;
    const uncertainSubmission =
      isCallOutcomeUncertain(error.response?.data) ||
      (error.response?.status >= 500 && error.response?.data?.uncertain !== false) ||
      (!error.response && Boolean(error.request)) ||
      error.response?.data?.code === 'idempotency_in_progress';
    if (uncertainSubmission) {
      await persistUncertainAttempt(requestId);
    } else if (outboundRequestStarted) {
      // A definite API rejection did not create a call; release the guard so
      // a corrected, explicit user attempt can proceed.
      await clearPendingCallAttempt(ctx.from?.id).catch(() => {});
      if (ctx.session) delete ctx.session.pendingCallAttempt;
      outboundAttemptGuardPersisted = false;
    }
    console.error('Call error:', {
      status: error.response?.status,
      code: error.response?.data?.code || error.code || 'call_request_failed',
      request_id: requestId,
    });

    let handled = false;
    if (error.response) {
      const status = error.response.status;
      const apiError = (error.response.data?.error || '').toString();
      const callFailureMessage = getCallFailureMessage(status, error.response.data);
      const unknownBusinessMatch = apiError.match(/Unknown business_id "([^"]+)"/i);
      if (isCallOutcomeUncertain(error.response.data)) {
        await notifyCallError(
          ctx,
          callFailureMessage,
          requestId,
        );
        handled = true;
      } else if (unknownBusinessMatch) {
        const invalidId = unknownBusinessMatch[1];
        await notifyCallError(ctx, `${tipLine('🧩', `Unrecognized service “${escapeMarkdown(invalidId)}”. Choose a valid profile.`)}`, requestId);
        handled = true;
      } else if (callFailureMessage && status < 500) {
        await notifyCallError(ctx, `${tipLine('🔍', escapeMarkdown(callFailureMessage))}`, requestId);
        handled = true;
      } else if (status === 400) {
        await notifyCallError(ctx, 'Invalid request. Check the provided details and try again.', requestId);
        handled = true;
      } else if (status === 401 || status === 403) {
        await notifyCallError(ctx, 'Not authorized. Check the ADMIN token / API secret.', requestId);
        handled = true;
      } else if (status >= 500) {
        await notifyCallError(
          ctx,
          callFailureMessage,
          requestId,
        );
        handled = true;
      }

      if (!handled) {
        const errorData = error.response.data;
        const userMessage = callFailureMessage || `Call failed with status ${status}: ${errorData?.error || error.response.statusText}`;
        await notifyCallError(ctx, `${tipLine('🔍', escapeMarkdown(userMessage))}`, requestId);
        handled = true;
      }
    } else if (error.request) {
      await notifyCallError(
        ctx,
        'The connection ended before the call was confirmed. The provider may have accepted it. Check call history and do not create another call until the outcome is confirmed.',
        requestId,
      );
      handled = true;
    } else {
      await notifyCallError(ctx, httpClient.getUserMessage(error, `Unexpected error: ${escapeMarkdown(error.message)}`), requestId);
      handled = true;
    }

    await safeReset(ctx, 'call_flow_error', {
      message: '⚠️ Setup interrupted — restarting call setup...',
      menuHint: '📋 Use /call to try again or /menu for other actions.'
    });
  }
}

function registerCallCommand(bot) {
  bot.command('call', async (ctx) => {
    try {
      console.log(`Call command started by user ${ctx.from?.id || 'unknown'}`);
      const access = await getAccessProfile(ctx);
      if (!access.isAuthorized) {
        return ctx.reply('❌ Access denied. Your account is not authorized for this action.');
      }
      await ctx.conversation.enter('call-conversation');
    } catch (error) {
      console.error('Error starting call conversation:', error);
      await ctx.reply('❌ Could not start call process. Please try again.');
    }
  });
}

module.exports = {
  callFlow,
  registerCallCommand
};
