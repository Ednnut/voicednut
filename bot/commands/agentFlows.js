'use strict';

const crypto = require('crypto');
const SENSITIVE_TEMPLATE_MODEL_PATTERN = /https?:\/\/|bearer\s|(?:sk|pk|api)[-_][A-Za-z0-9_-]{16,}|(?:\+?\d[\d\s().-]{8,}\d)/i;

function inspectWorkflowGraph(workflow) {
  const graph = workflow?.graph;
  if (
    !graph
    || typeof graph !== 'object'
    || !Array.isArray(graph.nodes)
    || !Array.isArray(graph.edges)
    || typeof graph.entryNodeId !== 'string'
  ) {
    return { valid: false, errors: ['Speko returned an invalid workflow graph.'], warnings: [] };
  }

  const errors = [];
  const warnings = [];
  const nodes = graph.nodes;
  const edges = graph.edges;
  const nodeIds = nodes.map((node) => String(node?.id || ''));
  const nodeIdSet = new Set(nodeIds.filter(Boolean));
  const duplicateNodeIds = nodeIds.filter((id, index) => id && nodeIds.indexOf(id) !== index);
  if (nodeIds.some((id) => !id)) errors.push('One or more workflow steps have no ID.');
  if (duplicateNodeIds.length) errors.push(`Duplicate step IDs: ${[...new Set(duplicateNodeIds)].slice(0, 5).join(', ')}.`);
  if (!nodeIdSet.has(graph.entryNodeId)) errors.push(`Entry step "${graph.entryNodeId}" is missing.`);
  if (edges.filter((edge) => !edge?.from).length > 8) {
    errors.push('The workflow exceeds Speko’s limit of 8 global intents.');
  }

  const edgeIds = new Set();
  const outgoing = new Map(nodes.map((node) => [String(node?.id || ''), []]));
  for (const edge of edges) {
    const edgeId = String(edge?.id || '');
    const to = String(edge?.to || '');
    const from = edge?.from == null || edge.from === '' ? null : String(edge.from);
    if (!edgeId) errors.push('One or more workflow branches have no ID.');
    else if (edgeIds.has(edgeId)) errors.push(`Duplicate branch ID: ${edgeId}.`);
    edgeIds.add(edgeId);
    if (!nodeIdSet.has(to)) errors.push(`Branch "${edgeId || '(unnamed)'}" points to missing step "${to || '(empty)'}".`);
    if (from && !nodeIdSet.has(from)) errors.push(`Branch "${edgeId || '(unnamed)'}" starts at missing step "${from}".`);
    if (from && outgoing.has(from)) outgoing.get(from).push(edge);
    for (const exceptNodeId of Array.isArray(edge?.exceptNodeIds) ? edge.exceptNodeIds : []) {
      if (!nodeIdSet.has(String(exceptNodeId))) {
        errors.push(`Global branch "${edgeId || '(unnamed)'}" excludes missing step "${exceptNodeId}".`);
      }
    }
  }

  for (const node of nodes) {
    const id = String(node?.id || '');
    const kind = String(node?.kind || '');
    if (kind !== 'end' && !outgoing.get(id)?.some((edge) => edge?.condition?.type === 'unconditional')) {
      warnings.push(`Step "${id}" has no unconditional fallback branch.`);
    }
    if (node?.mustBeHeard === true && !nodeIdSet.has(String(node.unheardFallback || ''))) {
      errors.push(`Step "${id}" requires an unheard fallback, but its target is missing.`);
    }
    if (kind === 'tool') {
      const toolOutcomes = new Set((outgoing.get(id) || [])
        .filter((edge) => edge?.condition?.type === 'tool_result')
        .map((edge) => String(edge.condition.on || '')));
      if (!toolOutcomes.has('success')) warnings.push(`Tool step "${id}" has no success branch.`);
      if (!toolOutcomes.has('failure')) warnings.push(`Tool step "${id}" has no failure branch.`);
    }
  }

  const reachable = new Set();
  const queue = nodeIdSet.has(graph.entryNodeId) ? [graph.entryNodeId] : [];
  const globalTargets = edges
    .filter((edge) => !edge?.from)
    .map((edge) => String(edge?.to || ''))
    .filter((id) => nodeIdSet.has(id));
  while (queue.length) {
    const id = queue.shift();
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const edge of outgoing.get(id) || []) {
      const target = String(edge?.to || '');
      if (nodeIdSet.has(target) && !reachable.has(target)) queue.push(target);
    }
    for (const target of globalTargets) {
      if (!reachable.has(target)) queue.push(target);
    }
  }
  const unreachable = [...nodeIdSet].filter((id) => !reachable.has(id));
  if (unreachable.length) {
    warnings.push(`Potentially unreachable steps: ${unreachable.slice(0, 8).join(', ')}${unreachable.length > 8 ? ` (+${unreachable.length - 8} more)` : ''}.`);
  }
  return { valid: errors.length === 0, errors, warnings };
}

function createAgentFlowsMenu({
  fetchAgentCatalog,
  fetchAgentDetails,
  fetchAgentVersions,
  fetchAgentOperations,
  hasNamedReleaseApprovalToken,
  recordReleaseApproval,
  fetchReleaseApprovalHistory,
  fetchAgentCalls,
  fetchDraftSummary,
  previewAgentRelease,
  revalidateAgentRelease,
  fetchReleaseOperations,
  reconcileReleaseOperation,
  fetchVoiceCatalog,
  fetchModelCatalog,
  fetchCatalogValidation,
  fetchAgentTools,
  fetchAvailableAgentTools,
  fetchKnowledgeBases,
  fetchKnowledgeBaseDetails,
  fetchEvaluationReports,
  fetchEvaluationReportPage,
  fetchLifecycleEvents,
  recordReadinessAcknowledgements,
  recordLifecycleReconciliation,
  recordEvaluationReport,
  fetchAgentWorkflowGraph,
  fetchCallScripts,
  updateCallScript,
  updateAgentDraft,
  deployAgentDraft,
  rollbackAgent,
  askOptionWithButtons,
  askScriptSelectionWithPagination,
  confirm,
  promptText,
  previewCallScript,
  formatApiError,
  escapeMarkdown,
  getCallScriptLifecycleState,
}) {
  const dependencies = {
    fetchAgentCatalog,
    fetchAgentDetails,
    fetchAgentVersions,
    fetchAgentOperations,
    hasNamedReleaseApprovalToken,
    recordReleaseApproval,
    fetchReleaseApprovalHistory,
    fetchAgentCalls,
    fetchDraftSummary,
    previewAgentRelease,
    revalidateAgentRelease,
    fetchReleaseOperations,
    reconcileReleaseOperation,
    fetchVoiceCatalog,
    fetchModelCatalog,
    fetchCatalogValidation,
    fetchAgentTools,
    fetchAvailableAgentTools,
    fetchKnowledgeBases,
    fetchKnowledgeBaseDetails,
    fetchEvaluationReports,
    fetchEvaluationReportPage,
    fetchLifecycleEvents,
    recordReadinessAcknowledgements,
    recordLifecycleReconciliation,
    recordEvaluationReport,
    fetchAgentWorkflowGraph,
    fetchCallScripts,
    updateCallScript,
    updateAgentDraft,
    deployAgentDraft,
    rollbackAgent,
    askOptionWithButtons,
    askScriptSelectionWithPagination,
    confirm,
    promptText,
    previewCallScript,
    formatApiError,
    escapeMarkdown,
    getCallScriptLifecycleState,
  };
  for (const [name, dependency] of Object.entries(dependencies)) {
    if (typeof dependency !== 'function') {
      throw new TypeError(`${name} must be a function`);
    }
  }

  const escape = (value) => escapeMarkdown(String(value || ''));
  const previewConfigValue = (value) => {
    if (value === undefined || value === null) return 'not set';
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    const compact = raw.replace(/\s+/g, ' ').trim();
    return `${escape(compact.slice(0, 180))}${compact.length > 180 ? '…' : ''}`;
  };
  const parseJsonObject = (value, label, allowedFields, maxLength = 4000) => {
    if (value.length > maxLength) throw new Error(`${label} JSON must be ${maxLength} characters or fewer.`);
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch (_error) {
      throw new Error(`Enter valid JSON for ${label}.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${label} must be a JSON object.`);
    }
    const unsupported = Object.keys(parsed).filter((key) => !allowedFields.has(key));
    if (unsupported.length) {
      throw new Error(`Unsupported ${label} field(s): ${unsupported.slice(0, 5).join(', ')}.`);
    }
    return parsed;
  };
  const normalizeIntent = (intent) => {
    if (typeof intent.language !== 'string' || !intent.language.trim()) {
      throw new Error('Routing intent must include a language, such as en-US.');
    }
    let language;
    try {
      [language] = Intl.getCanonicalLocales(intent.language.trim());
    } catch (_error) {
      throw new Error('Enter a valid BCP-47 language tag, such as en-US.');
    }
    if (
      intent.optimizeFor !== undefined
      && !['latency', 'quality', 'cost'].includes(intent.optimizeFor)
    ) {
      throw new Error('optimizeFor must be latency, quality, or cost.');
    }
    return {
      language,
      ...(intent.optimizeFor !== undefined ? { optimizeFor: intent.optimizeFor } : {}),
    };
  };
  const normalizeLlmOptions = (options) => {
    if (!Object.keys(options).length) {
      throw new Error('Provide at least one language-model option.');
    }
    if (options.temperature !== undefined
      && (typeof options.temperature !== 'number' || !Number.isFinite(options.temperature))) {
      throw new Error('temperature must be a finite JSON number.');
    }
    if (options.maxTokens !== undefined
      && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens < 1)) {
      throw new Error('maxTokens must be a positive integer.');
    }
    if (options.model !== undefined
      && (typeof options.model !== 'string'
        || !options.model.trim()
        || options.model.length > 128
        || SENSITIVE_TEMPLATE_MODEL_PATTERN.test(options.model))) {
      throw new Error('model must be a non-empty ID of at most 128 characters and cannot contain credentials, URLs, or phone numbers.');
    }
    if (options.reasoningEffort !== undefined
      && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(options.reasoningEffort)) {
      throw new Error('reasoningEffort must be none, minimal, low, medium, high, or xhigh.');
    }
    return {
      ...options,
      ...(typeof options.model === 'string' ? { model: options.model.trim() } : {}),
    };
  };
  const normalizeSafeAgentTemplate = (templateText) => {
    const template = parseJsonObject(
      templateText,
      'agent template',
      new Set(['schemaVersion', 'settings']),
      4000,
    );
    if (template.schemaVersion !== 1 || !template.settings
      || typeof template.settings !== 'object' || Array.isArray(template.settings)) {
      throw new Error('Template must use schemaVersion 1 and include a settings object.');
    }
    const settings = template.settings;
    const unknownSettings = Object.keys(settings)
      .filter((key) => !['voice', 'intent', 'llmOptions'].includes(key));
    if (unknownSettings.length) {
      throw new Error(`Template includes unsupported setting(s): ${unknownSettings.slice(0, 5).join(', ')}.`);
    }
    const normalized = {};
    if (settings.voice !== undefined) {
      if (typeof settings.voice !== 'string' || !settings.voice.trim() || settings.voice.length > 128) {
        throw new Error('Template voice must be a non-empty catalog voice ID.');
      }
      normalized.voice = settings.voice.trim();
    }
    if (settings.intent !== undefined) {
      normalized.intent = normalizeIntent(parseJsonObject(
        JSON.stringify(settings.intent),
        'routing intent',
        new Set(['language', 'optimizeFor']),
      ));
    }
    if (settings.llmOptions !== undefined) {
      normalized.llmOptions = normalizeLlmOptions(parseJsonObject(
        JSON.stringify(settings.llmOptions),
        'language-model options',
        new Set(['temperature', 'maxTokens', 'model', 'reasoningEffort']),
      ));
    }
    if (!Object.keys(normalized).length) throw new Error('Template contains no supported settings.');
    return { schemaVersion: 1, settings: normalized };
  };
  const buildSafeAgentTemplate = (profile, voiceCatalog) => {
    const settings = {};
    const warnings = [];
    if (profile?.intent && typeof profile.intent === 'object') {
      try {
        settings.intent = normalizeIntent({
          language: profile.intent.language,
          ...(profile.intent.optimizeFor ? { optimizeFor: profile.intent.optimizeFor } : {}),
        });
      } catch (_error) {
        warnings.push('Routing intent was omitted because its value was not valid.');
      }
    }
    if (profile?.llmOptions && typeof profile.llmOptions === 'object') {
      try {
        const sourceOptions = Object.fromEntries(
          ['temperature', 'maxTokens', 'model', 'reasoningEffort']
            .filter((key) => profile.llmOptions[key] !== undefined)
            .map((key) => [key, profile.llmOptions[key]]),
        );
        if (typeof sourceOptions.model === 'string'
          && SENSITIVE_TEMPLATE_MODEL_PATTERN.test(sourceOptions.model)) {
          delete sourceOptions.model;
          warnings.push('Language-model ID was omitted because it resembles a URL, credential, or phone number.');
        }
        if (Object.keys(sourceOptions).length) {
          settings.llmOptions = normalizeLlmOptions(sourceOptions);
        }
      } catch (_error) {
        warnings.push('Language-model options were omitted because their values were not valid.');
      }
    }
    const voice = typeof profile?.voice === 'string' ? profile.voice.trim() : '';
    if (voice) {
      const matches = Array.isArray(voiceCatalog?.voices)
        ? voiceCatalog.voices.filter((entry) => (
          entry?.id === voice
          && typeof entry.vendor === 'string'
          && entry.vendor.trim()
          && typeof entry.name === 'string'
          && entry.name.trim()
        ))
        : [];
      if (matches.length === 1) settings.voice = voice;
      else warnings.push('Voice was omitted because it could not be matched uniquely to the supported catalog.');
    }
    return { template: { schemaVersion: 1, settings }, warnings };
  };
  const rethrowIfCancelled = (error) => {
    if (error?.name === 'OperationCancelledError') throw error;
  };
  const getVersionRecords = (entries) => {
    if (!Array.isArray(entries)) {
      throw new Error('Speko returned an invalid agent version list.');
    }

    const records = entries
      .map((entry) => ({
        version: Number(entry?.version_number),
        status: String(entry?.status || '').trim(),
      }))
      .filter((entry) => Number.isSafeInteger(entry.version) && entry.version > 0);
    if (entries.length > 0 && records.length === 0) {
      throw new Error('Speko returned no valid agent version numbers.');
    }
    return [...new Map(records.map((record) => [record.version, record])).values()]
      .sort((left, right) => right.version - left.version);
  };

  const getVersions = (entries) => getVersionRecords(entries).map(({ version }) => version);
  const describeChangedFields = (fields) => {
    if (!Array.isArray(fields) || !fields.length) return 'not reported';
    const labels = {
      firstMessage: 'opening message',
      systemPrompt: 'system prompt',
      voiceInstructions: 'voice instructions',
      llmOptions: 'language-model options',
      intent: 'routing intent',
      workflow: 'workflow',
    };
    const changes = fields.slice(0, 10).map((field) => (
      labels[field] || String(field).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    ));
    return `${changes.join(', ')}${fields.length > 10 ? ` (+${fields.length - 10} more)` : ''}`;
  };
  const selectItem = (conversation, ctx, options) => (
    askScriptSelectionWithPagination(conversation, ctx, options)
  );
  const formatAgentError = (error, action, uncertain = false) => (
    `${formatApiError(error, action)}${getRequestId(error)
      ? `\nRequest ID: ${escape(getRequestId(error))}`
      : ''}${uncertain
      ? '\nThe provider outcome may be uncertain. Do not retry yet; refresh the agent draft or version history first.'
      : ''}`
  );
  const getRequestId = (value) => {
    const raw = value?.request_id
      || value?.requestId
      || value?.response?.headers?.['x-request-id']
      || value?.response?.headers?.['x-requestid']
      || value?.response?.data?.request_id
      || value?.response?.data?.requestId;
    return typeof raw === 'string' ? raw.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 80) : '';
  };
  const isDraftVersionConflict = (error) => (
    error?.code === 'speko_agent_draft_version_conflict'
    || error?.response?.data?.error === 'speko_agent_draft_version_conflict'
  );
  const getDraftVersion = (summary) => (
    summary?.has_draft === true
    && Number.isSafeInteger(Number(summary.draft_version_number))
    && Number(summary.draft_version_number) > 0
      ? Number(summary.draft_version_number)
      : null
  );
  const safeAgentId = (agent) => String(agent?.id || '').trim();
  const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
  const getBindingSnapshot = (scripts, agentId) => {
    if (!Array.isArray(scripts)) throw new Error('Call-script list returned an invalid response.');
    return scripts
      .filter((script) => String(script?.speko_agent_id || '').trim() === agentId)
      .map((script) => ({
        id: String(script.id),
        name: String(script.name || script.id),
        lifecycleState: String(getCallScriptLifecycleState(script) || 'draft').toLowerCase(),
        version: Number.isSafeInteger(Number(script.speko_agent_version))
          && Number(script.speko_agent_version) > 0
          ? Number(script.speko_agent_version)
          : null,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  };

  async function showReadiness(conversation, ctx, ensureActive, agent, addressed = new Set()) {
    const agentId = safeAgentId(agent);
    const results = await Promise.allSettled([
      fetchAgentDetails(agentId),
      fetchDraftSummary(agentId),
      fetchCatalogValidation(agentId, true),
      fetchAgentTools(agentId),
      fetchAvailableAgentTools(agentId),
      fetchKnowledgeBases(agentId),
      fetchLifecycleEvents(agentId, { operation: 'readiness_review', status: 'acknowledged' }),
    ]);
    ensureActive();
    const labels = ['Agent profile', 'Draft', 'Model compatibility', 'Configured tools', 'Available tools', 'Knowledge bases', 'Readiness acknowledgement history'];
    const lines = [`Readiness for ${agent.label || agentId} (${agentId})`];
    for (let index = 0; index < results.length; index += 1) {
      if (results[index].status === 'rejected') {
        rethrowIfCancelled(results[index].reason);
        lines.push(`${labels[index]}: unavailable (${formatApiError(results[index].reason, 'Readiness check failed')})`);
      }
    }

    const [profile, draft, validation, tools, availableTools, knowledgeBases] = results.map(
      (result) => result.status === 'fulfilled' ? result.value : null,
    );
    const acknowledgedKeys = new Set(addressed);
    const currentLiveVersion = Number(profile?.version_number ?? profile?.versionNumber);
    if (profile && typeof profile === 'object') {
      const liveVersion = profile.version_number ?? profile.versionNumber;
      const voice = profile.voice || profile.voiceId || profile.voice_id;
      lines.push(`Live profile: ${profile.name || agent.label || agentId}${liveVersion ? ` · v${liveVersion}` : ''}${voice ? ` · voice ${voice}` : ''}`);
      if (profile.intent?.language || profile.intent?.optimizeFor) {
        lines.push(`Intent: ${[
          profile.intent.language,
          profile.intent.optimizeFor ? `optimize for ${profile.intent.optimizeFor}` : '',
        ].filter(Boolean).join(' · ')}`);
      }
    } else if (results[0].status === 'fulfilled') {
      lines.push('Agent profile: invalid response');
    }

    if (draft && typeof draft === 'object') {
      const status = draft.stale
        ? 'stale; review in Speko before editing or deploying'
        : draft.has_draft
          ? `draft v${draft.draft_version_number || 'unknown'}`
          : 'no pending draft';
      const changedFields = Array.isArray(draft.changed_fields) ? draft.changed_fields : [];
      const changedSummary = changedFields.length ? describeChangedFields(changedFields) : '';
      lines.push(`Draft: ${status}${changedSummary ? ` · changed: ${changedSummary}` : ''}`);
    } else if (results[1].status === 'fulfilled') {
      lines.push('Draft: invalid response');
    }

    if (validation && typeof validation === 'object') {
      const checks = Array.isArray(validation.checks)
        ? validation.checks.map((check) => `${check.layer}: ${check.status}`).join(', ')
        : '';
      lines.push(`Model compatibility: ${validation.status || 'unknown'}${checks ? ` · ${checks}` : ''}`);
      if (validation.reason) lines.push(`Model note: ${validation.reason}`);
    } else if (results[2].status === 'fulfilled') {
      lines.push('Model compatibility: invalid response');
    }

    if (Array.isArray(tools) && Array.isArray(availableTools)) {
      const availableNames = new Set(availableTools.map((tool) => String(tool?.name || tool?.id || '')).filter(Boolean));
      const toolNames = tools.map((tool) => String(tool?.name || tool?.id || '')).filter(Boolean);
      const unavailableNames = toolNames.filter((name) => !availableNames.has(name));
      const availableCount = toolNames.length - unavailableNames.length;
      lines.push(`Tools: ${availableCount}/${toolNames.length} available${unavailableNames.length
        ? ` · unavailable: ${unavailableNames.slice(0, 10).map(escape).join(', ')}${unavailableNames.length > 10 ? ` (+${unavailableNames.length - 10} more)` : ''}`
        : ''}`);
      const schemaErrors = [];
      const schemaWarnings = [];
      const seenNames = new Set();
      for (const tool of tools) {
        const name = String(tool?.name || tool?.id || '').trim();
        const label = escape(name || 'unnamed tool');
        if (!name) schemaErrors.push('A configured tool has no name or ID.');
        else if (seenNames.has(name)) schemaErrors.push(`Duplicate tool name or ID: ${label}.`);
        else seenNames.add(name);
        if (typeof tool?.description !== 'string' || !tool.description.trim()) {
          schemaWarnings.push(`${label} has no description.`);
        }
        const parameters = tool?.parameters;
        if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
          schemaErrors.push(`${label} has no object-shaped parameters schema.`);
          continue;
        }
        if (parameters.type !== undefined && parameters.type !== 'object') {
          schemaErrors.push(`${label} parameters root must use type object.`);
        }
        if (
          parameters.properties !== undefined
          && (!parameters.properties
            || typeof parameters.properties !== 'object'
            || Array.isArray(parameters.properties))
        ) {
          schemaErrors.push(`${label} parameters properties must be an object.`);
        }
        if (parameters.required !== undefined) {
          if (!Array.isArray(parameters.required)
            || parameters.required.some((field) => typeof field !== 'string')) {
            schemaErrors.push(`${label} required fields must be a string array.`);
          } else if (parameters.properties
            && parameters.required.some((field) => !Object.prototype.hasOwnProperty.call(parameters.properties, field))) {
            schemaWarnings.push(`${label} requires a field missing from properties.`);
          }
        }
      }
      lines.push(`Tool schema validation: ${schemaErrors.length} error(s), ${schemaWarnings.length} warning(s)`);
      for (const finding of [...schemaErrors, ...schemaWarnings].slice(0, 5)) {
        lines.push(`Tool finding: ${finding}`);
      }
      if (schemaErrors.length) {
        lines.push('Tool remediation: correct the reported parameter schema in Speko Tools; Voicednut did not change it.');
      }
      if (unavailableNames.length) {
        lines.push('Tool remediation: review the named tool or reconnect its backing app in Speko; credentials are not displayed here.');
      }
      lines.push('Tool configuration is not versioned with the agent; edits can affect calls using pinned agent versions.');
    } else if (Array.isArray(tools) || Array.isArray(availableTools)) {
      lines.push('Tool availability: partial response; refresh the readiness check');
    } else if (results[3].status === 'fulfilled') {
      lines.push('Configured tools: invalid response');
    }
    if (results[4].status === 'fulfilled' && !Array.isArray(availableTools)) {
      lines.push('Available tools: invalid response');
    }

    if (Array.isArray(knowledgeBases)) {
      lines.push(`Knowledge bases: ${knowledgeBases.length}`);
      const knowledgeBaseIds = knowledgeBases
        .map((knowledgeBase) => String(knowledgeBase?.id || knowledgeBase?.knowledgeBaseId || '').trim())
        .filter(Boolean);
      const details = await Promise.allSettled(knowledgeBaseIds.map((knowledgeBaseId) => (
        fetchKnowledgeBaseDetails(knowledgeBaseId)
      )));
      ensureActive();
      const failures = [];
      details.forEach((result, index) => {
        if (result.status === 'rejected') {
          failures.push(`${knowledgeBaseIds[index]}: ${formatApiError(result.reason, 'Knowledge-base details unavailable')}`);
        } else if (!Array.isArray(result.value?.documents)) {
          failures.push(`${knowledgeBaseIds[index]}: invalid detail response`);
        }
      });
      const invalidIds = knowledgeBases.length - knowledgeBaseIds.length;
      if (invalidIds) failures.push(`${invalidIds} knowledge-base record(s) had no ID`);
      const documentStatuses = new Map([
        ['ready', 0],
        ['processing', 0],
        ['pending', 0],
        ['failed', 0],
        ['unknown', 0],
      ]);
      const failedDocuments = [];
      const documentIssues = [];
      for (const result of details) {
        if (result.status !== 'fulfilled' || !Array.isArray(result.value?.documents)) continue;
        for (const document of result.value.documents) {
          const status = documentStatuses.has(document?.status) ? document.status : 'unknown';
          documentStatuses.set(status, documentStatuses.get(status) + 1);
          if (status === 'unknown') {
            documentIssues.push('A knowledge document has an unknown processing status.');
          }
          const filename = String(document?.filename || '').trim();
          if (filename && !/\.(txt|md)$/i.test(filename)) {
            documentIssues.push(`${escape(filename.slice(0, 80))} is outside the documented .txt/.md formats.`);
          }
          const contentType = String(document?.contentType || '').trim().toLowerCase();
          if (contentType && ![
            'text/plain',
            'text/markdown',
            'text/x-markdown',
            'application/x-markdown',
          ].includes(contentType)) {
            documentIssues.push(`${escape(filename || 'A knowledge document')} has an undocumented content type.`);
          }
          if (status === 'failed') {
            failedDocuments.push(escape(filename || document?.id || 'unnamed document'));
          }
        }
      }
      const documentCount = [...documentStatuses.values()].reduce((total, count) => total + count, 0);
      const statusSummary = [...documentStatuses]
        .filter(([, count]) => count > 0)
        .map(([status, count]) => `${count} ${status}`)
        .join(', ');
      lines.push(`Knowledge documents: ${documentCount}${statusSummary ? ` (${statusSummary})` : ''}`);
      if (documentCount === 0) {
        lines.push('Remediation: upload a .txt or .md reference file in Speko Knowledge; search is offered only after a document is Ready.');
      } else if (documentStatuses.get('ready') === 0) {
        lines.push('Remediation: wait for Processing documents to finish. Re-upload Failed documents as .txt or .md; search is offered only after a document is Ready.');
      }
      if (failedDocuments.length) {
        lines.push(`Failed documents: ${failedDocuments.slice(0, 3).join(', ')}${failedDocuments.length > 3 ? ` (+${failedDocuments.length - 3} more)` : ''}`);
        if (documentStatuses.get('ready') > 0) {
          lines.push('Remediation: re-upload Failed documents as .txt or .md in Speko Knowledge; Ready documents remain searchable.');
        }
      }
      if (documentIssues.length) {
        lines.push(`Knowledge validation: ${documentIssues.length} issue(s)`);
        for (const issue of documentIssues.slice(0, 5)) lines.push(`Knowledge finding: ${issue}`);
        lines.push('Knowledge remediation: use documented .txt/.md files and review processing status in Speko Knowledge; no documents were changed.');
      }
      if (failures.length) {
        lines.push(`Knowledge-base detail issues: ${failures.slice(0, 3).join('; ')}${failures.length > 3 ? `; +${failures.length - 3} more` : ''}`);
      }
    } else if (results[5].status === 'fulfilled') {
      lines.push('Knowledge bases: invalid response');
    }

    const snapshotFingerprint = crypto.createHash('sha256')
      .update(lines.filter((line) => !line.startsWith('Readiness acknowledgement history:')).join('\n'))
      .digest('hex');
    if (results[6].status === 'fulfilled' && Array.isArray(results[6].value)) {
      for (const event of results[6].value) {
        const reviewedVersion = Number(event?.details?.reviewed_version);
        if (event?.details?.snapshot_fingerprint !== snapshotFingerprint) continue;
        if (Number.isSafeInteger(currentLiveVersion) && currentLiveVersion > 0
          && Number.isSafeInteger(reviewedVersion) && reviewedVersion > 0
          && currentLiveVersion !== reviewedVersion) continue;
        for (const key of Array.isArray(event?.details?.finding_keys) ? event.details.finding_keys : []) {
          if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) acknowledgedKeys.add(key);
        }
      }
    }
    const findings = lines
      .filter((line) => /unavailable|stale|failed|invalid|error\(s\)|warning\(s\)|outside the documented|undocumented/i.test(line))
      .map((line) => ({
        line,
        key: crypto.createHash('sha256').update(line).digest('hex'),
        severity: /stale|failed|invalid|error\(s\)/i.test(line) ? 'BLOCKER' : 'REVIEW',
        isAddressed: acknowledgedKeys.has(crypto.createHash('sha256').update(line).digest('hex')),
      }));
    await ctx.reply([
      ...lines,
      '',
      'Readiness source: live Speko/API responses. Operator confirmations below are separate from provider-verified status.',
      findings.length ? `Open findings: ${findings.filter((finding) => !finding.isAddressed).length}; operator-marked addressed: ${findings.filter((finding) => finding.isAddressed).length}.` : 'No local readiness findings were detected.',
    ].join('\n'));
    while (true) {
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        findings.some((finding) => !finding.isAddressed)
          ? 'Choose how to continue. Dashboard handoffs do not change provider state.'
          : 'You can refresh the checks or return to the agent overview.',
        [
          ...(findings.some((finding) => !finding.isAddressed) ? [{ id: 'checklist', label: '🧭 Review remediation checklist' }] : []),
          { id: 'rerun', label: '🔄 Rerun readiness checks' },
          { id: 'back', label: '⬅️ Back' },
        ],
        { prefix: 'agent-flow-readiness-actions', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'rerun') return showReadiness(conversation, ctx, ensureActive, agent, addressed);
      if (action.id === 'checklist' && findings.some((finding) => !finding.isAddressed)) {
        const options = findings.filter((finding) => !finding.isAddressed).slice(0, 8).map((finding, index) => ({
          id: `finding-${index}`,
          label: `${finding.severity} · ${index + 1}. ${finding.line.replace(/^[^:]+:\s*/, '').slice(0, 54)}`,
          finding,
        }));
        const selected = await askOptionWithButtons(
          conversation,
          ctx,
          `Read-only readiness findings for ${escape(agent.label || agentId)}. Follow the matching Speko dashboard guidance; no automatic changes are made.`,
          [...options, { id: 'back', label: '⬅️ Back' }],
          { prefix: 'agent-flow-readiness-finding', columns: 1, ensureActive },
        );
        ensureActive();
        const selectedFinding = options.find((option) => option.id === selected?.id)?.finding;
        if (!selectedFinding) continue;
        const fixed = await confirm(
          conversation,
          ctx,
          `Have you addressed this ${selectedFinding.severity.toLowerCase()} finding in the provider dashboard?\n${selectedFinding.line}\nYour answer is an operator attestation; rerun checks to verify provider state.`,
          ensureActive,
        );
        ensureActive();
        if (fixed) {
          addressed.add(selectedFinding.key);
          try {
            await recordReadinessAcknowledgements(
              agentId,
              [selectedFinding.key],
              snapshotFingerprint,
              Number(profile?.version_number ?? profile?.versionNumber),
              ctx.from?.id,
            );
            selectedFinding.isAddressed = true;
          } catch (error) {
            rethrowIfCancelled(error);
            addressed.delete(selectedFinding.key);
            await ctx.reply(formatApiError(error, 'Could not save the readiness acknowledgement'));
            continue;
          }
        }
        await ctx.reply(fixed
          ? 'Marked addressed by operator for this session. Rerun readiness to check the provider state.'
          : 'Finding remains open. No provider state was changed.');
      }
    }
  }

  async function editDraftSettings(conversation, ctx, ensureActive, agent) {
    const agentId = safeAgentId(agent);
    let summary;
    try {
      summary = await fetchDraftSummary(agentId);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not verify the current agent draft'));
      return;
    }
    if (!summary || typeof summary !== 'object') {
      await ctx.reply('Speko returned an invalid draft summary. No changes were made.');
      return;
    }
    if (summary.stale) {
      await ctx.reply('This draft is stale. Review or refresh it in Speko before editing; no changes were made.');
      return;
    }

    const fieldOptions = [
      { id: 'name', label: 'Agent display name', field: 'name', maxLength: 120 },
      { id: 'systemPrompt', label: 'System prompt', field: 'systemPrompt' },
      { id: 'firstMessage', label: 'Opening message', field: 'firstMessage', maxLength: 2000, allowEmpty: true },
      { id: 'voiceInstructions', label: 'Voice instructions', field: 'voiceInstructions' },
      { id: 'timezone', label: 'Timezone', field: 'timezone' },
      { id: 'intent', label: 'Language and routing intent', field: 'intent', inputType: 'json' },
      { id: 'llmOptions', label: 'Language-model options', field: 'llmOptions', inputType: 'json' },
      { id: 'voice', label: 'Voice', field: 'voice', inputType: 'voice' },
    ];
    const selection = await askOptionWithButtons(
      conversation,
      ctx,
      `Edit a supported Speko draft field for ${escape(agent.label || agentId)}. Each save is draft-only; it does not change the live agent.`,
      [
        ...fieldOptions.map(({ id, label }) => ({ id, label })),
        { id: 'back', label: '⬅️ Back' },
      ],
      { prefix: 'agent-flow-draft-field', columns: 1, ensureActive },
    );
    ensureActive();
    const selectedField = fieldOptions.find((option) => option.id === selection?.id);
    if (!selectedField) return;

    const parseValue = (value) => {
      if (selectedField.id === 'firstMessage' && value.toLowerCase() === 'clear') return '';
      if (selectedField.id === 'name' && !value.trim()) {
        throw new Error('Agent name cannot be empty.');
      }
      if (selectedField.maxLength && value.length > selectedField.maxLength) {
        throw new Error(`${selectedField.label} must be ${selectedField.maxLength} characters or fewer.`);
      }
      if (selectedField.id === 'systemPrompt' && !value.trim()) {
        throw new Error('System prompt cannot be empty.');
      }
      if (selectedField.id === 'timezone') {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
        } catch (_error) {
          throw new Error('Enter a valid IANA timezone, such as America/New_York or UTC.');
        }
      }
      if (selectedField.id === 'intent') {
        return normalizeIntent(parseJsonObject(
          value,
          'routing intent',
          new Set(['language', 'optimizeFor']),
        ));
      }
      if (selectedField.id === 'llmOptions') {
        return normalizeLlmOptions(parseJsonObject(
          value,
          'language-model options',
          new Set(['temperature', 'maxTokens', 'model', 'reasoningEffort']),
        ));
      }
      return value;
    };
    let value;
    if (selectedField.inputType === 'voice') {
      let voiceCatalog;
      try {
        voiceCatalog = await fetchVoiceCatalog();
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not load the Speko voice catalog'));
        return;
      }
      if (!Array.isArray(voiceCatalog?.voices)) {
        await ctx.reply('Speko returned an invalid voice catalog. No draft changes were made.');
        return;
      }
      const voiceIdCounts = new Map();
      for (const voice of voiceCatalog.voices) {
        const id = String(voice?.id || '').trim();
        if (id) voiceIdCounts.set(id, (voiceIdCounts.get(id) || 0) + 1);
      }
      const voiceOptions = voiceCatalog.voices
        .filter((voice) => (
          typeof voice?.id === 'string'
          && voice.id.trim()
          && typeof voice?.vendor === 'string'
          && voice.vendor.trim()
          && typeof voice?.name === 'string'
          && voice.name.trim()
          && voiceIdCounts.get(voice.id) === 1
        ))
        .map((voice) => ({
          id: voice.id,
          vendor: voice.vendor,
          name: voice.name,
          selectionId: `${voice.vendor}:${voice.id}`,
        }));
      if (!voiceOptions.length) {
        await ctx.reply('No unambiguous curated voices are available in the catalog. Choose an account-specific voice in the Speko dashboard instead.');
        return;
      }
      const voiceSelection = await selectItem(conversation, ctx, {
        prompt: 'Choose a supported voice. The selection is saved to a draft and does not change live calls.',
        items: voiceOptions,
        prefix: 'agent-flow-voice',
        ensureActive,
        getItemId: (voice) => voice.selectionId,
        getItemLabel: (voice) => `${voice.name} · ${voice.vendor} (${voice.id})`,
        searchLabel: 'voice name or provider',
      });
      ensureActive();
      if (!voiceSelection?.item) return;
      value = voiceSelection.item.id;
    } else {
      const currentValue = summary.live_configuration?.[selectedField.field];
      const prompt = selectedField.inputType === 'json'
        ? `Send the complete JSON object for ${selectedField.label.toLowerCase()}. This replaces that nested object in the draft. Current live value: ${previewConfigValue(currentValue)}.`
        : `Send the complete replacement ${selectedField.label.toLowerCase()} for ${escape(agent.label || agentId)}. This saves to a draft only.${selectedField.id === 'firstMessage' ? ' Type clear to remove the custom opening message.' : ''}`;
      value = await promptText(
        conversation,
        ctx,
        prompt,
        {
          allowEmpty: selectedField.allowEmpty === true,
          ensureActive,
          parse: parseValue,
        },
      );
    }
    ensureActive();
    if (value == null) return;
    const expectedDraftVersion = getDraftVersion(summary);
    try {
      const latestSummary = await fetchDraftSummary(agentId);
      ensureActive();
      if (!latestSummary || typeof latestSummary !== 'object') {
        await ctx.reply('Speko returned an invalid draft summary. No changes were made.');
        return;
      }
      if (latestSummary?.stale || getDraftVersion(latestSummary) !== expectedDraftVersion) {
        await ctx.reply('The draft changed while you were preparing this edit. No changes were made; refresh the draft and review the latest version.');
        return;
      }
      summary = latestSummary;
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not recheck the draft before saving'));
      return;
    }
    const existingDraftChanges = Array.isArray(summary.changed_fields) ? summary.changed_fields : [];
    const currentLiveValue = summary.live_configuration?.[selectedField.field];
    const proposedValue = typeof value === 'string' ? value : JSON.stringify(value);
    const approved = await confirm(
      conversation,
      ctx,
      `Review ${selectedField.label.toLowerCase()} change for ${escape(agent.label || agentId)}.\nCurrent live value: ${previewConfigValue(currentLiveValue)}\nProposed draft value: ${previewConfigValue(proposedValue)}\nThis is a live-to-proposed preview; existing draft changes are shown separately (${escape(describeChangedFields(existingDraftChanges))}). The live agent remains unchanged until separate deployment. Save this change?`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;

    try {
      const draft = await updateAgentDraft(
        agentId,
        { [selectedField.field]: value },
        'manual_draft_edit',
        expectedDraftVersion,
        ctx.from?.id,
      );
      const changedFields = describeChangedFields(draft?.changed_fields || [selectedField.field]);
      await ctx.reply(`✅ Saved ${selectedField.label.toLowerCase()} to a Speko draft${Number.isInteger(Number(draft?.draft_version_number)) ? ` (draft v${draft.draft_version_number})` : ''}. Draft changes: ${changedFields}. The live agent was not changed.`);
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(isDraftVersionConflict(error)
        ? 'The draft changed before the save reached Speko. No update was applied; refresh the draft, review the latest values, and try again.'
        : formatAgentError(
          error,
          'Could not save the Speko agent draft',
          error?.uncertain === true || error?.response?.data?.uncertain === true,
        ));
    }
  }

  async function previewLinkedScript(conversation, ctx, ensureActive, linkedScripts) {
    const selection = await selectItem(conversation, ctx, {
      prompt: 'Choose a linked call script to preview. This renders the script only and does not run the Speko agent or place a call.',
      items: linkedScripts,
      prefix: 'agent-flow-preview-script',
      ensureActive,
      getItemId: (script) => String(script?.id || ''),
      getItemLabel: (script) => String(script?.name || script?.id || ''),
      searchLabel: 'call-script name',
    });
    ensureActive();
    if (!selection?.item) return;
    const pinnedVersion = Number(selection.item.speko_agent_version);
    await ctx.reply(
      Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0
        ? `Binding: Speko agent ${selection.item.speko_agent_id} pinned to v${pinnedVersion}. The preview below renders the call script only; it does not execute this agent.`
        : `Binding: Speko agent ${selection.item.speko_agent_id} unpinned, so calls resolve the live agent version. The preview below renders the call script only; it does not execute this agent.`,
    );
    await previewCallScript(conversation, ctx, selection.item, ensureActive);
  }

  async function showEvaluationCommands(ctx, agent) {
    const agentId = shellQuote(safeAgentId(agent));
    await ctx.reply([
      'Speko simulated evaluation commands (not phone calls):',
      `speko-cli eval generate --agent ${agentId}`,
      `speko-cli eval list --agent ${agentId}`,
      `speko-cli eval run --agent ${agentId}`,
      `speko-cli eval trends --agent ${agentId}`,
      '',
      'Generation calls a model; it previews by default. Add --persist only when you want to save the generated suite. Run commands yourself; Voicednut does not authenticate or execute the CLI.',
      'Before reporting a result, confirm in Speko that Evaluation is testing the intended Draft or Live version. The report you record here is operator-reported, not verified by Speko.',
      'Speko can generate 4–12 cases from agent instructions, tools, and knowledge titles. Review the preview before persisting; add shared scenarios, caller personas, and targeted checks. Rule checks can block deployment; AI-judged checks are advisory.',
      'Results are Pass, Fail, Inconclusive, or Incomplete. CLI exit 6 indicates a behavior regression; exit 1 indicates an execution problem; a queued run is not a test failure. Do not run phone-call cases in CI or from Voicednut without an explicitly approved destination.',
    ].join('\n'));
  }

  async function recordEvaluationResult(conversation, ctx, ensureActive, agent) {
    let versions;
    try {
      versions = getVersionRecords(await fetchAgentVersions(safeAgentId(agent)));
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load versions for evaluation reporting'));
      return;
    }
    const selectableVersions = versions.filter((record) => ['draft', 'live'].includes(record.status));
    if (!selectableVersions.length) {
      await ctx.reply('Speko did not return a current live or draft version. No evaluation report was recorded.');
      return;
    }
    const versionSelection = await selectItem(conversation, ctx, {
      prompt: 'Select the exact version you tested. Verify Speko’s Evaluation Testing switch before reporting a result.',
      items: selectableVersions,
      prefix: 'agent-flow-eval-version',
      ensureActive,
      getItemId: (record) => `${record.status}-${record.version}`,
      getItemLabel: (record) => `${record.status === 'draft' ? 'Draft' : 'Live'} v${record.version}`,
      searchLabel: 'version',
    });
    ensureActive();
    if (!versionSelection?.item) return;
    const targetRecord = versionSelection.item;
    const outcomeOptions = [
      { id: 'passed', label: '✅ Passed' },
      { id: 'regression', label: '❌ Regression (CLI exit 6)' },
      { id: 'queued', label: '⏳ Queued (not a result)' },
      { id: 'inconclusive', label: '❔ Inconclusive' },
      { id: 'incomplete', label: '⚠️ Incomplete' },
      { id: 'infrastructure_error', label: '🛠 Infrastructure error (CLI exit 1)' },
    ];
    const outcomeSelection = await askOptionWithButtons(
      conversation,
      ctx,
      `Record the result you observed for ${targetRecord.status} v${targetRecord.version}. This is an operator report; Voicednut cannot verify the CLI run.`,
      outcomeOptions,
      { prefix: 'agent-flow-eval-outcome', columns: 1, ensureActive },
    );
    ensureActive();
    if (!outcomeOptions.some((option) => option.id === outcomeSelection?.id)) return;
    const approved = await confirm(
      conversation,
      ctx,
      `Record ${outcomeSelection.id} for Speko ${targetRecord.status} version ${targetRecord.version}? Confirm that this is the version actually evaluated. Non-passing results will not satisfy the deployment gate.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;

    try {
      const report = await recordEvaluationReport(safeAgentId(agent), {
        target: targetRecord.status,
        version_number: targetRecord.version,
        outcome: outcomeSelection.id,
      }, ctx.from?.id);
      if (!report?.report_id) {
        await ctx.reply('Speko evaluation report was submitted but returned no report ID. Refresh report history before recording it again.');
        return;
      }
      await ctx.reply(`✅ Recorded ${report.outcome} for ${report.target} v${report.version_number} (operator-reported, not verified by Speko). Report ID: ${report.report_id}`);
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(`${formatApiError(error, 'Could not record the evaluation result')}\nRefresh evaluation report history before retrying in case the report was saved.`);
    }
  }

  async function showEvaluationReports(ctx, agent) {
    try {
      const reports = await fetchEvaluationReports(safeAgentId(agent));
      if (!Array.isArray(reports)) {
        await ctx.reply('Speko returned an invalid evaluation report list.');
        return;
      }
      if (!reports.length) {
        await ctx.reply('No operator-reported evaluation results are recorded for this agent.');
        return;
      }
      const lines = reports.slice(0, 10).map((report) => (
        `• ${report.target} v${report.version_number}: ${report.outcome} · ${report.report_id}`
      ));
      await ctx.reply(`Recent evaluations (operator-reported; not verified by Speko):\n${lines.join('\n')}`);
    } catch (error) {
      await ctx.reply(formatApiError(error, 'Could not load evaluation reports'));
    }
  }

  async function showEvaluationTrends(ctx, ensureActive, agent) {
    let versions;
    try {
      versions = getVersionRecords(await fetchAgentVersions(safeAgentId(agent))).slice(0, 5);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load versions for evaluation trends'));
      return;
    }
    if (!versions.length) {
      await ctx.reply('Speko has no version history to compare yet.');
      return;
    }
    const reportResults = await Promise.all(versions.map(async (version) => {
      try {
        const reports = await fetchEvaluationReports(safeAgentId(agent), version.version);
        return {
          version,
          report: Array.isArray(reports)
            ? reports
              .filter((report) => Number(report?.version_number) === version.version)
              .sort((left, right) => String(right?.reported_at || '').localeCompare(String(left?.reported_at || '')))[0] || null
            : null,
        };
      } catch (error) {
        return { version, error };
      }
    }));
    ensureActive();

    const outcomeCounts = new Map();
    const lines = reportResults.map(({ version, report, error }) => {
      if (error) return `• v${version.version} · report history unavailable`;
      if (!report) return `• v${version.version} · no operator-reported result`;
      const outcome = String(report.outcome || 'unknown');
      outcomeCounts.set(outcome, (outcomeCounts.get(outcome) || 0) + 1);
      const reportTime = Date.parse(report.reported_at);
      const reportedAt = Number.isFinite(reportTime)
        ? new Date(reportTime).toISOString()
        : '';
      return `• v${version.version} (${version.status || 'status unknown'}) · ${escape(outcome)} · ${reportedAt || 'time unavailable'} · ${escape(String(report.report_id || '').slice(0, 64))}`;
    });
    const ascending = [...reportResults]
      .filter((entry) => entry.report)
      .sort((left, right) => left.version.version - right.version.version);
    const transitions = [];
    for (let index = 1; index < ascending.length; index += 1) {
      const prior = ascending[index - 1];
      const current = ascending[index];
      if (prior.report.outcome === 'passed' && current.report.outcome === 'regression') {
        transitions.push(`⚠️ Reported regression: v${prior.version.version} passed → v${current.version.version} regressed.`);
      } else if (prior.report.outcome === 'regression' && current.report.outcome === 'passed') {
        transitions.push(`✅ Reported recovery: v${prior.version.version} regressed → v${current.version.version} passed.`);
      }
    }
    const counts = [...outcomeCounts.entries()]
      .map(([outcome, count]) => `${outcome}: ${count}`)
      .join(' · ') || 'No evaluation outcomes recorded';
    await ctx.reply([
      `Evaluation outcome trend for ${escape(agent.label || safeAgentId(agent))} (latest ${versions.length} versions):`,
      ...lines,
      ...transitions,
      `Latest-per-version outcomes: ${counts}.`,
      'Reports are operator-reported, not verified by Speko. The stored report contract has no per-check evidence, so this view cannot identify which check regressed.',
    ].join('\n'));
  }

  async function showAgentTemplates(conversation, ctx, ensureActive, agent) {
    const action = await askOptionWithButtons(
      conversation,
      ctx,
      `Portable safe settings for ${escape(agent.label || safeAgentId(agent))}. Templates include only catalog voice, routing intent, and language-model options; prompts, tools, knowledge, phone numbers, and secrets are excluded.`,
      [
        { id: 'export', label: '📤 Export safe template' },
        { id: 'apply', label: '📥 Apply template to this agent draft' },
        { id: 'back', label: '⬅️ Back' },
      ],
      { prefix: 'agent-flow-template', columns: 1, ensureActive },
    );
    ensureActive();
    const agentId = safeAgentId(agent);
    if (!action?.id || action.id === 'back') return;

    if (action.id === 'export') {
      try {
        const profile = await fetchAgentDetails(agentId);
        ensureActive();
        const voiceCatalog = profile?.voice ? await fetchVoiceCatalog() : null;
        ensureActive();
        const { template, warnings } = buildSafeAgentTemplate(profile, voiceCatalog);
        if (!Object.keys(template.settings).length) {
          await ctx.reply('This agent has no supported non-sensitive settings to export. Prompts and operational resources are intentionally excluded.');
          return;
        }
        const serialized = JSON.stringify(template, null, 2);
        if (serialized.length > 3500) {
          await ctx.reply('The safe template is too large to send through Telegram. No prompt or tool data was exported.');
          return;
        }
        await ctx.reply([
          'Copy this portable settings template. Free-text prompts and operational resources are intentionally omitted.',
          ...warnings.map((warning) => `Note: ${warning}`),
          `<pre>${serialized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`,
        ].join('\n'), { parse_mode: 'HTML' });
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not export a safe agent template'));
      }
      return;
    }

    if (action.id !== 'apply') return;
    const template = await promptText(
      conversation,
      ctx,
      'Paste a schemaVersion 1 template JSON object. Only voice, intent, and llmOptions are accepted; type cancel to stop.',
      {
        ensureActive,
        parse: normalizeSafeAgentTemplate,
      },
    );
    ensureActive();
    if (!template) return;

    if (template.settings.voice) {
      try {
        const catalog = await fetchVoiceCatalog();
        ensureActive();
        const matches = Array.isArray(catalog?.voices)
          ? catalog.voices.filter((entry) => (
            entry?.id === template.settings.voice
            && typeof entry.vendor === 'string'
            && entry.vendor.trim()
            && typeof entry.name === 'string'
            && entry.name.trim()
          ))
          : [];
        if (matches.length !== 1) {
          await ctx.reply('The template voice is not uniquely available in the current Speko catalog. No draft changes were made.');
          return;
        }
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not validate the template voice'));
        return;
      }
    }

    if (typeof template.settings.llmOptions?.model === 'string') {
      let models;
      try {
        models = await fetchModelCatalog('llm');
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not validate the template language model'));
        return;
      }
      if (!Array.isArray(models)) {
        await ctx.reply('Speko returned an invalid language-model catalog. No draft changes were made.');
        return;
      }
      const requestedModel = template.settings.llmOptions.model;
      const matchingModels = models.filter((model) => {
        const id = String(model?.id || '').trim();
        const modelName = String(model?.model || '').trim();
        const provider = String(model?.provider || '').trim();
        return id === requestedModel
          || modelName === requestedModel
          || (provider && modelName && `${provider}:${modelName}` === requestedModel);
      });
      if (matchingModels.length !== 1) {
        await ctx.reply(matchingModels.length
          ? 'The template model ID matches multiple current catalog entries. Choose an unambiguous supported model; no draft changes were made.'
          : 'The template model ID is not in the current Speko LLM catalog. No draft changes were made; update the template or select a current model.');
        return;
      }
    }

    let summary;
    let liveProfile;
    try {
      [summary, liveProfile] = await Promise.all([
        fetchDraftSummary(agentId),
        fetchAgentDetails(agentId),
      ]);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not verify the target agent draft'));
      return;
    }
    if (!summary || typeof summary !== 'object' || summary.stale) {
      await ctx.reply('The target draft is unavailable or stale. Refresh it in Speko before applying a template; no changes were made.');
      return;
    }

    const labels = { voice: 'voice', intent: 'routing intent', llmOptions: 'language-model options' };
    const changes = Object.entries(template.settings)
      .filter(([field, value]) => {
        const draftValue = summary.draft
          && Object.hasOwn(summary.draft, field)
          ? summary.draft[field]
          : liveProfile?.[field];
        return JSON.stringify(draftValue) !== JSON.stringify(value);
      })
      .map(([field, value]) => {
        const draftValue = summary.draft
          && Object.hasOwn(summary.draft, field)
          ? summary.draft[field]
          : liveProfile?.[field];
        const source = summary.draft
          && Object.hasOwn(summary.draft, field)
          ? 'current draft'
          : 'current live';
        return `${labels[field]} (${source}): ${previewConfigValue(draftValue)} → ${previewConfigValue(value)}`;
      });
    if (!changes.length) {
      await ctx.reply('The template matches the current draft/live values. No draft update was needed.');
      return;
    }
    const approved = await confirm(
      conversation,
      ctx,
      `Apply safe template settings to ${escape(agent.label || agentId)}'s draft?\n${changes.join('\n')}\nExisting draft changes: ${escape(describeChangedFields(summary.changed_fields))}. Voice IDs and explicit model IDs were checked against current catalogs. No prompt, tool, knowledge, phone-number, or live-agent settings will be copied.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;

    try {
      const draft = await updateAgentDraft(
        agentId,
        template.settings,
        'template_import',
        getDraftVersion(summary),
        ctx.from?.id,
      );
      const draftVersion = Number(draft?.draft_version_number);
      await ctx.reply(`✅ Applied ${Object.keys(template.settings).join(', ')} to the draft${Number.isSafeInteger(draftVersion) && draftVersion > 0 ? ` v${draftVersion}` : ''}. The live agent was not changed.`);
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(isDraftVersionConflict(error)
        ? 'The target draft changed before the template save reached Speko. No update was applied; refresh the draft and preview the template again.'
        : formatAgentError(
          error,
          'Could not apply the agent template',
          error?.uncertain === true || error?.response?.data?.uncertain === true,
        ));
    }
  }

  async function showScriptImpactReview(conversation, ctx, ensureActive, impactRows, agentId) {
    let bindingFilter = 'all';
    let lifecycleFilter = 'all';
    let evaluationFilter = 'all';
    let offset = 0;
    const pageSize = 10;
    const matches = (row) => (
      (bindingFilter === 'all' || row.binding === bindingFilter)
      && (lifecycleFilter === 'all' || row.lifecycle.toLowerCase() === lifecycleFilter)
      && (evaluationFilter === 'all' || row.evaluation.toLowerCase() === evaluationFilter)
    );
    const html = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const csvCell = (value) => `"${String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/"/g, '""').slice(0, 64)}"`;

    while (true) {
      const filteredRows = impactRows.filter(matches);
      offset = Math.min(offset, Math.max(0, Math.ceil(filteredRows.length / pageSize) - 1) * pageSize);
      const page = filteredRows.slice(offset, offset + pageSize);
      const filters = `binding=${bindingFilter} · lifecycle=${lifecycleFilter} · evaluation=${evaluationFilter}`;
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        `Linked script impact · ${filteredRows.length} of ${impactRows.length} scripts\nPage ${filteredRows.length ? Math.floor(offset / pageSize) + 1 : 0} · ${filters}\n${page.length
          ? page.map((row) => `• ${escape(row.name)} · ${row.binding} v${Number.isSafeInteger(row.version) && row.version > 0 ? row.version : 'unknown'} · ${escape(row.lifecycle)} · ${escape(row.versionStatus)} · evaluation ${escape(row.evaluation)}`).join('\n')
          : 'No scripts match the selected filters.'}`,
        [
          ...(offset > 0 ? [{ id: 'previous', label: '⬆️ Previous page' }] : []),
          ...(offset + pageSize < filteredRows.length ? [{ id: 'next', label: '⬇️ Next page' }] : []),
          ...(filteredRows.length ? [{ id: 'browse', label: '🔎 Browse script details' }] : []),
          { id: 'filter', label: '⚙️ Filter impact rows' },
          ...(filteredRows.length ? [{ id: 'export', label: '📤 Export filtered report' }] : []),
          { id: 'back', label: '⬅️ Back' },
        ],
        { prefix: 'agent-flow-impact-page', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'previous') {
        offset = Math.max(0, offset - pageSize);
        continue;
      }
      if (action.id === 'next') {
        offset += pageSize;
        continue;
      }
      if (action.id === 'filter') {
        const field = await askOptionWithButtons(
          conversation,
          ctx,
          'Choose an impact filter. Filters apply to the loaded linked-script list.',
          [
            { id: 'binding', label: 'Binding mode' },
            { id: 'lifecycle', label: 'Script lifecycle' },
            { id: 'evaluation', label: 'Evaluation outcome' },
            { id: 'clear', label: 'Clear filters' },
            { id: 'back', label: '⬅️ Back' },
          ],
          { prefix: 'agent-flow-impact-filter', columns: 1, ensureActive },
        );
        ensureActive();
        if (field?.id === 'clear') {
          bindingFilter = 'all';
          lifecycleFilter = 'all';
          evaluationFilter = 'all';
          offset = 0;
          continue;
        }
        if (!['binding', 'lifecycle', 'evaluation'].includes(field?.id)) continue;
        const values = [...new Set(impactRows.map((row) => row[field.id].toLowerCase()))].sort();
        const selectedValue = await askOptionWithButtons(
          conversation,
          ctx,
          `Filter by ${field.id}.`,
          [{ id: 'all', label: 'All values' }, ...values.map((value, index) => ({ id: `value-${index}`, label: value }))],
          { prefix: 'agent-flow-impact-filter-value', columns: 1, ensureActive },
        );
        ensureActive();
        const selected = values[Number(String(selectedValue?.id || '').replace('value-', ''))];
        const value = selectedValue?.id === 'all' ? 'all' : selected || 'all';
        if (field.id === 'binding') bindingFilter = value;
        else if (field.id === 'lifecycle') lifecycleFilter = value;
        else evaluationFilter = value;
        offset = 0;
        continue;
      }
      if (action.id === 'browse') {
        const selected = await selectItem(conversation, ctx, {
          prompt: 'Search the filtered linked scripts and choose one to inspect.',
          items: filteredRows,
          prefix: 'agent-flow-impact-script',
          ensureActive,
          getItemId: (row) => row.scriptId,
          getItemLabel: (row) => `${row.name} · ${row.binding} · ${row.lifecycle} · eval ${row.evaluation}`,
          searchLabel: 'script name or ID',
        });
        ensureActive();
        const row = selected?.item;
        if (!row) continue;
        const actionDetail = await askOptionWithButtons(
          conversation,
          ctx,
          `Script ${escape(row.name)} (${escape(row.scriptId)})\nBinding: ${row.binding}${Number.isSafeInteger(row.version) && row.version > 0 ? ` v${row.version}` : ''}\nLifecycle: ${escape(row.lifecycle)}\nAgent version status: ${escape(row.versionStatus)}\nLatest evaluation: ${escape(row.evaluation)}\nEvaluation reports are operator-reported unless explicitly marked Speko-verified.`,
          [
            ...(Number.isSafeInteger(row.version) && row.version > 0 ? [{ id: 'evaluations', label: '📚 Evaluation history for this version' }] : []),
            { id: 'back', label: '⬅️ Back' },
          ],
          { prefix: 'agent-flow-impact-script-detail', columns: 1, ensureActive },
        );
        ensureActive();
        if (actionDetail?.id === 'evaluations') {
          let cursor = null;
          const seen = new Set();
          while (true) {
            let reportPage;
            try {
              reportPage = await fetchEvaluationReportPage(agentId, row.version, cursor);
            } catch (error) {
              rethrowIfCancelled(error);
              await ctx.reply(formatApiError(error, 'Could not load evaluation history'));
              break;
            }
            ensureActive();
            if (!reportPage || !Array.isArray(reportPage.reports)
              || (reportPage.nextCursor !== null && typeof reportPage.nextCursor !== 'string')) {
              await ctx.reply('Speko returned an invalid evaluation history page.');
              break;
            }
            const reports = reportPage.reports.filter((report) => Number(report?.version_number) === row.version);
            const lines = reports.map((report) => `• ${escape(String(report.outcome || 'unknown'))} · ${escape(String(report.report_id || '').slice(0, 64))} · ${escape(String(report.reported_at || 'time unavailable'))} · ${report.verified_by_speko === true ? 'Speko-verified' : 'operator-reported'}`);
            const nextCursor = reportPage.nextCursor;
            const pageAction = await askOptionWithButtons(
              conversation,
              ctx,
              `Evaluation history for ${escape(row.name)} · agent v${row.version}\n${lines.length ? lines.join('\n') : 'No reports on this page.'}`,
              [
                ...(nextCursor ? [{ id: 'next', label: '⬇️ Next reports page' }] : []),
                { id: 'back', label: '⬅️ Back' },
              ],
              { prefix: 'agent-flow-impact-evaluation-history', columns: 1, ensureActive },
            );
            ensureActive();
            if (pageAction?.id !== 'next' || !nextCursor || seen.has(nextCursor)) break;
            seen.add(nextCursor);
            cursor = nextCursor;
          }
        }
        continue;
      }
      if (action.id === 'export') {
        const reportRows = filteredRows.slice(0, 100);
        for (let start = 0; start < reportRows.length; start += 8) {
          const csv = [
            'script_id,name,binding,agent_version,agent_version_status,script_lifecycle,evaluation',
            ...reportRows.slice(start, start + 8).map((row) => [row.scriptId, row.name, row.binding, row.version, row.versionStatus, row.lifecycle, row.evaluation].map(csvCell).join(',')),
          ].join('\n');
          await ctx.reply(`Metadata-only impact report · rows ${start + 1}-${Math.min(start + 8, reportRows.length)} of ${reportRows.length}${filteredRows.length > 100 ? ` (first 100 of ${filteredRows.length})` : ''}.\n<pre>${html(csv)}</pre>`, { parse_mode: 'HTML' });
          ensureActive();
        }
      }
    }
  }

  async function showVersionHealth(conversation, ctx, ensureActive, agent, linkedScripts) {
    let records;
    try {
      records = getVersionRecords(await fetchAgentVersions(safeAgentId(agent)));
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load agent versions'));
      return;
    }
    if (!records.length) {
      await ctx.reply('Speko has no version history for this agent yet.');
      return;
    }

    const recentVersions = records.slice(0, 5);
    const settle = (operation) => Promise.resolve()
      .then(operation)
      .then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason }),
      );
    const [liveProfileResult, validationResult, evaluationResults, operationHistoryResult] = await Promise.all([
      settle(() => fetchAgentDetails(safeAgentId(agent))),
      settle(() => fetchCatalogValidation(safeAgentId(agent), false)),
      Promise.all(recentVersions.map((record) => settle(() => fetchEvaluationReports(
        safeAgentId(agent),
        record.version,
      )))),
      settle(() => fetchAgentOperations(safeAgentId(agent), 100, 0)),
    ]);
    ensureActive();

    const liveVersion = liveProfileResult.status === 'fulfilled'
      ? Number(liveProfileResult.value?.version_number ?? liveProfileResult.value?.versionNumber)
      : null;
    const operationHistory = operationHistoryResult.status === 'fulfilled'
      && Array.isArray(operationHistoryResult.value)
      ? operationHistoryResult.value
      : null;
    const reportsByVersion = new Map();
    evaluationResults.forEach((result, index) => {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        reportsByVersion.set(recentVersions[index].version, result.value
          .filter((report) => Number(report?.version_number) === recentVersions[index].version)
          .sort((left, right) => String(right?.reported_at || '').localeCompare(String(left?.reported_at || '')))[0] || null);
      } else {
        reportsByVersion.set(recentVersions[index].version, undefined);
      }
    });

    const recentVersionSet = new Set(recentVersions.map((record) => record.version));
    const olderPinnedVersions = [...new Set(linkedScripts
      .map((script) => Number(script?.speko_agent_version))
      .filter((version) => Number.isSafeInteger(version) && version > 0 && !recentVersionSet.has(version)))];
    const boundedOlderPins = olderPinnedVersions.slice(0, 20);
    const olderEvaluationResults = await Promise.all(boundedOlderPins.map((version) => settle(() => fetchEvaluationReports(
      safeAgentId(agent),
      version,
    ))));
    ensureActive();
    olderEvaluationResults.forEach((result, index) => {
      const version = boundedOlderPins[index];
      if (result.status === 'fulfilled' && Array.isArray(result.value)) {
        reportsByVersion.set(version, result.value
          .filter((report) => Number(report?.version_number) === version)
          .sort((left, right) => String(right?.reported_at || '').localeCompare(String(left?.reported_at || '')))[0] || null);
      } else {
        reportsByVersion.set(version, undefined);
      }
    });

    const pinnedCounts = new Map();
    for (const script of linkedScripts) {
      const pinnedVersion = Number(script?.speko_agent_version);
      if (Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0) {
        pinnedCounts.set(pinnedVersion, (pinnedCounts.get(pinnedVersion) || 0) + 1);
      }
    }
    const lines = recentVersions.map((record) => {
      const report = reportsByVersion.get(record.version);
      const reportLabel = report === undefined
        ? 'evaluation evidence unavailable'
        : report
          ? `${report.outcome}${report.verified_by_speko === true ? ' (Speko-verified)' : ' (operator-reported)'}`
          : 'no recorded evaluation';
      const liveLabel = record.version === liveVersion || record.status === 'live' ? ' · current live' : '';
      const relatedOperations = operationHistory?.filter((operation) =>
        Number(operation?.provider_version) === record.version) || [];
      const operationLabels = relatedOperations.slice(0, 2).map((operation) => {
        const operationStatus = String(operation?.status || 'unknown').slice(0, 40);
        if (operation?.operation_type === 'rollback') {
          const target = Number(operation?.target_version);
          return `rollback${Number.isSafeInteger(target) ? ` from v${target}` : ''} · ${operationStatus}`;
        }
        if (operation?.operation_type === 'deploy') {
          const release = typeof operation?.release_id === 'string' && operation.release_id
            ? ` · release ${operation.release_id.slice(0, 20)}` : '';
          return `deployment${release} · ${operationStatus}`;
        }
        return `${String(operation?.operation_type || 'operation').slice(0, 24)} · ${operationStatus}`;
      });
      const operationLabel = operationHistory === null
        ? ' · operation history unavailable'
        : operationLabels.length ? ` · ${operationLabels.join(' · ')}` : '';
      return `• v${record.version} · ${escape(record.status || 'status unknown')}${liveLabel}${operationLabel} · ${pinnedCounts.get(record.version) || 0} pinned script(s) · ${escape(reportLabel)}`;
    });
    const ascending = [...recentVersions].sort((left, right) => left.version - right.version);
    const regressionPairs = [];
    for (let index = 1; index < ascending.length; index += 1) {
      const prior = reportsByVersion.get(ascending[index - 1].version);
      const current = reportsByVersion.get(ascending[index].version);
      if (prior?.outcome === 'passed' && current?.outcome === 'regression') {
        regressionPairs.push(`v${ascending[index].version} reported a regression after v${ascending[index - 1].version} passed`);
      }
    }
    const currentValidation = validationResult.status === 'fulfilled'
      ? `Current live compatibility: ${escape(typeof validationResult.value?.status === 'string'
        ? validationResult.value.status.slice(0, 40)
        : 'unknown')}`
      : 'Current live compatibility: unavailable';
    const impactRows = linkedScripts.map((script) => {
      const pinnedVersion = Number(script?.speko_agent_version);
      const version = Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0 ? pinnedVersion : liveVersion;
      const versionRecord = records.find((record) => record.version === version);
      const report = reportsByVersion.get(version);
      return {
        scriptId: String(script?.id || ''),
        name: String(script?.name || script?.id || 'Unnamed script'),
        version,
        binding: Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0 ? 'pinned' : 'follows live',
        lifecycle: String(getCallScriptLifecycleState(script) || 'unknown'),
        versionStatus: versionRecord?.status || 'missing from provider history',
        evaluation: report === undefined
          ? (recentVersions.some((record) => record.version === version) ? 'unavailable' : 'outside latest-five comparison')
          : report?.outcome || 'none recorded',
      };
    });
    await ctx.reply([
      `Version health for ${escape(agent.label || safeAgentId(agent))} (latest ${recentVersions.length} versions):`,
      ...(operationHistoryResult.status === 'fulfilled' && Array.isArray(operationHistoryResult.value)
        && operationHistoryResult.value.length === 100
        ? ['Operation mapping covers the latest 100 recorded deploy/rollback operations.']
        : []),
      ...lines,
      ...(impactRows.length ? [
        'Linked script impact:',
        ...impactRows.slice(0, 20).map((row) => `• ${escape(row.name)} · ${row.binding} v${Number.isSafeInteger(row.version) && row.version > 0 ? row.version : 'unknown'} · ${escape(row.lifecycle)} · agent version ${escape(row.versionStatus)} · evaluation ${escape(row.evaluation)}`),
        ...(impactRows.length > 20 ? [`… ${impactRows.length - 20} more linked scripts in the export`] : []),
        ...(olderPinnedVersions.length > boundedOlderPins.length
          ? [`Evaluation lookup is bounded to 20 older pinned versions; ${olderPinnedVersions.length - boundedOlderPins.length} older pin(s) need a follow-up review.`]
          : []),
      ] : ['Linked script impact: no scripts linked.']),
      ...regressionPairs.map((pair) => `⚠️ ${pair} (operator-reported evidence)`),
      currentValidation,
      'Readiness snapshots and configuration diffs are not available for historical versions; compatibility describes the current live agent only.',
      'Tool configuration is not versioned with the agent and may affect calls pinned to older versions.',
    ].join('\n'));
    if (impactRows.length) {
      await showScriptImpactReview(conversation, ctx, ensureActive, impactRows, safeAgentId(agent));
    }
  }

  async function showReleaseApprovalHistory(conversation, ctx, ensureActive, agentId, releaseId) {
    let offset = 0;
    while (true) {
      let page;
      try {
        page = await fetchReleaseApprovalHistory(agentId, releaseId, 5, offset);
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not load release approval history'));
        return;
      }
      const approvals = Array.isArray(page?.approvals) ? page.approvals : [];
      await ctx.reply([
        `Approval history · ${escape(releaseId)}`,
        ...(approvals.length ? approvals.flatMap((approval) => [
          `${escape(approval.status || 'unknown')} · ${escape(approval.approver_id || 'unattributed')} · ${escape(approval.created_at || 'time unknown')}`,
          `Draft v${escape(approval.draft_version ?? 'unknown')} · ${escape(approval.manifest_digest || 'digest unavailable')}`,
          ...(approval.rejection_reason ? [`Reason: ${escape(approval.rejection_reason)}`] : []),
        ]) : ['No approval decisions have been recorded for this release.']),
        `Showing ${approvals.length ? offset + 1 : 0}-${offset + approvals.length} of ${escape(page?.pagination?.total ?? approvals.length)} decision(s).`,
      ].join('\n'));
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        'Approval history is read-only.',
        [
          ...(page?.pagination?.has_more ? [{ id: 'next', label: '➡️ Older decisions' }] : []),
          { id: 'back', label: '⬅️ Back to release review' },
        ],
        { prefix: 'agent-flow-release-approval-history', columns: 1, ensureActive },
      );
      ensureActive();
      if (action?.id !== 'next' || !page?.pagination?.has_more) return;
      offset += approvals.length;
    }
  }

  async function showReleaseReview(conversation, ctx, ensureActive, agent) {
    const agentId = safeAgentId(agent);
    let releasePreview;
    try {
      releasePreview = await previewAgentRelease(agentId, ctx.from?.id);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load the release preview'));
      return;
    }
    if (!releasePreview?.release_id || !/^sha256:[a-f0-9]{64}$/.test(String(releasePreview.digest || ''))) {
      await ctx.reply('The release preview did not include a valid immutable release identity. No approval action was offered.');
      return;
    }
    const approval = releasePreview.approval || null;
    const approvalAgeMs = Date.now() - Date.parse(approval?.created_at || '');
    const approvalCurrent = approval?.status === 'approved'
      && approval.manifest_digest === releasePreview.digest
      && Number.isFinite(approvalAgeMs) && approvalAgeMs >= 0 && approvalAgeMs <= 24 * 60 * 60 * 1000;
    const draftVersion = Number(releasePreview.manifest?.draft_revision?.version_number);
    const liveVersion = Number(releasePreview.manifest?.draft_revision?.live_version_number);
    const changes = Array.isArray(releasePreview.preview?.changes) ? releasePreview.preview.changes : [];
    const dependencyChanges = Array.isArray(releasePreview.preview?.dependency_changes)
      ? releasePreview.preview.dependency_changes : [];
    const blockingIssues = Array.isArray(releasePreview.preview?.issues)
      ? releasePreview.preview.issues.filter((issue) => issue?.severity === 'blocking') : [];
    const evidence = Array.isArray(releasePreview.manifest?.evaluation_evidence)
      ? releasePreview.manifest.evaluation_evidence : [];
    const verifiedEvaluations = Array.isArray(releasePreview.verified_evaluations)
      ? releasePreview.verified_evaluations : [];
    const unverifiedEvaluations = verifiedEvaluations.filter((item) => item?.verification_status !== 'provider_verified');
    const tokenAvailable = hasNamedReleaseApprovalToken(ctx.from?.id);
    const approvalAllowed = tokenAvailable && !approvalCurrent
      && releasePreview.preview?.risk !== 'blocking' && blockingIssues.length === 0;
    await ctx.reply([
      `Release review · ${escape(agent.label || agentId)}`,
      `Release: ${escape(releasePreview.release_id)}`,
      `Digest: ${escape(releasePreview.digest)}`,
      `Draft v${Number.isSafeInteger(draftVersion) ? draftVersion : 'unknown'} · live v${Number.isSafeInteger(liveVersion) ? liveVersion : 'unknown'}`,
      `Risk: ${escape(releasePreview.preview?.risk || 'unknown')} · ${changes.length} visible change(s)`,
      ...changes.slice(0, 12).map((change) => `• ${escape(change.risk || 'unknown')} ${escape(change.category || 'configuration')}: ${escape(change.path || 'field')}`),
      ...(changes.length > 12 ? [`…and ${changes.length - 12} more configuration change(s).`] : []),
      `Dependency changes: ${dependencyChanges.length}${dependencyChanges.length ? '' : ' · none observed'}`,
      ...dependencyChanges.slice(0, 10).map((change) => `• ${escape(change.kind || 'dependency')} ${escape(change.id || 'unknown')}: ${escape(change.change || 'changed')}`),
      ...(dependencyChanges.length > 10 ? [`…and ${dependencyChanges.length - 10} more dependency change(s).`] : []),
      `Dependencies: ${escape(releasePreview.dependency_versioning || 'unverified')} versioning; current drift is checked again before deployment.`,
      `Evaluation evidence: ${evidence.length} operator-attested item(s); these are not provider-verified.`,
      ...evidence.slice(0, 8).map((item) => `• ${escape(item.outcome || 'unknown')} · v${escape(item.version_number ?? 'unknown')} · ${escape(item.source || item.provenance || 'operator-attested')}${item.run_id ? ` · run ${escape(item.run_id)}` : ''}`),
      ...(verifiedEvaluations.length ? [`Provider-verified evaluation records: ${verifiedEvaluations.length}.`] : []),
      ...(unverifiedEvaluations.length ? [`Imported CLI case records: ${unverifiedEvaluations.length} · unverified and not release-gate eligible.`] : []),
      ...(blockingIssues.length
        ? [`Blocking requirements (${blockingIssues.length}):`, ...blockingIssues.slice(0, 8).map((issue) => `• ${escape(issue.code || 'release_blocked')}${issue.path ? ` · ${escape(issue.path)}` : ''}`)]
        : ['Blocking requirements: none reported by the preview.']),
      `Approval: ${escape(approval?.status || 'not approved')}${approval?.approver_id ? ` by ${escape(approval.approver_id)}` : ''}${approvalCurrent ? ' · current' : ''}`,
      ...(!tokenAvailable ? ['This Telegram account has no mapped named-admin token; approval must be recorded by an authorized named administrator.'] : []),
    ].join('\n'));

    const action = await askOptionWithButtons(
      conversation,
      ctx,
      'Review the exact release identity above. Approval and deployment are separate actions; approving here never deploys.',
      [
        { id: 'refresh', label: '🔄 Refresh release review' },
        { id: 'history', label: '🕘 Approval history' },
        ...(approvalAllowed
          ? [{ id: 'approve', label: '✅ Approve this exact release' }]
          : []),
        ...(tokenAvailable && approval?.status !== 'rejected'
          ? [{ id: 'reject', label: '🛑 Reject this exact release' }]
          : []),
        { id: 'back', label: '⬅️ Back' },
      ],
      { prefix: 'agent-flow-release-review', columns: 1, ensureActive },
    );
    ensureActive();
    if (!action?.id || action.id === 'back') return;
    if (action.id === 'refresh') return showReleaseReview(conversation, ctx, ensureActive, agent);
    if (action.id === 'history') {
      await showReleaseApprovalHistory(conversation, ctx, ensureActive, agentId, releasePreview.release_id);
      return;
    }
    if (action.id !== 'approve' && action.id !== 'reject') return;
    if (!tokenAvailable || typeof ctx.from?.id !== 'number' || !Number.isSafeInteger(ctx.from.id)) {
      await ctx.reply('A verified Telegram user ID and mapped named-admin token are required. No approval was recorded.');
      return;
    }
    let rejectionReason;
    if (action.id === 'reject') {
      rejectionReason = await promptText(conversation, ctx, 'Enter a brief reason for rejecting this release (up to 500 characters).', {
        ensureActive,
        parse: (value) => {
          const reason = String(value || '').trim();
          if (!reason || reason.length > 500) throw new Error('Enter a rejection reason from 1 to 500 characters.');
          return reason;
        },
      });
      ensureActive();
      if (!rejectionReason) return;
    }
    const decision = action.id === 'approve' ? 'approved' : 'rejected';
    let approvalRequestId = null;
    const confirmation = await askOptionWithButtons(
      conversation,
      ctx,
      `${decision === 'approved' ? 'Approve' : 'Reject'} release ${releasePreview.release_id} with digest ${releasePreview.digest}? This records an approval decision only and does not deploy.`,
      [
        { id: 'yes', label: '✅ Yes' },
        { id: 'no', label: '❌ No' },
      ],
      {
        prefix: 'agent-flow-release-approval-confirm',
        columns: 2,
        ensureActive,
        onSelectionContext: (selectionCtx) => {
          const callbackId = String(selectionCtx?.callbackQuery?.id || '');
          approvalRequestId = callbackId
            ? crypto.createHash('sha256').update(callbackId).digest('hex')
            : '';
        },
      },
    );
    ensureActive();
    if (confirmation?.id !== 'yes') return;
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(approvalRequestId)) {
      await ctx.reply('The approval confirmation could not be safely identified. No decision was recorded; reopen the release review and try again.');
      return;
    }
    try {
      const approvalTask = () => recordReleaseApproval(agentId, releasePreview.release_id, {
        decision,
        manifest_digest: releasePreview.digest,
        ...(rejectionReason ? { rejection_reason: rejectionReason } : {}),
      }, String(ctx.from.id), approvalRequestId);
      const result = await (typeof conversation.external === 'function'
        ? conversation.external(approvalTask)
        : approvalTask());
      ensureActive();
      const approver = result?.approval?.approver_id;
      if (result?.replayed === true) {
        await ctx.reply(`This confirmation was already processed for ${escape(releasePreview.release_id)}; no duplicate decision was recorded. Refresh the release review before taking another action.`);
        return;
      }
      await ctx.reply(`${decision === 'approved' ? '✅ Approval recorded' : '🛑 Release rejection recorded'}${approver ? ` by ${escape(approver)}` : ''} for ${escape(releasePreview.release_id)}. No deployment was started; reopen Deploy only after a separate review.`);
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, `Could not ${decision === 'approved' ? 'approve' : 'reject'} the release`));
    }
  }

  async function showAgentSessions(conversation, ctx, ensureActive, agent) {
    let cursor = null;
    let nextCursor = null;
    let since = null;
    let shouldFetch = true;
    const filters = { status: null, kind: null, language: null };
    const visitedCursors = new Set();
    const loadedCalls = [];
    const loadedCallIds = new Set();
    const maxLoadedPages = 10;
    let loadedPages = 0;
    const maxLoadedCalls = 100;
    const visibleCallLimit = 10;
    let matchingOffset = 0;
    const agentId = safeAgentId(agent);
    while (true) {
      if (shouldFetch) {
        let page;
        try {
          page = await fetchAgentCalls(agentId, cursor, since);
          ensureActive();
        } catch (error) {
          rethrowIfCancelled(error);
          await ctx.reply(formatApiError(error, 'Could not load agent sessions'));
          return;
        }
        if (
          !page
          || !Array.isArray(page.calls)
          || page.calls.length > 10
          || (page.nextCursor !== null
            && (typeof page.nextCursor !== 'string' || page.nextCursor.length > 256))
        ) {
          await ctx.reply('Speko returned an invalid session page.');
          return;
        }
        for (const call of page.calls) {
          const callId = String(call?.id || '');
          if (callId && !loadedCallIds.has(callId) && loadedCalls.length < maxLoadedCalls) {
            loadedCallIds.add(callId);
            loadedCalls.push(call);
          }
        }
        loadedPages += 1;
        nextCursor = page.nextCursor;
        shouldFetch = false;
        if (!page.calls.length && loadedCalls.length === 0) {
          if (since) {
            const emptyAction = await askOptionWithButtons(
              conversation,
              ctx,
              `No sessions were returned for ${escape(agent.label || agentId)} since ${since}.`,
              [
                { id: 'clear-since', label: '🧹 Clear date filter' },
                { id: 'back', label: '⬅️ Back' },
              ],
              { prefix: 'agent-flow-sessions-empty', columns: 1, ensureActive },
            );
            ensureActive();
            if (emptyAction?.id === 'clear-since') {
              since = null;
              cursor = null;
              nextCursor = null;
              shouldFetch = true;
              visitedCursors.clear();
              continue;
            }
            return;
          }
          await ctx.reply(cursor
            ? 'No older sessions were returned.'
            : 'No sessions are recorded for this agent yet.');
          return;
        }
      }

      const clean = (value, maxLength = 48) => String(value || '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLength);
      const matchesFilters = (call) => Object.entries(filters).every(([field, value]) => (
        !value || String(call?.[field] || '').toLowerCase() === value.toLowerCase()
      ));
      const matchingCalls = loadedCalls.filter(matchesFilters);
      const visibleCalls = matchingCalls.slice(matchingOffset, matchingOffset + visibleCallLimit);
      const lines = visibleCalls.map((call) => {
        const createdAt = Date.parse(call?.created_at);
        const timestamp = Number.isFinite(createdAt)
          ? new Date(createdAt).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')
          : 'time unavailable';
        const duration = Number.isFinite(call?.duration_seconds) && call.duration_seconds >= 0
          ? `${Math.floor(call.duration_seconds)}s`
          : 'duration unavailable';
        return [
          `• ${escape(clean(call?.status, 24))} · ${escape(clean(call?.kind, 24))} · ${escape(clean(call?.language, 24))} · ${timestamp}`,
          `  ID: ${escape(clean(call?.id, 96))} · ${duration} · recording ${escape(clean(call?.recording_status || 'unknown', 24))}`,
        ].join('\n');
      });
      const durationValues = matchingCalls
        .map((call) => call?.duration_seconds)
        .filter((duration) => Number.isFinite(duration) && duration >= 0);
      const averageDuration = durationValues.length
        ? `${Math.round(durationValues.reduce((total, duration) => total + duration, 0) / durationValues.length)}s`
        : 'unavailable';
      const loadedDates = loadedCalls
        .map((call) => Date.parse(call?.created_at))
        .filter(Number.isFinite);
      const loadedDateRange = loadedDates.length
        ? `${new Date(Math.min(...loadedDates)).toISOString().slice(0, 10)} to ${new Date(Math.max(...loadedDates)).toISOString().slice(0, 10)}`
        : 'date range unavailable';
      const visibleStart = matchingCalls.length ? matchingOffset + 1 : 0;
      const visibleEnd = Math.min(matchingOffset + visibleCallLimit, matchingCalls.length);
      const activeFilters = Object.entries(filters)
        .filter(([, value]) => value)
        .map(([field, value]) => `${field}=${escape(clean(value, 32))}`);
      const summary = `Loaded-range summary: ${matchingCalls.length}/${loadedCalls.length} match${activeFilters.length ? ` · ${activeFilters.join(', ')}` : ''} · average duration ${averageDuration}${since ? ` · since ${since}` : ''}`;

      const actions = [
        ...(matchingOffset > 0 ? [{ id: 'previous-matches', label: '⬆️ Newer matches' }] : []),
        ...(matchingOffset + visibleCallLimit < matchingCalls.length
          ? [{ id: 'more-matches', label: '⬇️ More matching sessions' }]
          : []),
        ...(nextCursor && loadedPages < maxLoadedPages && loadedCalls.length < maxLoadedCalls
          ? [{ id: 'more', label: `⬅️ Load next page (up to 10; ${loadedCalls.length} loaded)` }]
          : []),
        { id: 'filter', label: '🔎 Filter loaded sessions' },
        { id: 'since', label: '📅 Filter since date' },
        ...(activeFilters.length || since ? [{ id: 'clear-filters', label: '🧹 Clear filters' }] : []),
        { id: 'refresh', label: '🔄 Refresh' },
        { id: 'back', label: '⬅️ Back' },
      ];
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        `Recent sessions for ${escape(agent.label || agentId)}\nMetadata only: transcripts, recordings, and caller numbers are not sent to Telegram.\nShowing ${visibleStart}-${visibleEnd} of ${matchingCalls.length} matches across ${loadedPages} loaded page(s) · ${loadedDateRange}.\nStatus/type/language filters and summaries cover only this loaded range (maximum ${maxLoadedPages} pages/${maxLoadedCalls} sessions); Speko supports server-side date filtering only. Load older pages to extend the range.\n${summary}\n\n${lines.length ? lines.join('\n') : 'No loaded sessions match the current filters.'}`,
        actions,
        { prefix: 'agent-flow-sessions', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'previous-matches') {
        matchingOffset = Math.max(0, matchingOffset - visibleCallLimit);
        continue;
      }
      if (action.id === 'more-matches') {
        matchingOffset += visibleCallLimit;
        continue;
      }
      if (action.id === 'filter') {
        const category = await askOptionWithButtons(
          conversation,
          ctx,
          'Choose a metadata field. Filters apply across all currently loaded cursor pages; load older pages to extend the searched range. Speko supports server-side date filtering only.',
          [
            { id: 'status', label: 'Status' },
            { id: 'kind', label: 'Call type' },
            { id: 'language', label: 'Language' },
            { id: 'clear-all', label: 'Clear all metadata filters' },
            { id: 'back', label: '⬅️ Back' },
          ],
          { prefix: 'agent-flow-session-filter', columns: 1, ensureActive },
        );
        ensureActive();
        if (!category?.id || category.id === 'back') continue;
        if (category.id === 'clear-all') {
          filters.status = null;
          filters.kind = null;
          filters.language = null;
        } else if (['status', 'kind', 'language'].includes(category.id)) {
          const field = category.id;
          const values = [...new Set(loadedCalls.map((call) => clean(call?.[field], 64)).filter(Boolean))];
          const valueSelection = await askOptionWithButtons(
            conversation,
            ctx,
            `Filter by ${field} value from the currently loaded cursor range.`,
            [
              { id: 'clear', label: 'Show all values' },
              ...values.map((value, index) => ({ id: `value-${index}`, label: escape(value) })),
              { id: 'back', label: '⬅️ Back' },
            ],
            { prefix: 'agent-flow-session-filter-value', columns: 1, ensureActive },
          );
          ensureActive();
          if (valueSelection?.id === 'clear') filters[field] = null;
          else if (valueSelection?.id?.startsWith('value-')) {
            const index = Number(valueSelection.id.slice('value-'.length));
            if (Number.isSafeInteger(index) && values[index]) filters[field] = values[index];
          }
        }
        matchingOffset = 0;
        continue;
      }
      if (action.id === 'since') {
        const sinceInput = await promptText(
          conversation,
          ctx,
          'Enter an ISO-8601 date or timestamp for the provider-side lower bound, or type clear.',
          {
            allowEmpty: true,
            ensureActive,
            parse: (value) => {
              if (value.trim().toLowerCase() === 'clear') return '';
              if (value.length > 64 || !Number.isFinite(Date.parse(value))) {
                throw new Error('Enter a valid ISO-8601 date or timestamp.');
              }
              return new Date(Date.parse(value)).toISOString();
            },
          },
        );
        ensureActive();
        if (sinceInput === null) return;
        since = sinceInput || null;
        cursor = null;
        nextCursor = null;
        shouldFetch = true;
        loadedPages = 0;
        loadedCalls.length = 0;
        loadedCallIds.clear();
        matchingOffset = 0;
        visitedCursors.clear();
        continue;
      }
      if (action.id === 'clear-filters') {
        const hadDateFilter = Boolean(since);
        filters.status = null;
        filters.kind = null;
        filters.language = null;
        since = null;
        matchingOffset = 0;
        if (hadDateFilter) {
          cursor = null;
          nextCursor = null;
          shouldFetch = true;
          loadedPages = 0;
          loadedCalls.length = 0;
          loadedCallIds.clear();
          visitedCursors.clear();
        }
        continue;
      }
      if (action.id === 'refresh') {
        cursor = null;
        nextCursor = null;
        shouldFetch = true;
        loadedPages = 0;
        loadedCalls.length = 0;
        loadedCallIds.clear();
        matchingOffset = 0;
        visitedCursors.clear();
        continue;
      }
      if (action.id === 'more'
        && nextCursor
        && loadedPages < maxLoadedPages
        && loadedCalls.length < maxLoadedCalls) {
        if (nextCursor === cursor || visitedCursors.has(nextCursor)) {
          await ctx.reply('Speko returned a repeated session cursor; pagination stopped.');
          return;
        }
        matchingOffset = Math.floor(matchingCalls.length / visibleCallLimit) * visibleCallLimit;
        visitedCursors.add(nextCursor);
        cursor = nextCursor;
        shouldFetch = true;
      } else {
        return;
      }
    }
  }

  async function showLifecycleHistory(conversation, ctx, ensureActive, agent) {
    const agentId = safeAgentId(agent);
    const filters = {
      status: null,
      operation: null,
      reason_code: null,
      actor_id: null,
      from: null,
      to: null,
    };
    const knownOperations = new Set(['create', 'draft_update', 'deploy', 'rollback', 'readiness_review', 'reconcile']);
    const knownStatuses = new Set(['started', 'succeeded', 'failed', 'uncertain', 'acknowledged', 'reconciled']);
    const formatDate = (value) => {
      if (!value) return null;
      const timestamp = Date.parse(value);
      return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
    };
    const csvCell = (value) => `"${String(value ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/"/g, '""')
      .slice(0, 160)}"`;
    const escapeHtml = (value) => String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    while (true) {
      let events;
      try {
        events = await fetchLifecycleEvents(agentId, filters);
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not load lifecycle history'));
        return;
      }
      if (!Array.isArray(events)) {
        await ctx.reply('The lifecycle history returned an invalid response.');
        return;
      }

      const agentEvents = events.filter((event) => {
        const details = event?.details || {};
        if (details.agent_id !== agentId) return false;
        if (filters.status && event.status !== filters.status) return false;
        if (filters.operation && details.operation !== filters.operation) return false;
        if (filters.reason_code && details.reason_code !== filters.reason_code) return false;
        if (filters.actor_id && details.actor_id !== filters.actor_id) return false;
        const eventTime = Date.parse(event.timestamp);
        if (filters.from && (!Number.isFinite(eventTime) || eventTime < Date.parse(filters.from))) return false;
        if (filters.to && (!Number.isFinite(eventTime) || eventTime > Date.parse(filters.to))) return false;
        return true;
      }).slice(0, 100);
      const completedRequestIds = new Set(agentEvents
        .filter((event) => event?.status !== 'started'
          && event?.details?.operation !== 'reconcile'
          && typeof event?.details?.request_id === 'string')
        .map((event) => event.details.request_id));
      const displayEvents = agentEvents.filter((event) => (
        !(event?.status === 'started'
          && typeof event?.details?.request_id === 'string'
          && completedRequestIds.has(event.details.request_id))
      ));
      const hasReleaseEvidence = agentEvents.some((event) => (
        event?.details?.operation === 'deploy' && Array.isArray(event?.details?.script_bindings)
      ));
      let currentReviewState = null;
      if (hasReleaseEvidence) {
        const stateResults = await Promise.allSettled([
          fetchAgentDetails(agentId),
          fetchDraftSummary(agentId),
          fetchCallScripts(),
        ]);
        ensureActive();
        const stateProfile = stateResults[0].status === 'fulfilled' ? stateResults[0].value : null;
        const stateDraft = stateResults[1].status === 'fulfilled' ? stateResults[1].value : null;
        let bindings = null;
        if (stateResults[2].status === 'fulfilled' && Array.isArray(stateResults[2].value)) {
          try {
            bindings = getBindingSnapshot(stateResults[2].value, agentId)
              .map(({ id, version, lifecycleState }) => ({ script_id: id, version, lifecycle_state: lifecycleState }));
          } catch (_error) {
            bindings = null;
          }
        }
        currentReviewState = {
          liveVersion: Number(stateProfile?.version_number ?? stateProfile?.versionNumber),
          draft: stateDraft,
          bindings,
        };
      }
      const lines = displayEvents.slice(0, 10).map((event) => {
        const operation = knownOperations.has(event?.details?.operation)
          ? event.details.operation
          : 'agent operation';
        const status = knownStatuses.has(event?.status) ? event.status : 'unknown status';
        const timestamp = formatDate(event?.timestamp) || 'time unavailable';
        const details = event?.details || {};
        const version = Number.isSafeInteger(details.resulting_version)
          ? ` · resulting v${details.resulting_version}`
          : Number.isSafeInteger(details.target_version)
            ? ` · target v${details.target_version}`
            : Number.isSafeInteger(details.reviewed_version)
              ? ` · reviewed draft v${details.reviewed_version}`
              : Number.isSafeInteger(details.draft_version)
                ? ` · draft v${details.draft_version}`
                : '';
        const requestId = typeof details.request_id === 'string'
          && /^[A-Za-z0-9._-]{1,128}$/.test(details.request_id)
          ? ` · request ${details.request_id}`
          : '';
        const changes = Array.isArray(details.changed_fields) && details.changed_fields.length
          ? ` · fields: ${describeChangedFields(details.changed_fields)}`
          : '';
        const reason = typeof details.reason_code === 'string'
          && ['manual_draft_edit', 'template_import'].includes(details.reason_code)
          ? ` · reason: ${details.reason_code}`
          : '';
        const release = typeof details.evaluation_report_id === 'string'
          ? ` · evaluation ${details.evaluation_report_id} · ${Array.isArray(details.script_bindings) ? `${details.script_bindings.length} script binding(s) reviewed` : 'script impact unavailable'}${getReleaseEvidenceFreshness(event, currentReviewState)}`
          : '';
        const actor = details.actor_source === 'named_admin_token'
          && typeof details.actor_id === 'string'
          ? ` · by ${escape(details.actor_id.slice(0, 64))}`
          : details.actor_source === 'shared_admin_token'
            ? ' · shared token (unattributed)'
            : '';
        return `• ${timestamp} — ${operation} ${status}${version}${changes}${reason}${release}${actor}${requestId}`;
      });
      const activeFilters = Object.entries(filters)
        .filter(([, value]) => value)
        .map(([field, value]) => `${field}=${escape(value)}`);
      const actions = [
        { id: 'filter', label: '🔎 Filter audit events' },
        ...(getPendingUncertainEvents(agentEvents, agentId).length
          ? [{ id: 'reconcile', label: '🧭 Reconcile uncertain operation (read-only)' }]
          : []),
        ...(agentEvents.length ? [{ id: 'export', label: '📤 Export redacted metadata' }] : []),
        ...(activeFilters.length ? [{ id: 'clear', label: '🧹 Clear filters' }] : []),
        { id: 'back', label: '⬅️ Back' },
      ];
      const uncertain = getPendingUncertainEvents(agentEvents, agentId).length > 0;
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        [
          `Recent lifecycle operations for ${escape(agent.label || agentId)} (${displayEvents.length} grouped event(s), maximum 100 audit rows). Started and completed entries with the same request ID are shown once.`,
          ...(activeFilters.length ? [`Filters: ${activeFilters.join(', ')}`] : []),
          ...(lines.length ? lines : ['No audit events match these filters.']),
          ...(uncertain
            ? ['An operation has an uncertain outcome. Check the live Speko version before considering any retry; for draft edits, refresh the draft first.']
            : []),
        ].join('\n'),
        actions,
        { prefix: 'agent-flow-lifecycle-history', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'reconcile') {
        await reconcileUncertainOperations(conversation, ctx, ensureActive, agent, agentEvents);
        continue;
      }
      if (action.id === 'clear') {
        for (const field of Object.keys(filters)) filters[field] = null;
        continue;
      }
      if (action.id === 'export') {
        const exportRows = displayEvents.slice(0, 12).map((event) => {
          const details = event?.details || {};
          const version = details.draft_version
            ?? details.resulting_version
            ?? details.target_version
            ?? details.reviewed_version
            ?? '';
          return [
            formatDate(event?.timestamp) || '',
            knownOperations.has(details.operation) ? details.operation : 'unknown',
            knownStatuses.has(event?.status) ? event.status : 'unknown',
            ['named_admin_token', 'shared_admin_token'].includes(details.actor_source)
              ? details.actor_source
              : 'unknown',
            ['manual_draft_edit', 'template_import'].includes(details.reason_code)
              ? details.reason_code
              : '',
            Array.isArray(details.changed_fields) ? details.changed_fields.join('|') : '',
            version,
            typeof details.evaluation_report_id === 'string' ? details.evaluation_report_id : '',
            Array.isArray(details.script_bindings) ? details.script_bindings.length : '',
            typeof details.request_id === 'string'
              && /^[A-Za-z0-9._-]{1,128}$/.test(details.request_id)
              ? details.request_id
              : '',
          ].map(csvCell).join(',');
        });
        const csv = [
          'timestamp,operation,status,actor_source,reason_code,changed_fields,version,evaluation_report_id,reviewed_script_count,request_id',
          ...exportRows,
        ].join('\n');
        await ctx.reply(
          `Metadata-only export · ${exportRows.length} of ${agentEvents.length} matching events. Actor IDs, prompts, configuration values, credentials, phone numbers, transcripts, and recordings are excluded.\n<pre>${escapeHtml(csv)}</pre>`,
          { parse_mode: 'HTML' },
        );
        continue;
      }
      if (action.id === 'filter') {
        const category = await askOptionWithButtons(
          conversation,
          ctx,
          'Choose an audit filter. Results are filtered in the API before the 100-event response bound.',
          [
            { id: 'operation', label: 'Operation' },
            { id: 'status', label: 'Outcome' },
            { id: 'reason_code', label: 'Draft reason' },
            { id: 'actor_id', label: 'Named actor ID' },
            { id: 'from', label: 'From date/time' },
            { id: 'to', label: 'To date/time' },
            { id: 'clear', label: 'Clear all filters' },
            { id: 'back', label: '⬅️ Back' },
          ],
          { prefix: 'agent-flow-lifecycle-filter', columns: 1, ensureActive },
        );
        ensureActive();
        if (!category?.id || category.id === 'back') continue;
        if (category.id === 'clear') {
          for (const field of Object.keys(filters)) filters[field] = null;
          continue;
        }
        if (['operation', 'status', 'reason_code'].includes(category.id)) {
          const values = category.id === 'operation'
            ? [...knownOperations]
            : category.id === 'status'
              ? [...knownStatuses]
              : ['manual_draft_edit', 'template_import'];
          const selection = await askOptionWithButtons(
            conversation,
            ctx,
            `Filter audit events by ${category.id.replace('_', ' ')}.`,
            [
              { id: 'clear', label: 'Show all' },
              ...values.map((value, index) => ({ id: `value-${index}`, label: value })),
              { id: 'back', label: '⬅️ Back' },
            ],
            { prefix: 'agent-flow-lifecycle-filter-value', columns: 1, ensureActive },
          );
          ensureActive();
          if (selection?.id === 'clear') filters[category.id] = null;
          else if (selection?.id?.startsWith('value-')) {
            const index = Number(selection.id.slice('value-'.length));
            if (Number.isSafeInteger(index) && values[index]) filters[category.id] = values[index];
          }
          continue;
        }
        if (['actor_id', 'from', 'to'].includes(category.id)) {
          const field = category.id;
          const label = field === 'actor_id' ? 'named admin actor ID' : `ISO-8601 ${field} date/time`;
          const value = await promptText(
            conversation,
            ctx,
            `Enter ${label}, or type clear to remove this filter.`,
            {
              allowEmpty: true,
              ensureActive,
              parse: (input) => {
                if (input.trim().toLowerCase() === 'clear') return '';
                if (field === 'actor_id') {
                  if (input.length > 128 || /[\u0000-\u001f\u007f]/.test(input)) {
                    throw new Error('Actor ID must be 128 characters or fewer.');
                  }
                  return input.trim();
                }
                const timestamp = Date.parse(input);
                if (input.length > 64 || !Number.isFinite(timestamp)) {
                  throw new Error('Enter a valid ISO-8601 date or timestamp.');
                }
                return new Date(timestamp).toISOString();
              },
            },
          );
          ensureActive();
          if (value !== null) filters[field] = value || null;
        }
      }
    }
  }

  async function showEvaluationMenu(conversation, ctx, ensureActive, agent) {
    while (true) {
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        `🧪 Evaluations for ${escape(agent.label || safeAgentId(agent))}\nRuns are simulated, not phone calls. Voicednut displays CLI commands but does not execute them.`,
        [
          { id: 'commands', label: '📋 Show CLI commands' },
          { id: 'record', label: '📝 Record observed result' },
          { id: 'history', label: '🕘 Recent reported results' },
          { id: 'trends', label: '📈 Version outcome trends' },
          { id: 'back', label: '⬅️ Back' },
        ],
        { prefix: 'agent-flow-evaluations', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'commands') await showEvaluationCommands(ctx, agent);
      else if (action.id === 'record') await recordEvaluationResult(conversation, ctx, ensureActive, agent);
      else if (action.id === 'history') await showEvaluationReports(ctx, agent);
      else if (action.id === 'trends') await showEvaluationTrends(ctx, ensureActive, agent);
    }
  }

  async function showWorkflowAuthoringGuide(ctx, ensureActive, agent) {
    let workflow;
    try {
      workflow = await fetchAgentWorkflowGraph(safeAgentId(agent));
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply([
        `Could not inspect the live Speko workflow: ${formatApiError(error, 'Workflow read failed')}`,
        'Open the agent in the Speko dashboard to review or edit the workflow as a draft.',
      ].join('\n'));
      return;
    }

    const inspection = inspectWorkflowGraph(workflow);
    const graph = workflow?.graph;
    const lines = [
      `Live workflow for ${agent.label || safeAgentId(agent)} · v${workflow?.version ?? 'unknown'} · revision ${workflow?.revision ?? 'unknown'}`,
      `Read-only inspection: ${graph?.nodes?.length ?? 0} steps, ${graph?.edges?.length ?? 0} branches · ${inspection.valid ? 'structure valid' : 'structure needs attention'}`,
      ...inspection.errors.slice(0, 8).map((error) => `Error: ${error}`),
      ...inspection.warnings.slice(0, 8).map((warning) => `Review: ${warning}`),
      'Workflow changes: use the Speko dashboard and save them as a draft, then test the draft before deployment.',
      'Voicednut does not write the graph: the documented graph PUT publishes a new live agent version rather than saving a draft.',
      'Review step IDs and destinations, one unconditional fallback per step, global intent exceptions, tool success/failure branches, and mustBeHeard fallback targets.',
      'Official guide: https://docs.speko.ai/concepts/workflows',
    ];
    await ctx.reply(lines.join('\n'));
  }

  async function showMonitoringGuide(ctx, agent) {
    await ctx.reply([
      `Monitoring for ${agent.label || safeAgentId(agent)}: https://platform.speko.ai`,
      'In the agent’s Monitoring page, choose 24h, 7d, or 30d to compare health against the preceding period. Review success rate, real-call count, median/p95 response time, agent mistakes, system errors, and handled-correctly calls.',
      'Monitoring counts real calls only; evaluations and dashboard test calls belong under Evaluation.',
      'For regression triage: Monitoring → Issues → open the issue → Make test case → Evaluation; select Testing: Draft, run the simulated case, then record its observed result in Agent Flows.',
      'Alert guidance: success rate below 60% over 20 judged real calls (minimum 10); any system error; a new issue; or p95 response time above 3 seconds. Speko rate-limits each alert to once per 10 minutes. Configure recipients and enable alerts in Speko.',
      'Speko docs list read endpoints for summaries and issues, and write endpoints for criteria and monitors. Voicednut keeps them in the dashboard until response schemas are available in the installed SDK or OpenAPI contract; no unverified payloads are sent.',
      'Official guide: https://docs.speko.ai/agents/monitoring',
    ].join('\n'));
  }

  async function showLiveOutcomeTracker(conversation, ctx, ensureActive, {
    agentId,
    operation,
    requestedVersion,
    requestId,
    operationId,
    releaseId,
    returnedVersion,
  }) {
    let profile = null;
    let releaseOperation = null;
    let readError = null;
    const refresh = async () => {
      try {
        profile = await fetchAgentDetails(agentId);
        ensureActive();
        if (releaseId && operationId) {
          const operations = await fetchReleaseOperations(agentId, releaseId);
          ensureActive();
          releaseOperation = Array.isArray(operations)
            ? operations.find((entry) => entry?.id === operationId) || null : null;
        }
        readError = null;
      } catch (error) {
        rethrowIfCancelled(error);
        profile = null;
        readError = error;
      }
    };
    await refresh();
    while (true) {
      const observedVersion = Number(profile?.version_number ?? profile?.versionNumber);
      const confirmed = Number.isSafeInteger(returnedVersion) && observedVersion === returnedVersion;
      const state = readError
        ? `Live version check unavailable: ${formatApiError(readError, 'Refresh failed')}`
        : Number.isSafeInteger(observedVersion)
          ? `Observed live version: v${observedVersion}${confirmed ? ' · confirmed' : ' · outcome needs review'}`
          : 'Live profile did not include a version number · outcome needs review';
      const context = [
        `${operation} outcome for agent ${escape(agentId)}:`,
        `Requested version: ${Number.isSafeInteger(requestedVersion) ? `v${requestedVersion}` : 'not reported'}`,
        `Speko response version: ${Number.isSafeInteger(returnedVersion) ? `v${returnedVersion}` : 'not reported'}`,
        state,
        requestId ? `Request ID: ${escape(requestId)}` : 'Request ID: unavailable',
        operationId ? `Operation ID: ${escape(operationId)}` : null,
        releaseOperation ? `Recorded operation status: ${escape(releaseOperation.status)}` : null,
        'This screen only refreshes provider state. It never repeats the live operation.',
      ].join('\n');
      if (confirmed && !readError) {
        await ctx.reply(`✅ ${context}`);
        return;
      }
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        context,
        [
          { id: 'refresh', label: '🔄 Refresh live version' },
          ...(releaseId && operationId && releaseOperation?.status !== 'succeeded'
            ? [{ id: 'reconcile', label: '🧭 Reconcile recorded operation' }] : []),
          { id: 'back', label: '⬅️ Back' },
        ],
        { prefix: `agent-flow-${operation}-outcome`, columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id || action.id === 'back') return;
      if (action.id === 'refresh') await refresh();
      if (action.id === 'reconcile') {
        try {
          const result = await reconcileReleaseOperation(agentId, releaseId, operationId, ctx.from?.id);
          ensureActive();
          releaseOperation = result?.operation || null;
          await ctx.reply(`Release operation reconciliation: ${escape(releaseOperation?.reconciliation_outcome || releaseOperation?.status || 'unresolved')}.`);
          await refresh();
        } catch (error) {
          rethrowIfCancelled(error);
          await ctx.reply(formatApiError(error, 'Could not reconcile the release operation'));
        }
      }
    }
  }

  function getPendingUncertainEvents(events, agentId) {
    const resolvedRequestIds = new Set(events
      .filter((event) => event?.status === 'reconciled'
        && event?.details?.reconciliation_outcome
        && event.details.reconciliation_outcome !== 'unresolved'
        && typeof event.details.related_request_id === 'string')
      .map((event) => event.details.related_request_id));
    return events.filter((event) => event?.details?.agent_id === agentId
      && event?.status === 'uncertain'
      && !resolvedRequestIds.has(event?.details?.request_id))
      .slice(0, 5);
  }

  async function reconcileUncertainOperations(conversation, ctx, ensureActive, agent, events) {
    const agentId = safeAgentId(agent);
    const uncertainEvents = getPendingUncertainEvents(events, agentId);
    if (!uncertainEvents.length) {
      await ctx.reply('No uncertain lifecycle operations were found in the latest audit page. Refresh history to check again.');
      return;
    }
    const results = await Promise.allSettled([
      fetchAgentDetails(agentId),
      fetchAgentVersions(agentId),
      fetchDraftSummary(agentId),
    ]);
    ensureActive();
    const profile = results[0].status === 'fulfilled' ? results[0].value : null;
    const versions = results[1].status === 'fulfilled' ? getVersionRecords(results[1].value) : [];
    const draft = results[2].status === 'fulfilled' ? results[2].value : null;
    const liveVersion = Number(profile?.version_number ?? profile?.versionNumber);
    const lines = [
      `Read-only reconciliation for ${escape(agent.label || agentId)}. No operation was retried.`,
      Number.isSafeInteger(liveVersion) ? `Observed live version: v${liveVersion}` : 'Observed live version: unavailable',
      versions.length ? `Latest version history: ${versions.slice(0, 5).map((entry) => `v${entry.version} ${entry.status || 'unknown'}`).join(', ')}` : 'Latest version history: unavailable',
      draft && typeof draft === 'object'
        ? `Draft: ${draft.has_draft ? `v${draft.draft_version_number || 'unknown'}${draft.stale ? ' · stale' : ''}` : 'none'}`
        : 'Draft: unavailable',
      ...uncertainEvents.map((event) => {
        const details = event.details || {};
        const requested = details.reviewed_version ?? details.target_version;
        const operation = ['deploy', 'rollback', 'draft_update'].includes(details.operation)
          ? details.operation
          : 'operation';
        const request = typeof details.request_id === 'string' ? ` · request ${escape(details.request_id)}` : '';
        return `Uncertain ${operation}${Number.isSafeInteger(requested) ? ` · requested v${requested}` : ''}${request} · ${event.timestamp || 'time unavailable'}`;
      }),
      'Compare the observed state with the request above. If provider reads are unavailable or do not explain the outcome, contact an administrator and do not retry.',
    ];
    await ctx.reply(lines.join('\n'));
    const selected = await askOptionWithButtons(
      conversation,
      ctx,
      'Select an uncertain operation to record an operator reconciliation outcome. This never retries the operation.',
      [
        ...uncertainEvents.map((event, index) => ({
          id: `uncertain-${index}`,
          label: `${event.details.operation || 'operation'} · ${event.details.request_id || 'request ID missing'} · ${event.timestamp || 'time unavailable'}`,
        })),
        { id: 'back', label: '⬅️ Back' },
      ],
      { prefix: 'agent-flow-reconcile-select', columns: 1, ensureActive },
    );
    ensureActive();
    const selectedIndex = Number(String(selected?.id || '').replace('uncertain-', ''));
    const selectedEvent = String(selected?.id || '').startsWith('uncertain-')
      && Number.isSafeInteger(selectedIndex)
      ? uncertainEvents[selectedIndex]
      : null;
    if (!selectedEvent) return;
    const relatedRequestId = String(selectedEvent?.details?.request_id || '');
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(relatedRequestId)) {
      await ctx.reply('This uncertain event has no valid request ID, so it cannot be reconciled safely. Contact an administrator and do not retry.');
      return;
    }
    const selectedOperation = selectedEvent?.details?.operation;
    const outcomeOptions = [
      { id: 'confirmed_succeeded', label: '✅ Confirmed operation succeeded' },
      ...(selectedOperation === 'rollback' ? [] : [
        { id: 'confirmed_not_applied', label: '🛑 Confirmed no provider change' },
      ]),
      { id: 'unresolved', label: '❔ Still unresolved' },
      { id: 'back', label: '⬅️ Back' },
    ];
    const outcome = await askOptionWithButtons(
      conversation,
      ctx,
      `Choose the reconciliation result for request ${escape(relatedRequestId)} based on the refreshed provider state above. Your selection is an operator attestation.`,
      outcomeOptions,
      { prefix: 'agent-flow-reconcile-outcome', columns: 1, ensureActive },
    );
    ensureActive();
    if (!['confirmed_succeeded', 'confirmed_not_applied', 'unresolved'].includes(outcome?.id)) return;
    const approved = await confirm(
      conversation,
      ctx,
      `Record ${outcome.id} for request ${relatedRequestId}? This adds an operator audit record only; it does not retry or change the provider.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;
    try {
      await recordLifecycleReconciliation(agentId, {
        related_request_id: relatedRequestId,
        outcome: outcome.id,
        ...(Number.isSafeInteger(liveVersion) && liveVersion > 0 ? { observed_live_version: liveVersion } : {}),
        ...(draft?.has_draft === true && Number.isSafeInteger(Number(draft.draft_version_number))
          ? { observed_draft_version: Number(draft.draft_version_number) }
          : {}),
      }, ctx.from?.id);
      ensureActive();
      await ctx.reply(outcome.id === 'unresolved'
        ? 'Reconciliation outcome saved as unresolved. Do not retry the provider operation.'
        : 'Reconciliation outcome saved. This records the operator conclusion and does not run a provider operation.');
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not save the reconciliation outcome'));
    }
  }

  function getReleaseEvidenceFreshness(event, currentState) {
    const details = event?.details || {};
    if (!currentState) return ' · evidence freshness unavailable';
    const savedBindings = Array.isArray(details.script_bindings) ? details.script_bindings : null;
    if (!savedBindings || !Array.isArray(currentState.bindings)) return ' · script impact freshness unavailable';
    if (details.script_bindings_truncated === true
      || (Number.isSafeInteger(details.script_bindings_total) && details.script_bindings_total > savedBindings.length)) {
      return ` · freshness incomplete (${savedBindings.length} of ${details.script_bindings_total || 'unknown'} bindings stored)`;
    }
    const normalize = (bindings) => bindings
      .map((binding) => ({
        script_id: String(binding?.script_id || ''),
        version: binding?.version ?? null,
        lifecycle_state: String(binding?.lifecycle_state || '').toLowerCase(),
      }))
      .sort((left, right) => left.script_id.localeCompare(right.script_id));
    const sameBindings = JSON.stringify(normalize(savedBindings)) === JSON.stringify(normalize(currentState.bindings));
    if (!sameBindings) return ' · STALE: linked scripts or their bindings changed since review';
    if (event?.status === 'uncertain') return ' · uncertain; reconcile before any retry';
    if (event?.status === 'started') return ' · operation outcome is pending in lifecycle history';

    const resultingVersion = Number(details.resulting_version);
    const reviewedVersion = Number(details.reviewed_version);
    if (Number.isSafeInteger(resultingVersion) && resultingVersion > 0) {
      if (currentState.liveVersion === resultingVersion) return ' · review evidence matches current live version';
      if (Number.isSafeInteger(currentState.liveVersion) && currentState.liveVersion > resultingVersion) {
        return ` · STALE for current live v${currentState.liveVersion}`;
      }
      return ' · current live version could not be confirmed';
    }
    if (Number.isSafeInteger(reviewedVersion) && reviewedVersion > 0
      && currentState.draft?.has_draft === true
      && Number(currentState.draft.draft_version_number) === reviewedVersion
      && currentState.draft.stale !== true) {
      return ' · review evidence matches current draft';
    }
    return ' · STALE: draft or agent version changed since review';
  }

  async function deployDraft(conversation, ctx, ensureActive, agent, versionRecords = []) {
    const agentId = safeAgentId(agent);
    let summary;
    try {
      summary = await fetchDraftSummary(agentId);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load the Speko draft'));
      return;
    }
    const version = Number(summary?.draft_version_number);
    if (!summary?.has_draft || !Number.isSafeInteger(version) || version < 1) {
      await ctx.reply('There is no deployable Speko draft. No live change was made.');
      return;
    }
    if (summary.stale) {
      await ctx.reply('This Speko draft is stale. Review it in Speko and reload the draft before deployment.');
      return;
    }
    let evaluationReport;
    try {
      const reports = await fetchEvaluationReports(agentId, version);
      ensureActive();
      evaluationReport = Array.isArray(reports)
        ? reports.find((report) => report?.target === 'draft'
          && Number(report.version_number) === version
          && report.outcome === 'passed')
        : null;
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not verify an evaluation report'));
      return;
    }
    if (!evaluationReport?.report_id) {
      await ctx.reply(`Deployment blocked: no passing operator-reported evaluation is recorded for draft v${version}. Run simulated evaluations, verify the tested target, then record the observed result. Queued, inconclusive, incomplete, regression, and infrastructure outcomes do not pass.`);
      return;
    }

    let releasePreview;
    try {
      releasePreview = await previewAgentRelease(agentId, ctx.from?.id);
      ensureActive();
      if (!releasePreview?.release_id || releasePreview.preview?.risk === 'blocking') {
        await ctx.reply(`Deployment blocked by release preview: ${escape(releasePreview?.preview?.issues?.map((issue) => issue.code).join(', ') || 'release is not ready')}.`);
        return;
      }
      const notableChanges = Array.isArray(releasePreview.preview?.changes)
        ? releasePreview.preview.changes.filter((change) => change.risk !== 'low') : [];
      await ctx.reply([
        `Release preview · ${escape(releasePreview.release_id)} · risk ${escape(releasePreview.preview?.risk || 'unknown')}`,
        ...notableChanges.slice(0, 12).map((change) => `• ${escape(change.risk)} ${escape(change.category)}: ${escape(change.path)}`),
        `Dependencies: ${escape(releasePreview.dependency_versioning || 'unverified')} versioning; drift will be rechecked before deployment.`,
        `Evaluation evidence: ${Array.isArray(releasePreview.verified_evaluations) ? releasePreview.verified_evaluations.filter((item) => item.verification_status === 'provider_verified').length : 0} provider-verified case run(s); operator reports remain separate.`,
        `Approval: ${escape(releasePreview.approval?.status || 'not approved')}${releasePreview.approval?.approver_id ? ` by ${escape(releasePreview.approval.approver_id)}` : ''}`,
      ].join('\n'));
      const approvalAgeMs = Date.now() - Date.parse(releasePreview.approval?.created_at || '');
      const releaseApprovalCurrent = releasePreview.approval?.status === 'approved'
        && releasePreview.approval.manifest_digest === releasePreview.digest
        && Number.isFinite(approvalAgeMs) && approvalAgeMs >= 0 && approvalAgeMs <= 24 * 60 * 60 * 1000;
      if (!releaseApprovalCurrent) {
        await ctx.reply('Deployment is blocked until this exact manifest has a current approval from a named administrator. Approve it through the authorized admin client, then reopen Agent Flows and review the release again.');
        return;
      }
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not create a release preview'));
      return;
    }

    let bindingSnapshot;
    try {
      bindingSnapshot = getBindingSnapshot(await fetchCallScripts(), agentId);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not review scripts affected by deployment'));
      return;
    }
    const pinnedBindings = bindingSnapshot.filter((binding) => binding.version !== null);
    const liveBindings = bindingSnapshot.filter((binding) => binding.version === null);
    const changedFields = describeChangedFields(summary.changed_fields);
    const previousLiveVersion = versionRecords.find((record) => record.status === 'live')?.version;
    const checks = [
      ['draft_diff_reviewed', 'Have you reviewed the draft diff?'],
      ['simulated_test_reviewed', 'Have you reviewed simulated evaluation results (not phone-call tests)?'],
      ['failure_paths_reviewed', 'Have you reviewed failure and escalation paths?'],
      ['rollback_ready', 'Is the rollback target and process ready?'],
    ];
    const draftCheck = summary.stale ? 'BLOCKED · draft is stale' : 'PASS · current draft';
    const evaluationCheck = evaluationReport?.report_id
      ? `PASS · exact draft v${version} · ${evaluationReport.report_id} (operator-reported)`
      : `BLOCKED · no passing report for draft v${version}`;
    const bindingCheck = bindingSnapshot.length
      ? `${liveBindings.length} unpinned follow live; ${pinnedBindings.length} pinned remain on selected versions`
      : 'No linked scripts';
    await ctx.reply([
      `🚦 Deployment readiness review · ${escape(agent.label || agentId)}`,
      `Draft: v${version} · ${draftCheck}`,
      `Changes: ${changedFields}`,
      `Evaluation: ${evaluationCheck}`,
      `Linked script impact: ${bindingCheck}`,
      previousLiveVersion
        ? `Rollback target: current live v${previousLiveVersion} remains available (restore creates a new version).`
        : 'Rollback target: no prior live version is recorded; confirm the initial-release recovery plan below.',
      'Tool configuration is not versioned and can change independently. Readiness answers are operator attestations.',
      'Deployment stays blocked unless the exact draft version has a passing evaluation report.',
    ].join('\n'));
    const readinessChoice = await askOptionWithButtons(
      conversation,
      ctx,
      'Review the readiness summary above before continuing to the operator attestations and exact typed confirmation.',
      [
        { id: 'continue', label: '✅ Continue to release attestations' },
        { id: 'back', label: '⬅️ Cancel deployment' },
      ],
      { prefix: 'agent-flow-deployment-readiness', columns: 1, ensureActive },
    );
    ensureActive();
    if (readinessChoice?.id !== 'continue') {
      await ctx.reply('Deployment cancelled. The live agent was not changed.');
      return;
    }
    const releaseGate = {};
    for (const [key, question] of checks) {
      const approved = await confirm(conversation, ctx, question, ensureActive);
      ensureActive();
      if (!approved) {
        await ctx.reply('Deployment cancelled. The live agent was not changed.');
        return;
      }
      releaseGate[key] = true;
    }
    releaseGate.reviewed_draft_version_number = version;
    releaseGate.release_id = releasePreview.release_id;
    releaseGate.evaluation_report_id = evaluationReport.report_id;
    releaseGate.script_bindings = bindingSnapshot.map((binding) => ({
      script_id: binding.id,
      version: binding.version,
      lifecycle_state: binding.lifecycleState,
    }));
    releaseGate.script_bindings_total = bindingSnapshot.length;
    releaseGate.script_bindings_truncated = bindingSnapshot.length > 500;
    const phrase = `DEPLOY ${agentId} v${version}`;
    const confirmation = await promptText(
      conversation,
      ctx,
      `To deploy, type exactly: ${phrase}`,
      { ensureActive, parse: (value) => {
        if (value !== phrase) throw new Error('The deployment confirmation did not match.');
        return value;
      } },
    );
    ensureActive();
    if (!confirmation) return;

    try {
      const currentSummary = await fetchDraftSummary(agentId);
      ensureActive();
      if (!currentSummary?.has_draft || currentSummary.stale || Number(currentSummary.draft_version_number) !== version) {
        await ctx.reply('The draft changed while it was being reviewed. No deployment was made; review the latest draft again.');
        return;
      }
      const currentReports = await fetchEvaluationReports(agentId, version);
      ensureActive();
      if (!Array.isArray(currentReports) || !currentReports.some((report) => (
        report?.report_id === evaluationReport.report_id
        && report.target === 'draft'
        && Number(report.version_number) === version
        && report.outcome === 'passed'
      ))) {
        await ctx.reply('The evaluation report is no longer available for this draft. No deployment was made; refresh the report history and review again.');
        return;
      }
      const currentBindings = getBindingSnapshot(await fetchCallScripts(), agentId);
      ensureActive();
      if (JSON.stringify(currentBindings) !== JSON.stringify(bindingSnapshot)) {
        await ctx.reply('Script bindings changed during review. No deployment was made; review the impact and confirm again.');
        return;
      }
      const currentReleaseReview = await revalidateAgentRelease(agentId, releasePreview.release_id, ctx.from?.id);
      ensureActive();
      if (currentReleaseReview?.review_valid !== true) {
        await ctx.reply('Release dependencies or draft changed during review. Deployment was blocked; create a fresh preview and review the changes again.');
        return;
      }
      // GrammY replays conversation code after an update. Keep the non-idempotent
      // provider mutation outside that replay so a resumed conversation cannot
      // submit the same deployment twice.
      const deploymentTask = () => deployAgentDraft(agentId, {
        confirm_live_deploy: agentId,
        confirmed_draft_version_number: version,
        release_gate: releaseGate,
      }, ctx.from?.id);
      const deployment = await (typeof conversation.external === 'function'
        ? conversation.external(deploymentTask)
        : deploymentTask());
      const deployedVersion = Number(deployment?.version_number);
      await showLiveOutcomeTracker(conversation, ctx, ensureActive, {
        agentId,
        operation: 'deploy',
        requestedVersion: version,
        requestId: getRequestId(deployment),
        operationId: deployment?.operation_id || null,
        releaseId: releasePreview.release_id,
        returnedVersion: Number.isSafeInteger(deployedVersion) ? deployedVersion : null,
      });
    } catch (error) {
      rethrowIfCancelled(error);
      const uncertain = error?.uncertain === true || error?.response?.data?.uncertain === true;
      await ctx.reply(formatAgentError(error, 'Could not deploy the Speko draft', uncertain));
      if (uncertain) {
        await showLiveOutcomeTracker(conversation, ctx, ensureActive, {
          agentId,
          operation: 'deploy',
          requestedVersion: version,
          requestId: getRequestId(error),
          returnedVersion: null,
        });
      }
    }
  }

  async function rollbackAgentVersion(conversation, ctx, ensureActive, agent) {
    const agentId = safeAgentId(agent);
    let versions;
    try {
      versions = getVersionRecords(await fetchAgentVersions(agentId));
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load Speko agent versions'));
      return;
    }
    if (!versions.length) {
      await ctx.reply('Speko has no versions available to restore.');
      return;
    }
    const selection = await selectItem(conversation, ctx, {
      prompt: 'Select a version to restore. Speko creates a new live version; this does not place a call.',
      items: versions,
      prefix: 'agent-flow-rollback-version',
      ensureActive,
      getItemId: (record) => String(record.version),
      getItemLabel: (record) => `Version ${record.version}${record.status ? ` · ${record.status}` : ''}`,
      searchLabel: 'version',
    });
    ensureActive();
    if (!selection?.item) return;
    const targetVersion = selection.item.version;
    let operationHistory;
    try {
      operationHistory = await fetchAgentOperations(agentId, 100, 0, true);
      ensureActive();
      if (!Array.isArray(operationHistory)) throw new Error('Speko returned an invalid operation history list.');
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not verify current operation state before rollback'));
      return;
    }
    const activeStatuses = new Set(['requested', 'validating', 'in_progress', 'outcome_unknown', 'reconciliation_required']);
    const activeOperation = operationHistory.find((operation) => activeStatuses.has(String(operation?.status || '')));
    let currentAgent = null;
    try {
      currentAgent = await fetchAgentDetails(agentId);
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not inspect the current live agent before rollback'));
      return;
    }
    const currentVersion = Number(currentAgent?.version_number ?? currentAgent?.version);
    const targetConfig = selection.item.session_config || selection.item.config || null;
    const currentConfig = currentAgent?.session_config || currentAgent?.config || null;
    let changedFields = [];
    if (targetConfig && currentConfig && typeof targetConfig === 'object' && typeof currentConfig === 'object') {
      const keys = [...new Set([...Object.keys(targetConfig), ...Object.keys(currentConfig)])].sort();
      changedFields = keys.filter((key) => JSON.stringify(targetConfig[key]) !== JSON.stringify(currentConfig[key]));
    }
    const currentDependencies = [
      ['tools', currentAgent?.tools],
      ['knowledge bases', currentAgent?.knowledgeBases ?? currentAgent?.knowledge_bases],
      ['workflows', currentAgent?.workflows],
      ['webhooks', currentAgent?.webhooks],
    ].filter(([, values]) => Array.isArray(values))
      .map(([label, values]) => `${label} ${values.length}`);
    await ctx.reply([
      `Rollback preview · ${escape(agent.label || agentId)}`,
      `Target: v${targetVersion} · current live: ${Number.isSafeInteger(currentVersion) ? `v${currentVersion}` : 'unconfirmed'}`,
      ...(activeOperation ? [`Current operation: ${escape(activeOperation.operation_type || 'operation')} · ${escape(activeOperation.status)} · ${escape(activeOperation.id || 'ID unavailable')}`] : ['Current operation state: no unresolved SPEKO operation observed.']),
      changedFields.length ? `Visible configuration fields changing: ${escape(changedFields.slice(0, 12).join(', '))}${changedFields.length > 12 ? '…' : ''}` : 'Configuration diff is unavailable from the provider version records.',
      currentDependencies.length ? `Current observed dependencies: ${currentDependencies.join(' · ')}` : 'Current dependency details are not included in the provider response.',
      'Tools and some knowledge/webhook settings are not frozen with agent versions and will use their current provider configuration.',
      'Restore creates a new live version; previous versions remain available.',
      ...(activeOperation ? ['Rollback is blocked until the unresolved operation is reconciled. No confirmation or provider request was made.'] : []),
    ].join('\n'));
    if (activeOperation) return;
    const approved = await confirm(
      conversation,
      ctx,
      `Restore Speko agent ${agentId} from version ${targetVersion}? This changes the live agent.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;
    const phrase = `${agentId}:${targetVersion}`;
    const confirmation = await promptText(
      conversation,
      ctx,
      `To confirm this live rollback, type exactly: ${phrase}`,
      { ensureActive, parse: (value) => {
        if (value !== phrase) throw new Error('The rollback confirmation did not match.');
        return value;
      } },
    );
    ensureActive();
    if (!confirmation) return;
    try {
      // Rollback changes live provider state and must run once per confirmed
      // conversation step, even when grammY replays the surrounding flow.
      const rollbackTask = () => rollbackAgent(agentId, {
        confirm_live_rollback: phrase,
        target_version_number: targetVersion,
      }, ctx.from?.id);
      const rollback = await (typeof conversation.external === 'function'
        ? conversation.external(rollbackTask)
        : rollbackTask());
      const rollbackVersion = Number(rollback?.version_number);
      await showLiveOutcomeTracker(conversation, ctx, ensureActive, {
        agentId,
        operation: 'rollback',
        requestedVersion: Number(targetVersion),
        requestId: getRequestId(rollback),
        operationId: rollback?.operation_id || null,
        returnedVersion: Number.isSafeInteger(rollbackVersion) ? rollbackVersion : null,
      });
    } catch (error) {
      rethrowIfCancelled(error);
      const uncertain = error?.uncertain === true || error?.response?.data?.uncertain === true;
      await ctx.reply(formatAgentError(error, 'Could not roll back the Speko agent', uncertain));
      if (uncertain) {
        await showLiveOutcomeTracker(conversation, ctx, ensureActive, {
          agentId,
          operation: 'rollback',
          requestedVersion: Number(targetVersion),
          requestId: getRequestId(error),
          operationId: error?.response?.data?.operation_id || null,
          returnedVersion: null,
        });
      }
    }
  }

  async function persistBinding(ctx, ensureActive, script, payload, action, successMessage) {
    try {
      const updated = await updateCallScript(
        script.id,
        payload,
        {
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          retry: { retries: 0 },
        },
      );
      ensureActive();
      if (!updated) {
        await ctx.reply('⚠️ The update request completed without refreshed script details. Refresh this script before making another change.');
        return;
      }
      await ctx.reply(successMessage, { parse_mode: 'Markdown' });
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(
        `${formatApiError(error, action)}\nRefresh the script before retrying to check whether the update was accepted.`,
      );
    }
  }

  async function saveBinding(conversation, ctx, ensureActive, script, agent, version) {
    const currentAgentId = String(script.speko_agent_id || '').trim();
    const currentVersion = script.speko_agent_version == null || script.speko_agent_version === ''
      ? null
      : Number(script.speko_agent_version);
    if (currentAgentId === agent.id && currentVersion === version) {
      await ctx.reply('This call script already has that Speko agent link and version.');
      return;
    }
    const lifecycle = getCallScriptLifecycleState(script);
    const lifecycleReset = ['review', 'approved', 'live'].includes(lifecycle);
    const bindingDescription = version == null
      ? 'without pinning a provider version (uses the live agent version at call time)'
      : `pinned to provider version ${version}`;
    const replacementNotice = currentAgentId && currentAgentId !== agent.id
      ? `\nThis replaces the existing Speko agent link (${escape(currentAgentId)}).`
      : '';
    const currentBinding = currentAgentId
      ? `Current binding: ${escape(currentAgentId)}${Number.isSafeInteger(currentVersion) && currentVersion > 0
        ? ` pinned to v${currentVersion}`
        : ' unpinned; follows the live agent version'}.\nProposed binding: ${escape(agent.id)}${version == null ? ' unpinned; follows the live agent version' : ` pinned to v${version}`}.`
      : `Current binding: none.\nProposed binding: ${escape(agent.id)}${version == null ? ' unpinned; follows the live agent version' : ` pinned to v${version}`}.`;
    const lifecycleNotice = lifecycleReset
      ? `\n⚠️ This creates a new script version and returns its lifecycle from ${escape(lifecycle)} to Draft.`
      : '\nA new call-script version will be recorded.';
    let compatibilityNotice;
    try {
      const validation = await fetchCatalogValidation(agent.id, true);
      ensureActive();
      if (!validation || typeof validation !== 'object') {
        compatibilityNotice = 'Current live-agent phone-call compatibility: invalid response.';
      } else {
        const checks = Array.isArray(validation.checks)
          ? validation.checks.map((check) => `${check.layer}: ${check.status}`).join(', ')
          : '';
        compatibilityNotice = `Current live-agent phone-call compatibility: ${validation.status || 'unknown'}${checks ? ` (${checks})` : ''}. This check is not version-specific and does not guarantee compatibility for a historical pinned version.`;
      }
    } catch (error) {
      rethrowIfCancelled(error);
      compatibilityNotice = `Current live-agent phone-call compatibility: unavailable (${formatApiError(error, 'Compatibility check failed')}).`;
    }
    const approved = await confirm(
      conversation,
      ctx,
      `Link *${escape(agent.label || agent.id)}* to *${escape(script.name || script.id)}*, ${bindingDescription}?\n${currentBinding}${replacementNotice}${lifecycleNotice}\n${escape(compatibilityNotice)}\nA pinned agent version does not pin tool configuration; tools can change independently.\nThis changes script configuration only; it does not deploy the Speko agent or place a call.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;
    await persistBinding(
      ctx,
      ensureActive,
      script,
      { speko_agent_id: agent.id, speko_agent_version: version },
      'Could not save the Speko agent link',
      `✅ Linked *${escape(agent.label || agent.id)}* to *${escape(script.name || script.id)}*${lifecycleReset ? '. The script is now Draft.' : '.'}\nNo provider deployment or call was made.`,
    );
  }

  async function removeBinding(conversation, ctx, ensureActive, script, agent) {
    const lifecycle = getCallScriptLifecycleState(script);
    const lifecycleReset = ['review', 'approved', 'live'].includes(lifecycle);
    const lifecycleNotice = lifecycleReset
      ? `\n⚠️ This creates a new script version and returns its lifecycle from ${escape(lifecycle)} to Draft.`
      : '\nA new call-script version will be recorded.';
    const approved = await confirm(
      conversation,
      ctx,
      `Unlink *${escape(agent.label || agent.id)}* from *${escape(script.name || script.id)}*?${lifecycleNotice}\nThis changes script configuration only; it does not change the provider agent or place a call.`,
      ensureActive,
    );
    ensureActive();
    if (!approved) return;
    await persistBinding(
      ctx,
      ensureActive,
      script,
      { speko_agent_id: null, speko_agent_version: null },
      'Could not unlink the Speko agent',
      `✅ Unlinked the Speko agent from *${escape(script.name || script.id)}*${lifecycleReset ? '. The script is now Draft.' : '.'}`,
    );
  }

  async function linkAgentToScript(conversation, ctx, ensureActive, agent) {
    let scripts;
    try {
      scripts = await fetchCallScripts();
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load call scripts'));
      return;
    }
    if (!Array.isArray(scripts)) {
      await ctx.reply('⚠️ The call-script list returned an invalid response.');
      return;
    }
    if (!scripts.length) {
      await ctx.reply('No call scripts are available to link.');
      return;
    }

    const scriptSelection = await selectItem(conversation, ctx, {
      prompt: 'Select a call script to link to this Speko agent.',
      items: scripts,
      prefix: 'agent-flow-link-script',
      ensureActive,
      getItemId: (script) => String(script?.id || ''),
      getItemLabel: (script) => String(script?.name || script?.id || ''),
      searchLabel: 'call-script name',
    });
    ensureActive();
    if (!scriptSelection?.item) return;
    const script = scriptSelection.item;

    let versions;
    try {
      versions = getVersions(await fetchAgentVersions(agent.id));
      ensureActive();
    } catch (error) {
      rethrowIfCancelled(error);
      await ctx.reply(formatApiError(error, 'Could not load Speko agent versions'));
      return;
    }

    const versionChoices = [
      { id: 'unpinned', name: 'Do not pin (uses the live agent version)', version: null },
      ...versions.map((version) => ({
        id: `version-${version}`,
        name: `Pin provider version ${version}`,
        version,
      })),
    ];
    const versionSelection = await selectItem(conversation, ctx, {
      prompt: versions.length
        ? 'Choose whether to pin a provider version for this script.'
        : 'Speko returned no versions. Continue without a version pin or go back.',
      items: versionChoices,
      prefix: 'agent-flow-version',
      ensureActive,
      getItemId: (choice) => choice.id,
      getItemLabel: (choice) => choice.name,
      searchLabel: 'version',
    });
    ensureActive();
    if (!versionSelection?.item) return;

    await saveBinding(
      conversation,
      ctx,
      ensureActive,
      script,
      agent,
      versionSelection.item.version,
    );
  }

  async function unlinkAgentFromScript(conversation, ctx, ensureActive, agent, linkedScripts) {
    const scriptSelection = await selectItem(conversation, ctx, {
      prompt: 'Select a linked call script to unlink.',
      items: linkedScripts,
      prefix: 'agent-flow-unlink-script',
      ensureActive,
      getItemId: (script) => String(script?.id || ''),
      getItemLabel: (script) => String(script?.name || script?.id || ''),
      searchLabel: 'call-script name',
    });
    ensureActive();
    if (!scriptSelection?.item) return;
    await removeBinding(conversation, ctx, ensureActive, scriptSelection.item, agent);
  }

  async function showAgent(conversation, ctx, ensureActive, agent, defaultAgentId) {
    while (true) {
      let scripts;
      try {
        scripts = await fetchCallScripts();
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not load linked call scripts'));
        return;
      }
      if (!Array.isArray(scripts)) {
        await ctx.reply('⚠️ The call-script list returned an invalid response.');
        return;
      }

      const linkedScripts = scripts.filter(
        (script) => String(script.speko_agent_id || '').trim() === agent.id,
      );
      let versionRecords = [];
      let versionReadError = null;
      try {
        versionRecords = getVersionRecords(await fetchAgentVersions(agent.id));
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        versionReadError = error;
      }
      let recentEvents = [];
      try {
        recentEvents = await fetchLifecycleEvents(agent.id, {});
        ensureActive();
        if (!Array.isArray(recentEvents)) recentEvents = [];
      } catch (error) {
        rethrowIfCancelled(error);
      }
      const latestEvent = recentEvents.find((event) => event?.details?.agent_id === agent.id);
      const latestOperation = latestEvent?.details?.operation;
      const pendingUncertain = getPendingUncertainEvents(recentEvents, agent.id);
      const resumableOperation = pendingUncertain.length > 0 || ['draft_update', 'deploy', 'rollback'].includes(latestOperation);
      const activitySummary = latestEvent
        ? `\n*Last activity:* ${escape(String(latestOperation || 'agent operation'))} · ${escape(String(latestEvent.status || 'unknown'))} · ${escape(String(latestEvent.timestamp || 'time unavailable'))}${latestEvent.status === 'uncertain' ? '\n⚠️ Outcome needs read-only reconciliation before any retry.' : ''}`
        : '';
      const linkedSummary = linkedScripts.length
        ? `${linkedScripts.slice(0, 10).map((script) => {
          const pinnedVersion = Number(script.speko_agent_version);
          const pinnedRecord = versionRecords.find((record) => record.version === pinnedVersion);
          const versionLabel = Number.isSafeInteger(pinnedVersion) && pinnedVersion > 0
            ? ` • pinned v${pinnedVersion}${versionReadError
              ? ' (health unavailable)'
              : pinnedRecord
                ? ` (${pinnedRecord.status || 'in version history'})`
                : ' (version missing from history)'}`
            : ' • unpinned (uses live version)';
          return `• ${escape(script.name || script.id)}${versionLabel} (${escape(getCallScriptLifecycleState(script))})`;
        }).join('\n')}${linkedScripts.length > 10 ? `\n…and ${linkedScripts.length - 10} more linked script(s)` : ''}`
        : 'No call scripts are linked to this agent.';
      const versionHealthNote = versionReadError
        ? `\nVersion health unavailable: ${escape(String(versionReadError.message || 'Speko error').slice(0, 160))}`
        : '';

      const action = await askOptionWithButtons(
        conversation,
        ctx,
        `🤖 *Speko Agent Flow*\n*Agent:* ${escape(agent.label || agent.id)}\n*ID:* ${escape(agent.id)}${agent.id === defaultAgentId ? '\n*Workspace default:* Yes' : ''}${activitySummary}\n\n*Linked call scripts (${linkedScripts.length}):*\n${linkedSummary}${versionHealthNote}`,
        [
          ...(resumableOperation ? [{ id: 'resume', label: pendingUncertain.length ? '🧭 Resume: reconcile uncertain operation' : `▶️ Continue: ${latestOperation.replace('_', ' ')}` }] : []),
          { id: 'readiness', label: '🩺 Profile & readiness' },
          { id: 'edit-settings', label: '✏️ Edit draft settings' },
          { id: 'templates', label: '📦 Safe settings template' },
          ...(linkedScripts.length ? [{ id: 'preview', label: '👁 Preview linked script' }] : []),
          { id: 'evaluations', label: '🧪 Evaluations & CLI commands' },
          { id: 'sessions', label: '📞 Recent sessions' },
          { id: 'version-health', label: '🧾 Version health comparison' },
          { id: 'release-review', label: '🔎 Review or approve release' },
          { id: 'history', label: '🕘 Deployment history' },
          { id: 'workflow', label: '🧭 Edit workflow in Speko' },
          { id: 'monitoring', label: '📊 Monitoring & test cases' },
          { id: 'deploy', label: '🚀 Deploy reviewed draft' },
          { id: 'rollback', label: '↩️ Roll back to a version' },
          { id: 'link', label: '🔗 Link to a call script' },
          ...(linkedScripts.length ? [{ id: 'unlink', label: '🔌 Unlink from a script' }] : []),
          { id: 'back', label: '⬅️ Back to agents' },
        ],
        { prefix: 'agent-flow-detail', columns: 2, ensureActive },
      );
      ensureActive();
      if (!action?.id) {
        await ctx.reply('This menu expired. Open Agent Flows again from /scripts.');
        return;
      }

      if (action?.id === 'readiness') {
        await showReadiness(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'resume') {
        if (pendingUncertain.length) {
          await reconcileUncertainOperations(conversation, ctx, ensureActive, agent, recentEvents);
        } else if (latestOperation === 'draft_update') {
          await editDraftSettings(conversation, ctx, ensureActive, agent);
        } else {
          await showLifecycleHistory(conversation, ctx, ensureActive, agent);
        }
      } else if (action?.id === 'edit-settings') {
        await editDraftSettings(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'templates') {
        await showAgentTemplates(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'preview') {
        await previewLinkedScript(conversation, ctx, ensureActive, linkedScripts);
      } else if (action?.id === 'evaluations') {
        await showEvaluationMenu(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'sessions') {
        await showAgentSessions(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'version-health') {
        await showVersionHealth(conversation, ctx, ensureActive, agent, linkedScripts);
      } else if (action?.id === 'release-review') {
        await showReleaseReview(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'history') {
        await showLifecycleHistory(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'workflow') {
        await showWorkflowAuthoringGuide(ctx, ensureActive, agent);
      } else if (action?.id === 'monitoring') {
        await showMonitoringGuide(ctx, agent);
      } else if (action?.id === 'deploy') {
        await deployDraft(conversation, ctx, ensureActive, agent, versionRecords);
      } else if (action?.id === 'rollback') {
        await rollbackAgentVersion(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'link') {
        await linkAgentToScript(conversation, ctx, ensureActive, agent);
      } else if (action?.id === 'unlink') {
        await unlinkAgentFromScript(conversation, ctx, ensureActive, agent, linkedScripts);
      } else {
        return;
      }
    }
  }

  return async function agentFlowsMenu(conversation, ctx, ensureActive = () => {}) {
    while (true) {
      const action = await askOptionWithButtons(
        conversation,
        ctx,
        '🤖 *Agent Flows*\nBrowse existing Speko agents and manage their links to operator call scripts. Agent deployment and calls are not performed here.',
        [
          { id: 'browse', label: '🧠 Browse Speko agents' },
          { id: 'back', label: '⬅️ Back to scripts' },
        ],
        { prefix: 'agent-flow-menu', columns: 1, ensureActive },
      );
      ensureActive();
      if (!action?.id) {
        await ctx.reply('This menu expired. Open Agent Flows again from /scripts.');
        return;
      }
      if (action.id !== 'browse') return;

      let catalog;
      try {
        catalog = await fetchAgentCatalog();
        ensureActive();
      } catch (error) {
        rethrowIfCancelled(error);
        await ctx.reply(formatApiError(error, 'Could not load Speko agents'));
        continue;
      }
      if (!Array.isArray(catalog?.agents)) {
        await ctx.reply('⚠️ The Speko agent catalog returned an invalid response.');
        continue;
      }
      if (!catalog.agents.length) {
        await ctx.reply('No Speko agents are available. You can create one from a call script in the Call scripts workflow.');
        continue;
      }

      const agentSelection = await selectItem(conversation, ctx, {
        prompt: 'Select a Speko agent to review its profile, readiness, and call-script links.',
        items: catalog.agents,
        prefix: 'agent-flow-agent',
        ensureActive,
        getItemId: (agent) => String(agent?.id || ''),
        getItemLabel: (agent) => String(agent?.label || agent?.id || ''),
        searchLabel: 'agent name or ID',
      });
      ensureActive();
      if (agentSelection?.item) {
        await showAgent(
          conversation,
          ctx,
          ensureActive,
          agentSelection.item,
          String(catalog.defaultAgentId || ''),
        );
      }
    }
  };
}

module.exports = { createAgentFlowsMenu };
