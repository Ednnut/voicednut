"use strict";

const crypto = require("crypto");

const E164 = /^\+[1-9]\d{1,14}$/;
const DEFAULT_CATALOG_PAGE_SIZE = 20;
const MAX_CATALOG_PAGE_SIZE = 100;
const CATALOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function sendFailure(res, status, error, extra = {}) {
  return res.status(status).json({ success: false, error, ...extra });
}

function decodeCursor(value) {
  if (value == null || value === "") return 0;
  if (typeof value !== "string" || value.length > 64) return null;
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    const match = /^offset:(\d{1,7})$/.exec(decoded);
    if (!match) return null;
    const offset = Number(match[1]);
    return Number.isSafeInteger(offset) && offset <= 1000000 ? offset : null;
  } catch (_) {
    return null;
  }
}

function encodeCursor(offset) {
  return Buffer.from(`offset:${offset}`, "utf8").toString("base64url");
}

function parsePage(req) {
  const rawLimit = req.query?.limit;
  const limit = rawLimit == null ? DEFAULT_CATALOG_PAGE_SIZE : Number(rawLimit);
  const offset = decodeCursor(req.query?.cursor);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CATALOG_PAGE_SIZE || offset === null) {
    return null;
  }
  return { limit, offset };
}

function makePage(items, { limit, offset }) {
  const total = items.length;
  const page = items.slice(offset, offset + limit);
  return {
    items: page,
    total,
    next_cursor: offset + page.length < total ? encodeCursor(offset + page.length) : null,
  };
}

function sendCatalogPage(req, res, items, page, representation = {}) {
  const pageResult = makePage(items, page);
  const etag = `"${crypto.createHash("sha256").update(JSON.stringify({ ...pageResult, ...representation })).digest("hex")}"`;
  res.set("ETag", etag);
  if (req.headers?.["if-none-match"] === etag) return res.status(304).end();
  return { ...pageResult, etag };
}

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function validateTimezone(timezone) {
  if (!timezone) return { ready: true, status: "warn", reason: "Timezone is unknown; confirm local calling hours." };
  try {
    new Intl.DateTimeFormat("en", { timeZone: String(timezone) });
    return { ready: true, status: "warn", reason: "Calling-hours policy should be confirmed for the customer timezone." };
  } catch (_) {
    return { ready: false, status: "fail", reason: "Customer timezone is invalid." };
  }
}

function registerCallOptionsRoutes(app, dependencies = {}) {
  const {
    requireOutboundAuthorization,
    getActiveProvider,
    listAgents,
    listScripts,
    getAgent,
    getCallOptions,
    preflightCall,
    getCallerId,
    dispatchOutboundCall,
    getOperatorPreferences,
    setOperatorPreferences,
  } = dependencies;
  if (typeof requireOutboundAuthorization !== "function") {
    throw new TypeError("registerCallOptionsRoutes requires requireOutboundAuthorization middleware");
  }
  for (const [name, handler] of Object.entries({
    getActiveProvider, listAgents, listScripts, getAgent, getCallOptions, preflightCall, getCallerId, dispatchOutboundCall,
  })) {
    if (typeof handler !== "function") throw new TypeError(`registerCallOptionsRoutes requires ${name}`);
  }

  const operatorPreferences = new Map();
  const catalogCache = new Map();

  async function getCatalog(key, load) {
    try {
      const value = await load();
      catalogCache.set(key, { value, cachedAt: Date.now() });
      return { value, stale: value?.stale === true };
    } catch (error) {
      const cached = catalogCache.get(key);
      if (!cached || Date.now() - cached.cachedAt > CATALOG_CACHE_TTL_MS) throw error;
      return { value: cached.value, stale: true };
    }
  }

  function markCatalogStale(res) {
    res.set("Warning", '110 - "Response is stale; a fresh preflight is required before dispatch"');
  }

  app.get("/api/v1/operator-preferences", requireOutboundAuthorization, async (req, res) => {
    const actorId = String(req.adminIdentity?.actorId || req.headers?.["x-telegram-user-id"] || "shared").trim();
    let preferences = null;
    if (typeof getOperatorPreferences === "function") {
      try { preferences = await getOperatorPreferences(actorId); } catch (_) { preferences = null; }
    }
    preferences = preferences || operatorPreferences.get(actorId) || {
      layout: "compact",
      transcript_turns: 3,
      notification_level: "normal",
      language: "en",
    };
    return res.json({ success: true, preferences });
  });

  app.patch("/api/v1/operator-preferences", requireOutboundAuthorization, async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
    if (!body) return sendFailure(res, 400, "invalid_preferences");
    const allowed = new Set(["layout", "transcript_turns", "notification_level", "language"]);
    if (Object.keys(body).some((key) => !allowed.has(key))) return sendFailure(res, 400, "unsupported_preference");
    if (body.layout !== undefined && !["compact", "expanded"].includes(body.layout)) return sendFailure(res, 400, "invalid_layout");
    if (body.transcript_turns !== undefined && (!Number.isInteger(body.transcript_turns) || body.transcript_turns < 0 || body.transcript_turns > 5)) return sendFailure(res, 400, "invalid_transcript_turns");
    if (body.notification_level !== undefined && !["quiet", "normal", "urgent"].includes(body.notification_level)) return sendFailure(res, 400, "invalid_notification_level");
    if (body.language !== undefined && (typeof body.language !== "string" || body.language.length > 32)) return sendFailure(res, 400, "invalid_language");
    const actorId = String(req.adminIdentity?.actorId || req.headers?.["x-telegram-user-id"] || "shared").trim();
    const current = operatorPreferences.get(actorId) || {
      layout: "compact",
      transcript_turns: 3,
      notification_level: "normal",
      language: "en",
    };
    const preferences = { ...current, ...body };
    operatorPreferences.set(actorId, preferences);
    if (typeof setOperatorPreferences === "function") {
      try { await setOperatorPreferences(actorId, preferences); } catch (error) {
        return sendFailure(res, 503, "operator_preferences_persistence_failed");
      }
    }
    return res.json({ success: true, preferences });
  });

  app.get("/api/v1/agents", requireOutboundAuthorization, async (req, res) => {
    try {
      const provider = String(req.query?.provider || await getActiveProvider()).trim().toLowerCase();
      const catalog = await getCatalog(`agents:${provider}`, () => listAgents(provider));
      const result = catalog.value;
      if (!Array.isArray(result?.agents)) return sendFailure(res, 502, "agent_catalog_invalid");
      const page = parsePage(req);
      if (!page) return sendFailure(res, 400, "invalid_catalog_page");
      const response = sendCatalogPage(req, res, result.agents, page, {
        provider,
        default_agent_id: result.default_agent_id || null,
        stale: catalog.stale,
      });
      if (response?.statusCode === 304) return response;
      if (catalog.stale) markCatalogStale(res);
      return res.json({
        success: true,
        provider,
        agents: response.items,
        ...response,
        default_agent_id: result.default_agent_id || null,
        stale: catalog.stale,
      });
    } catch (error) {
      return sendFailure(res, 503, "agent_catalog_unavailable", { stale: true });
    }
  });

  app.get("/api/v1/call-scripts", requireOutboundAuthorization, async (req, res) => {
    try {
      const page = parsePage(req);
      if (!page) return sendFailure(res, 400, "invalid_catalog_page");
      const catalog = await getCatalog("scripts", () => listScripts());
      const result = catalog.value;
      const scripts = Array.isArray(result) ? result : result?.scripts;
      if (!Array.isArray(scripts)) return sendFailure(res, 502, "script_catalog_invalid");
      const response = sendCatalogPage(req, res, scripts, page, { stale: catalog.stale });
      if (response?.statusCode === 304) return response;
      if (catalog.stale) markCatalogStale(res);
      return res.json({ success: true, ...response, stale: catalog.stale });
    } catch (error) {
      return sendFailure(res, 503, "script_catalog_unavailable", { stale: true });
    }
  });

  app.get("/api/v1/agents/:id", requireOutboundAuthorization, async (req, res) => {
    try {
      const provider = String(req.query?.provider || await getActiveProvider()).trim().toLowerCase();
      const agent = await getAgent(provider, String(req.params?.id || ""));
      if (!agent) return sendFailure(res, 404, "agent_not_found");
      return res.json({ success: true, provider, agent });
    } catch (error) {
      const provider = String(req.query?.provider || "").trim().toLowerCase();
      const cached = catalogCache.get(`agents:${provider}`);
      const agentId = String(req.params?.id || "");
      const agent = cached?.value?.agents?.find((item) => String(item?.id || "") === agentId);
      if (agent && Date.now() - cached.cachedAt <= CATALOG_CACHE_TTL_MS) {
        markCatalogStale(res);
        return res.json({ success: true, provider, agent, stale: true });
      }
      return sendFailure(res, Number(error?.status) || 503, "agent_unavailable");
    }
  });

  app.get("/api/v1/call-options", requireOutboundAuthorization, async (req, res) => {
    try {
      const provider = String(req.query?.provider || await getActiveProvider()).trim().toLowerCase();
      const [optionsResult, agentCatalog, scriptCatalog] = await Promise.all([
        getCatalog(`options:${provider}`, () => getCallOptions(provider)),
        getCatalog(`agents:${provider}`, () => listAgents(provider)),
        getCatalog("scripts", () => listScripts()),
      ]);
      const options = optionsResult.value;
      const agentResult = agentCatalog.value;
      const scriptResult = scriptCatalog.value;
      if (!Array.isArray(agentResult?.agents)) return sendFailure(res, 502, "agent_catalog_invalid");
      const scripts = Array.isArray(scriptResult) ? scriptResult : scriptResult?.scripts;
      if (!Array.isArray(scripts)) return sendFailure(res, 502, "script_catalog_invalid");
      const page = { limit: DEFAULT_CATALOG_PAGE_SIZE, offset: 0 };
      const agents = makePage(agentResult.agents, page);
      const callScripts = makePage(scripts, page);
      const configuredCallerId = await getCallerId(provider);
      const callerIds = toArray(options?.caller_ids).length
        ? options.caller_ids
        : options?.caller_id
          ? [{ id: options.caller_id, number: options.caller_id, provider, default: true }]
          : configuredCallerId
            ? [{ id: configuredCallerId, number: configuredCallerId, provider, default: true }]
            : [];
      const catalogStale = optionsResult.stale || agentCatalog.stale || scriptCatalog.stale;
      if (catalogStale) markCatalogStale(res);
      return res.json({
        success: true,
        provider,
        active_provider: provider,
        readiness: options?.readiness || "unknown",
        caller_ids: callerIds,
        quota: options?.quota ?? null,
        capabilities: options?.capabilities || {},
        agents: {
          ...agents,
          default_agent_id: agentResult.default_agent_id || null,
          stale: agentCatalog.stale,
        },
        scripts: callScripts,
        catalog_stale: catalogStale,
        recommended: {
          agent_id: agentResult.default_agent_id || null,
          script_id: scripts.find((script) => script?.recommended === true)?.id ?? null,
        },
        recent: toArray(options?.recent),
        favorites: toArray(options?.favorites),
        operator_preferences: options?.operator_preferences || {
          layout: "compact",
          transcript_turns: 3,
          notification_level: "normal",
          language: "en",
        },
      });
    } catch (error) {
      return sendFailure(res, 503, "call_options_unavailable");
    }
  });

  app.post("/api/v1/calls/preflight", requireOutboundAuthorization, async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendFailure(res, 400, "validation_error");
    }
    const provider = String(body.provider || "").trim().toLowerCase();
    const number = String(body.customer?.phone || body.number || "").trim();
    if (!provider || !E164.test(number)) return sendFailure(res, 400, "invalid_call_details");
    if (body.customer?.consentConfirmed !== true && body.consentConfirmed !== true) {
      return sendFailure(res, 422, "consent_confirmation_required", { checks: [{ key: "consent", ready: false }] });
    }
    try {
      const activeProvider = String(await getActiveProvider()).trim().toLowerCase();
      if (activeProvider !== provider) {
        return sendFailure(res, 409, "provider_changed", { active_provider: activeProvider });
      }
      if (body.callerId) {
        const availableCallerId = await getCallerId(provider);
        if (!availableCallerId || String(body.callerId).trim() !== String(availableCallerId).trim()) {
          return sendFailure(res, 422, "caller_id_not_available", { provider });
        }
      }
      if (body.agentId) {
        const agent = await getAgent(provider, String(body.agentId));
        if (!agent) return sendFailure(res, 409, "agent_stale_or_unavailable");
        const requestedVersion = body.agentVersion == null ? null : Number(body.agentVersion);
        const currentVersion = Number(agent.version ?? agent.version_number);
        if (requestedVersion !== null && Number.isFinite(currentVersion) && requestedVersion !== currentVersion) {
          return sendFailure(res, 409, "agent_version_changed", { current_version: currentVersion });
        }
      }
      if (body.scriptId != null) {
        const scriptCatalog = await listScripts();
        const scripts = Array.isArray(scriptCatalog) ? scriptCatalog : scriptCatalog?.scripts;
        const selectedScript = Array.isArray(scripts)
          ? scripts.find((script) => String(script?.id) === String(body.scriptId))
          : null;
        if (!selectedScript) return sendFailure(res, 409, "script_stale_or_unavailable");
        const requestedVersion = body.scriptVersion == null ? null : Number(body.scriptVersion);
        const currentVersion = Number(selectedScript.version ?? selectedScript.version_number);
        if (requestedVersion !== null && Number.isFinite(currentVersion) && requestedVersion !== currentVersion) {
          return sendFailure(res, 409, "script_version_changed", { current_version: currentVersion });
        }
      }
      const report = await preflightCall({ provider, number, body });
      const timezoneCheck = validateTimezone(body.customer?.timezone);
      const checks = [
        ...(Array.isArray(report?.checks) ? report.checks : []),
        { key: "calling_hours", ready: timezoneCheck.ready, status: timezoneCheck.status, reason: timezoneCheck.reason },
      ];
      const warnings = [
        ...(Array.isArray(report?.warnings) ? report.warnings : []),
        ...(timezoneCheck.status === "warn" ? ["calling_hours"] : []),
      ];
      const success = report?.success === true && timezoneCheck.ready;
      return res.status(success ? 200 : 422).json({
        success,
        provider,
        checks,
        warnings,
        estimated_cost: report?.estimated_cost ?? null,
      });
    } catch (error) {
      return sendFailure(res, 503, "call_preflight_unavailable", { checks: [{ key: "provider", ready: false }] });
    }
  });

  app.post("/api/v1/calls", requireOutboundAuthorization, async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendFailure(res, 400, "validation_error");
    }
    if (body.schedule) return sendFailure(res, 422, "scheduling_not_supported_by_this_route");
    const customer = body.customer && typeof body.customer === "object" ? body.customer : {};
    const number = String(customer.phone || body.number || "").trim();
    if (!E164.test(number)) return sendFailure(res, 400, "invalid_phone_number");
    if (customer.consentConfirmed !== true && body.consentConfirmed !== true) {
      return sendFailure(res, 422, "consent_confirmation_required");
    }
    const provider = String(body.provider || "").trim().toLowerCase();
    if (!provider) return sendFailure(res, 400, "provider_required");
    if (body.callerId) {
      const configuredCallerId = await getCallerId(provider);
      if (!configuredCallerId || String(body.callerId).trim() !== configuredCallerId) {
        return sendFailure(res, 422, "caller_id_not_available", { provider });
      }
    }
    const variables = body.variables && typeof body.variables === "object" && !Array.isArray(body.variables)
      ? { ...body.variables }
      : {};
    if (customer.name) {
      for (const key of ["customer", "customer_name", "name", "recipient"]) {
        if (variables[key] === undefined) variables[key] = String(customer.name);
      }
    }
    for (const key of ["company", "objective", "language", "timezone"]) {
      if (customer[key] && variables[key] === undefined) variables[key] = String(customer[key]);
    }
    if (body.agentVersion != null && (!Number.isSafeInteger(Number(body.agentVersion)) || Number(body.agentVersion) < 1)) {
      return sendFailure(res, 400, "invalid_agent_version");
    }
    if (body.scriptVersion != null && (!Number.isSafeInteger(Number(body.scriptVersion)) || Number(body.scriptVersion) < 1)) {
      return sendFailure(res, 400, "invalid_script_version");
    }

    let activeProvider;
    try {
      activeProvider = String(await getActiveProvider()).trim().toLowerCase();
      if (activeProvider !== provider) {
        return sendFailure(res, 409, "provider_changed", { active_provider: activeProvider });
      }
      if (body.agentId) {
        const agent = await getAgent(provider, String(body.agentId));
        if (!agent) return sendFailure(res, 409, "agent_stale_or_unavailable");
        const requestedVersion = body.agentVersion == null ? null : Number(body.agentVersion);
        const currentVersion = Number(agent.version ?? agent.version_number);
        if (requestedVersion !== null && Number.isFinite(currentVersion) && requestedVersion !== currentVersion) {
          return sendFailure(res, 409, "agent_version_changed", { current_version: currentVersion });
        }
      }
      if (body.scriptId != null) {
        const scriptResult = await listScripts();
        const scripts = Array.isArray(scriptResult) ? scriptResult : scriptResult?.scripts;
        const selectedScript = Array.isArray(scripts)
          ? scripts.find((script) => String(script?.id) === String(body.scriptId))
          : null;
        if (!selectedScript) return sendFailure(res, 409, "script_stale_or_unavailable");
        const requestedVersion = body.scriptVersion == null ? null : Number(body.scriptVersion);
        const currentVersion = Number(selectedScript.version ?? selectedScript.version_number);
        if (requestedVersion !== null && Number.isFinite(currentVersion) && requestedVersion !== currentVersion) {
          return sendFailure(res, 409, "script_version_changed", { current_version: currentVersion });
        }
      }
      const freshPreflight = await preflightCall({ provider, number, body });
      const timezoneCheck = validateTimezone(customer.timezone);
      if (freshPreflight?.success !== true || timezoneCheck.ready === false) {
        return sendFailure(res, 422, "call_preflight_failed", {
          checks: [
            ...(Array.isArray(freshPreflight?.checks) ? freshPreflight.checks : []),
            { key: "calling_hours", ready: timezoneCheck.ready, status: timezoneCheck.status, reason: timezoneCheck.reason },
          ],
        });
      }
    } catch (error) {
      return sendFailure(res, 503, "call_revalidation_unavailable");
    }

    const normalizedBody = {
      ...body,
      number,
      customer_name: customer.name || body.customer_name || null,
      preferred_provider: provider,
      business_id: provider === "speko" ? undefined : (body.agentId ?? body.agent_id),
      script_id: body.scriptId ?? body.script_id,
      script_version: body.scriptVersion ?? body.script_version,
      speko_agent_id: provider === "speko" ? (body.agentId ?? body.agent_id) : undefined,
      speko_agent_version: provider === "speko" ? (body.agentVersion ?? body.agent_version) : undefined,
      purpose: customer.objective || body.objective || body.purpose,
      variables,
      prompt: body.prompt,
      first_message: body.greeting || body.first_message,
      idempotency_key: body.idempotencyKey || body.idempotency_key,
      user_chat_id: body.userChatId || body.user_chat_id,
    };
    req.body = normalizedBody;
    return dispatchOutboundCall(req, res);
  });
}

module.exports = {
  registerCallOptionsRoutes,
  decodeCursor,
  encodeCursor,
  parsePage,
};
