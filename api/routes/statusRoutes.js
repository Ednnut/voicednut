function createGetCallStatusHandler(ctx = {}) {
  const {
    isSafeId,
    normalizeCallRecordForApi,
    buildDigitSummary,
    webhookService,
  } = ctx;

  return async function handleGetCallStatus(req, res) {
    try {
      const db =
        typeof ctx.getDb === "function"
          ? ctx.getDb()
          : ctx.db;
      const { callSid } = req.params;
      if (!isSafeId(callSid, { max: 128 })) {
        return res.status(400).json({ error: "Invalid call identifier" });
      }
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return res.status(404).json({ error: "Call not found" });
      }
      const normalizedCall = normalizeCallRecordForApi(call);
      if (!normalizedCall.digit_summary) {
        const digitEvents = await db.getCallDigits(callSid).catch(() => []);
        const digitSummary = buildDigitSummary(digitEvents);
        normalizedCall.digit_summary = digitSummary.summary;
        normalizedCall.digit_count = digitSummary.count;
      }

      const recentStates = await db.getCallStates(callSid, { limit: 15 });

      const notificationStatus = await new Promise((resolve, reject) => {
        db.db.all(
          `SELECT notification_type, status, created_at, sent_at, delivery_time_ms, error_message 
           FROM webhook_notifications 
           WHERE call_sid = ? 
           ORDER BY created_at DESC`,
          [callSid],
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
          },
        );
      });

      let timingMetrics = {};
      if (normalizedCall.created_at) {
        const now = new Date();
        const created = new Date(normalizedCall.created_at);
        timingMetrics.total_elapsed = Math.round((now - created) / 1000);

        if (normalizedCall.started_at) {
          const started = new Date(normalizedCall.started_at);
          timingMetrics.time_to_answer = Math.round((started - created) / 1000);
        }

        if (normalizedCall.ended_at) {
          const ended = new Date(normalizedCall.ended_at);
          timingMetrics.call_duration =
            normalizedCall.duration ||
            Math.round(
              (ended -
                new Date(
                  normalizedCall.started_at || normalizedCall.created_at,
                )) /
                1000,
            );
        }

        if (normalizedCall.ring_duration) {
          timingMetrics.ring_duration = normalizedCall.ring_duration;
        }
      }

      return res.json({
        call: {
          ...normalizedCall,
          timing_metrics: timingMetrics,
        },
        recent_states: recentStates,
        live_console:
          webhookService &&
          typeof webhookService.getLiveConsoleSnapshot === "function"
            ? webhookService.getLiveConsoleSnapshot(callSid)
            : null,
        notification_status: notificationStatus,
        webhook_service_status: webhookService.getCallStatusStats(),
        enhanced_tracking: true,
      });
    } catch (error) {
      console.error("Error fetching enhanced call status:", error);
      return res.status(500).json({ error: "Failed to fetch call status" });
    }
  };
}

function createSystemStatusHandler(ctx = {}) {
  const {
    getProviderReadiness,
    appVersion,
    getCurrentProvider,
    getCurrentSmsProvider,
    getCurrentEmailProvider,
    callConfigurations,
    getProviderCompatibilityReport,
    getCallCanaryState,
    getCallCatalogCacheStatus,
    getTelemetryStatus,
  } = ctx;

  return async function handleSystemStatus(req, res) {
    try {
      const readiness = getProviderReadiness();
      return res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        version: appVersion,
        active_provider: {
          call: getCurrentProvider(),
          sms: getCurrentSmsProvider(),
          email: getCurrentEmailProvider(),
        },
        providers: readiness,
        provider_compatibility:
          typeof getProviderCompatibilityReport === "function"
            ? getProviderCompatibilityReport()
            : null,
        active_calls: callConfigurations.size,
        call_canary:
          typeof getCallCanaryState === "function"
            ? getCallCanaryState()
            : null,
        call_catalog_cache:
          typeof getCallCatalogCacheStatus === "function"
            ? getCallCatalogCacheStatus()
            : null,
        telemetry:
          typeof getTelemetryStatus === "function"
            ? getTelemetryStatus()
            : null,
      });
    } catch (error) {
      return res.status(500).json({
        status: "error",
        timestamp: new Date().toISOString(),
        error: "Failed to compute status",
      });
    }
  };
}

function createProviderCompatibilityHandler(ctx = {}) {
  const { getProviderCompatibilityReport } = ctx;
  return async function handleProviderCompatibility(_req, res) {
    try {
      if (typeof getProviderCompatibilityReport !== "function") {
        return res.status(503).json({
          success: false,
          error: "Provider compatibility report is unavailable",
        });
      }
      return res.json({
        success: true,
        timestamp: new Date().toISOString(),
        compatibility: getProviderCompatibilityReport(),
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: "Failed to compute provider compatibility report",
      });
    }
  };
}

function createApiMetaHandler(ctx = {}) {
  const apiVersion = String(ctx.appVersion || "unknown");
  return function handleApiMeta(_req, res) {
    res.set("Cache-Control", "no-store");
    return res.json({
      success: true,
      contract_version: "1.0.0",
      api_version: apiVersion,
      capabilities: [
        "health",
        "readiness",
        "provider_status",
        "outbound_call",
        "call_timeline",
        "call_options",
        "provider_catalog",
        "operator_preferences",
        "telemetry",
        "slo_metrics",
      ],
    });
  };
}

function isSqliteCorruptionError(error) {
  const code = String(error?.code || "").toUpperCase();
  const message = String(error?.message || "").toLowerCase();
  if (code === "SQLITE_CORRUPT" || code === "SQLITE_NOTADB") {
    return true;
  }
  return (
    message.includes("database disk image is malformed") ||
    message.includes("file is not a database")
  );
}

function buildDegradedHealthPayload(error, options = {}) {
  const timestamp = options.timestamp || new Date().toISOString();
  const dbCorrupt = isSqliteCorruptionError(error);
  const message = String(error?.message || "health_check_failed");
  return {
    status: dbCorrupt ? "degraded" : "unhealthy",
    timestamp,
    enhanced_features: true,
    error: message,
    code: dbCorrupt ? "database_corrupt" : "health_check_failed",
    services: {
      database: {
        connected: false,
        error: message,
      },
      webhook_service: {
        status: "error",
        reason: dbCorrupt
          ? "Database corruption detected"
          : "Database connection failed",
      },
    },
  };
}

function createSloHandler(ctx = {}) {
  return async function handleSlo(req, res) {
    const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
    if (!db) return res.status(503).json({ success: false, error: "slo_metrics_unavailable" });
    const hoursRaw = Number(req.query?.hours);
    const hours = Number.isFinite(hoursRaw) ? Math.max(1, Math.min(720, Math.floor(hoursRaw))) : 24;
    try {
      const [callQuality, webhookAck, callJobs, notifications] = await Promise.all([
        typeof db.getCallQualityMetricsSummary === "function"
          ? db.getCallQualityMetricsSummary(hours).catch(() => null)
          : null,
        typeof db.getWebhookAckMetricsSummary === "function"
          ? db.getWebhookAckMetricsSummary(hours).catch(() => null)
          : null,
        typeof db.getCallJobStatusSummary === "function"
          ? db.getCallJobStatusSummary().catch(() => null)
          : null,
        typeof db.getWebhookNotificationStatusSummary === "function"
          ? db.getWebhookNotificationStatusSummary().catch(() => null)
          : null,
      ]);
      return res.json({
        success: true,
        timestamp: new Date().toISOString(),
        hours,
        metrics: {
          call_quality: callQuality,
          webhook_ack: webhookAck,
          call_jobs: callJobs,
          notification_outbox: notifications,
        },
      });
    } catch (error) {
      console.error("SLO metrics lookup failed:", { code: error?.code || "slo_metrics_lookup_failed" });
      return res.status(500).json({ success: false, error: "slo_metrics_lookup_failed" });
    }
  };
}

function createHealthHandler(ctx = {}) {
  const {
    config,
    verifyHmacSignature,
    hasAdminToken,
    webhookService,
    refreshInboundDefaultScript,
    getInboundHealthContext,
    supportedProviders,
    providerHealth,
    getProviderReadiness,
    isProviderDegraded,
    getProviderHealthScore,
    pruneExpiredKeypadProviderOverrides,
    keypadProviderOverrides,
    callConfigurations,
    functionEngine,
    callFunctionSystems,
    getCallCanaryState,
  } = ctx;

  return async function handleHealth(req, res) {
    const timestamp = new Date().toISOString();
    const isReadinessProbe = req.path === "/ready";
    if (isReadinessProbe) {
      res.set("Cache-Control", "no-store");
    }
    try {
      const db =
        typeof ctx.getDb === "function"
          ? ctx.getDb()
          : ctx.db;
      if (!isReadinessProbe) {
        if (!db) {
          return res.json({
            status: "degraded",
            timestamp,
            public: true,
            readiness: "degraded",
            enhanced_features: true,
            services: {
              database: {
                connected: false,
                error: "Database unavailable",
              },
            },
          });
        }
        try {
          await db.healthCheck();
          return res.json({
            status: "healthy",
            timestamp,
            public: true,
            readiness: "ready",
          });
        } catch (error) {
          const payload = buildDegradedHealthPayload(error, { timestamp });
          if (isSqliteCorruptionError(error)) {
            console.error(
              "Public health check detected database corruption:",
              error?.message || error,
            );
          } else {
            console.error("Public health check error:", error);
          }
          return res.json({
            ...payload,
            public: true,
            readiness: "degraded",
          });
        }
      }

      const hmacSecret = config.apiAuth?.hmacSecret;
      const hmacOk = hmacSecret ? verifyHmacSignature(req).ok : false;
      const adminOk = hasAdminToken(req);
      if (!hmacOk && !adminOk) {
        return res.status(401).json({
          status: "unauthorized",
          timestamp,
          error: "Unauthorized",
        });
      }
      if (!db) {
        return res.status(503).json({
          status: "unhealthy",
          timestamp,
          enhanced_features: true,
          error: "Database unavailable",
        });
      }

      const calls = await db.getCallsWithTranscripts(1);
      const callJobSummary =
        typeof db.getCallJobStatusSummary === "function"
          ? await db.getCallJobStatusSummary().catch(() => null)
          : null;
      const notificationQueue =
        typeof db.getWebhookNotificationStatusSummary === "function"
          ? await db.getWebhookNotificationStatusSummary()
          : null;
      const webhookHealth = await webhookService.healthCheck();
      const callStats = webhookService.getCallStatusStats();
      const notificationWorker =
        typeof webhookService.getNotificationWorkerStatus === "function"
          ? webhookService.getNotificationWorkerStatus()
          : null;
      const spekoReconciler =
        typeof ctx.getSpekoCallReconcilerStatus === "function"
          ? ctx.getSpekoCallReconcilerStatus()
          : null;
      const readinessIssues = [];
      if (isReadinessProbe && notificationWorker?.enabled) {
        const lastHeartbeatAt = Math.max(
          Date.parse(notificationWorker.last_started_at || "") || 0,
          Date.parse(notificationWorker.last_completed_at || "") || 0,
        );
        const staleThresholdMs = Math.max(
          60000,
          (Number(notificationWorker.interval_ms) || 3000) * 10,
        );
        if (
          !notificationWorker.scheduled ||
          lastHeartbeatAt === 0 ||
          Date.now() - lastHeartbeatAt > staleThresholdMs ||
          Boolean(notificationWorker.last_error_code)
        ) {
          readinessIssues.push("notification_worker_unavailable");
        }
      }
      if (isReadinessProbe && spekoReconciler?.enabled) {
        const lastHeartbeatAt = Math.max(
          Date.parse(spekoReconciler.last_started_at || "") || 0,
          Date.parse(spekoReconciler.last_completed_at || "") || 0,
        );
        const staleThresholdMs = Math.max(300000, (Number(spekoReconciler.interval_ms) || 120000) * 3);
        if (
          !spekoReconciler.scheduled ||
          lastHeartbeatAt === 0 ||
          (!spekoReconciler.running && Date.now() - lastHeartbeatAt > staleThresholdMs) ||
          Boolean(spekoReconciler.last_error_code)
        ) {
          readinessIssues.push("speko_reconciler_unavailable");
        }
      }
      if (isReadinessProbe && config.speko?.enabled === true && !spekoReconciler) {
        readinessIssues.push("speko_reconciler_status_unavailable");
      }
      const notificationMetrics = await db.getNotificationAnalytics(1);
      await refreshInboundDefaultScript();
      const { inboundDefaultSummary, inboundEnvSummary } =
        getInboundHealthContext();
      const providerHealthSummary = supportedProviders.reduce((acc, provider) => {
        const health = providerHealth.get(provider) || {};
        acc[provider] = {
          configured: Boolean(getProviderReadiness()[provider]),
          degraded: isProviderDegraded(provider),
          circuit_state: health.circuitState || "closed",
          health_score:
            typeof getProviderHealthScore === "function"
              ? getProviderHealthScore(provider)
              : Number.isFinite(Number(health.score))
                ? Number(health.score)
                : null,
          consecutive_errors: Number(health.consecutiveErrors) || 0,
          consecutive_successes: Number(health.consecutiveSuccesses) || 0,
          last_error_at: health.lastErrorAt || null,
          last_success_at: health.lastSuccessAt || null,
        };
        return acc;
      }, {});
      pruneExpiredKeypadProviderOverrides();
      const keypadOverrideSummary = [...keypadProviderOverrides.entries()].map(
        ([scopeKey, override]) => ({
          scope_key: scopeKey,
          provider: override?.provider || null,
          expires_at: override?.expiresAt
            ? new Date(override.expiresAt).toISOString()
            : null,
        }),
      );

      const recentHealthLogs = await new Promise((resolve, reject) => {
        db.db.all(
          `
          SELECT service_name, status, COUNT(*) as count
          FROM service_health_logs 
          WHERE timestamp >= datetime('now', '-1 hour')
          GROUP BY service_name, status
          ORDER BY service_name
        `,
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
          },
        );
      });

      return res.status(isReadinessProbe && readinessIssues.length ? 503 : 200).json({
        status: readinessIssues.length ? "degraded" : "healthy",
        timestamp,
        readiness: readinessIssues.length ? "degraded" : "ready",
        readiness_issues: readinessIssues,
        enhanced_features: true,
        services: {
          database: {
            connected: true,
            recent_calls: calls.length,
          },
          webhook_service: webhookHealth,
          call_tracking: callStats,
          call_jobs: callJobSummary,
          notification_worker: notificationWorker,
          notification_queue: notificationQueue,
          speko_reconciler: spekoReconciler,
          notification_system: {
            total_today: notificationMetrics.total_notifications,
            success_rate: notificationMetrics.overall_success_rate + "%",
            avg_delivery_time:
              notificationMetrics.breakdown.length > 0
                ? notificationMetrics.breakdown[0].avg_delivery_time + "ms"
                : "N/A",
          },
          provider_failover: providerHealthSummary,
          keypad_guard: {
            enabled: config.keypadGuard?.enabled === true,
            active_overrides: keypadOverrideSummary.length,
            overrides: keypadOverrideSummary,
          },
        },
        active_calls: callConfigurations.size,
        adaptation_engine: {
          available_scripts: functionEngine
            ? functionEngine.getBusinessAnalysis().availableTemplates.length
            : 0,
          active_function_systems: callFunctionSystems.size,
        },
        call_canary:
          typeof getCallCanaryState === "function"
            ? getCallCanaryState()
            : null,
        inbound_defaults: inboundDefaultSummary,
        inbound_env_defaults: inboundEnvSummary,
        system_health: recentHealthLogs,
      });
    } catch (error) {
      console.error("Enhanced health check error:", error);
      const payload = buildDegradedHealthPayload(error, { timestamp });
      return res.status(503).json(payload);
    }
  };
}

function parseWindowMinutes(rawValue, fallback = 60) {
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed)) return Math.max(1, Math.min(1440, Number(fallback) || 60));
  return Math.max(1, Math.min(1440, parsed));
}

function createGptObservabilityHandler(ctx = {}) {
  const { config, verifyHmacSignature, hasAdminToken } = ctx;

  return async function handleGptObservability(req, res) {
    try {
      const db =
        typeof ctx.getDb === "function"
          ? ctx.getDb()
          : ctx.db;
      if (!db) {
        return res.status(500).json({
          success: false,
          error: "Database unavailable",
        });
      }

      const hmacSecret = config.apiAuth?.hmacSecret;
      const hmacOk = hmacSecret ? verifyHmacSignature(req).ok : false;
      const adminOk = hasAdminToken(req);
      if (!hmacOk && !adminOk) {
        return res.status(401).json({
          success: false,
          error: "Unauthorized",
        });
      }

      const requestedWindow = parseWindowMinutes(
        req.query?.window_minutes,
        config.openRouter?.alerting?.windowMinutes || 60,
      );
      const summary = await db.getGptObservabilitySummary(requestedWindow);
      const thresholds = {
        tool_failure_rate:
          Number(config.openRouter?.alerting?.toolFailureRate) ||
          Number(config.openRouter?.slo?.toolFailureRate) ||
          0.35,
        circuit_open_count:
          Number(config.openRouter?.alerting?.circuitOpenCount) || 2,
        slo_degraded_count:
          Number(config.openRouter?.alerting?.sloDegradedCount) || 1,
      };
      const alerts = [];
      const failureRate = Number(summary?.tool_execution?.failure_rate) || 0;
      const circuitOpenCount = Number(summary?.circuits?.open) || 0;
      const sloDegradedCount = Number(summary?.slo?.degraded) || 0;

      if (failureRate > thresholds.tool_failure_rate) {
        alerts.push({
          code: "tool_failure_rate_high",
          severity: "high",
          current: failureRate,
          threshold: thresholds.tool_failure_rate,
        });
      }
      if (circuitOpenCount >= thresholds.circuit_open_count) {
        alerts.push({
          code: "circuit_open_events_high",
          severity: "high",
          current: circuitOpenCount,
          threshold: thresholds.circuit_open_count,
        });
      }
      if (sloDegradedCount >= thresholds.slo_degraded_count) {
        alerts.push({
          code: "slo_degraded_events",
          severity: "medium",
          current: sloDegradedCount,
          threshold: thresholds.slo_degraded_count,
        });
      }

      return res.json({
        success: true,
        timestamp: new Date().toISOString(),
        window_minutes: requestedWindow,
        thresholds,
        alerts,
        summary,
      });
    } catch (error) {
      console.error("Error fetching GPT observability summary:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch GPT observability summary",
      });
    }
  };
}

function registerStatusRoutes(app, ctx = {}) {
  const requireOutboundAuthorization =
    typeof ctx.requireOutboundAuthorization === "function"
      ? ctx.requireOutboundAuthorization
      : (_req, _res, next) => next();
  const handleGetCallStatus = createGetCallStatusHandler(ctx);
  const handleSystemStatus = createSystemStatusHandler(ctx);
  const handleProviderCompatibility = createProviderCompatibilityHandler(ctx);
  const handleHealth = createHealthHandler(ctx);
  const handleGptObservability = createGptObservabilityHandler(ctx);
  const handleSlo = createSloHandler(ctx);
  const handleApiMeta = createApiMetaHandler(ctx);

  app.get("/api/calls/:callSid/status", requireOutboundAuthorization, handleGetCallStatus);
  app.get("/api/observability/gpt", requireOutboundAuthorization, handleGptObservability);
  app.get("/status/provider-compat", requireOutboundAuthorization, handleProviderCompatibility);
  app.get("/ready", handleHealth);
  app.get("/status", handleSystemStatus);
  app.get("/health", handleHealth);
  app.get("/api/v1/meta", requireOutboundAuthorization, handleApiMeta);
  app.get("/api/v1/observability/slo", requireOutboundAuthorization, handleSlo);
}

module.exports = {
  registerStatusRoutes,
  __testables: {
    createHealthHandler,
    createApiMetaHandler,
    createSloHandler,
  },
};
