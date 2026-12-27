"use strict";

const {
  VOICE_RUNTIME_CONTROL_SETTING_KEY,
  clampCanaryPercent,
  normalizeVoiceRuntimeMode,
  normalizeVoiceAgentAutoCanaryConfig,
  sanitizePersistedVoiceRuntimeControls,
  buildPersistedVoiceRuntimeControlsPayload,
  pruneVoiceAgentAutoCanaryEvents,
  summarizeVoiceAgentAutoCanaryEvents,
  evaluateVoiceAgentAutoCanaryDecision,
} = require("../core/voiceRuntimeControl");

class VoiceAgentRuntimeSupervisor {
  constructor(options = {}) {
    this.getRuntimeConfig = typeof options.getRuntimeConfig === "function"
      ? options.getRuntimeConfig
      : () => ({});
    this.getCallCanaryState = typeof options.getCallCanaryState === "function"
      ? options.getCallCanaryState
      : () => null;
    this.getDatabase = typeof options.getDatabase === "function"
      ? options.getDatabase
      : () => null;
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.logger = options.logger || console;
    this.circuitEvents = [];
    this.runtimeEvents = [];
    this.state = {
      forcedLegacyUntilMs: 0,
      modeOverride: null,
      canaryPercentOverride: null,
      canaryPercentOverrideSource: null,
      runtimeOverrideUpdatedAtMs: 0,
      autoCanaryCooldownUntilMs: 0,
      autoCanaryLastEvalAtMs: 0,
    };
  }

  getRuntimeConfigSnapshot() {
    const runtimeConfig = this.getRuntimeConfig() || {};
    return { ...runtimeConfig };
  }

  getVoiceAgentCircuitConfig() {
    const cfg = this.getRuntimeConfigSnapshot().circuitBreaker || {};
    return {
      enabled: cfg.enabled !== false,
      failureThreshold: Math.max(1, Number(cfg.failureThreshold) || 3),
      windowMs: Math.max(1000, Number(cfg.windowMs) || 120000),
      cooldownMs: Math.max(5000, Number(cfg.cooldownMs) || 180000),
    };
  }

  isVoiceAgentCircuitOpen(nowMs = this.now()) {
    return Number(this.state.forcedLegacyUntilMs || 0) > Number(nowMs || this.now());
  }

  pruneVoiceAgentCircuitEvents(nowMs = this.now()) {
    const cfg = this.getVoiceAgentCircuitConfig();
    const keepAfter = Number(nowMs || this.now()) - cfg.windowMs;
    while (this.circuitEvents.length > 0 && this.circuitEvents[0].at < keepAfter) {
      this.circuitEvents.shift();
    }
    return this.circuitEvents.length;
  }

  recordVoiceAgentCircuitEvent(kind, callSid, reason = "unknown") {
    const cfg = this.getVoiceAgentCircuitConfig();
    if (!cfg.enabled) return;
    const now = this.now();
    this.circuitEvents.push({
      kind: String(kind || "runtime_error"),
      callSid: String(callSid || "unknown"),
      reason: String(reason || "unknown"),
      at: now,
    });
    const recentFailures = this.pruneVoiceAgentCircuitEvents(now);
    if (recentFailures < cfg.failureThreshold) return;
    const nextUntil = now + cfg.cooldownMs;
    if (nextUntil <= this.state.forcedLegacyUntilMs) return;
    this.state.forcedLegacyUntilMs = nextUntil;
    const payload = {
      type: "voice_agent_circuit_opened",
      timestamp: new Date(now).toISOString(),
      recent_failures: recentFailures,
      failure_threshold: cfg.failureThreshold,
      window_ms: cfg.windowMs,
      cooldown_ms: cfg.cooldownMs,
      forced_legacy_until: new Date(this.state.forcedLegacyUntilMs).toISOString(),
    };
    this.logger.warn?.(JSON.stringify(payload));
    const database = this.getDatabase();
    if (database?.logServiceHealth) {
      Promise.resolve(database.logServiceHealth("voice_agent_runtime", "circuit_opened", payload))
        .catch(() => {});
    }
    void this.persistVoiceRuntimeControlSettings("circuit_opened");
  }

  getEffectiveVoiceAgentRuntimeConfig() {
    const effective = this.getRuntimeConfigSnapshot();
    if (this.state.modeOverride) effective.mode = this.state.modeOverride;
    if (Number.isFinite(this.state.canaryPercentOverride)) {
      effective.canaryPercent = clampCanaryPercent(this.state.canaryPercentOverride, 0);
    }
    return effective;
  }

  getVoiceAgentCircuitStatus() {
    const now = this.now();
    const cfg = this.getVoiceAgentCircuitConfig();
    const recentFailures = this.pruneVoiceAgentCircuitEvents(now);
    const activeUntil = Number(this.state.forcedLegacyUntilMs || 0);
    return {
      enabled: cfg.enabled,
      is_open: activeUntil > now,
      forced_legacy_until_ms: activeUntil || null,
      forced_legacy_until: activeUntil > 0 ? new Date(activeUntil).toISOString() : null,
      recent_failures: recentFailures,
      failure_threshold: cfg.failureThreshold,
      window_ms: cfg.windowMs,
      cooldown_ms: cfg.cooldownMs,
    };
  }

  getVoiceAgentAutoCanaryConfig() {
    return normalizeVoiceAgentAutoCanaryConfig(this.getRuntimeConfigSnapshot().autoCanary || {});
  }

  pruneVoiceAgentRuntimeEvents(nowMs = this.now()) {
    const circuitCfg = this.getVoiceAgentCircuitConfig();
    const autoCfg = this.getVoiceAgentAutoCanaryConfig();
    const keepWindowMs = Math.max(circuitCfg.windowMs, autoCfg.windowMs);
    return pruneVoiceAgentAutoCanaryEvents(
      this.runtimeEvents,
      keepWindowMs,
      Number(nowMs || this.now()),
      4000,
    );
  }

  mapVoiceAgentFallbackKind(reason = "") {
    const normalizedReason = String(reason || "").trim().toLowerCase();
    if (normalizedReason === "voice_agent_dtmf_detected") return "fallback_dtmf";
    if (normalizedReason === "voice_agent_no_audio_timeout") return "fallback_no_audio";
    if (normalizedReason.includes("runtime_error")) return "fallback_runtime";
    return "fallback_other";
  }

  recordVoiceAgentRuntimeEvent(kind, callSid, reason = "unknown") {
    const now = this.now();
    this.runtimeEvents.push({
      kind: String(kind || "unknown"),
      callSid: String(callSid || "unknown"),
      reason: String(reason || "unknown"),
      at: now,
    });
    this.pruneVoiceAgentRuntimeEvents(now);
  }

  getCallCanaryQualitySignal(windowMs = 300000, nowMs = this.now()) {
    const state = this.getCallCanaryState() || {};
    const result = state.last_result || null;
    if (!result || result.skipped === true) {
      return {
        available: false,
        active: false,
        reason: "missing_result",
        checked: 0,
        blocked: 0,
        warned: 0,
        adjusted: 0,
        blocked_rate: 0,
        warned_rate: 0,
        adjusted_rate: 0,
        low_score_rate: 0,
        avg_score: null,
        run_age_ms: null,
        run_at: null,
      };
    }

    const quality = result?.quality && typeof result.quality === "object" ? result.quality : {};
    const checked = Math.max(0, Number(quality.checked) || 0);
    const blocked = Math.max(0, Number(quality.blocked) || 0);
    const warned = Math.max(0, Number(quality.warned) || 0);
    const adjusted = Math.max(0, Number(quality.adjusted) || 0);
    const runAtRaw = result?.at || state.last_run_at || null;
    const runAtMs = runAtRaw ? new Date(runAtRaw).getTime() : 0;
    const runAgeMs = Number.isFinite(runAtMs) && runAtMs > 0 ? Math.max(0, nowMs - runAtMs) : null;

    let scored = 0;
    let totalScore = 0;
    let lowScoreCount = 0;
    const attempts = Array.isArray(result?.attempts) ? result.attempts : [];
    for (const attempt of attempts) {
      const score = Number(attempt?.quality?.score);
      if (!Number.isFinite(score)) continue;
      scored += 1;
      totalScore += score;
      if (score < 70) lowScoreCount += 1;
    }

    const blockedRate = checked > 0 ? blocked / checked : 0;
    const warnedRate = checked > 0 ? warned / checked : 0;
    const adjustedRate = checked > 0 ? adjusted / checked : 0;
    const lowScoreRate = scored > 0 ? lowScoreCount / scored : 0;
    const avgScore = scored > 0 ? totalScore / scored : null;
    const staleAfterMs = Math.max(120000, Number(windowMs) || 300000) * 2;
    const stale = runAgeMs === null || (Number.isFinite(runAgeMs) && runAgeMs > staleAfterMs);
    const active = checked > 0 && stale !== true;

    return {
      available: true,
      active,
      stale,
      checked,
      blocked,
      warned,
      adjusted,
      blocked_rate: blockedRate,
      warned_rate: warnedRate,
      adjusted_rate: adjustedRate,
      low_score_rate: lowScoreRate,
      avg_score: avgScore,
      run_age_ms: runAgeMs,
      run_at: runAtRaw || null,
    };
  }

  assessCallCanaryQualityBreach(signal = {}) {
    if (!signal || signal.active !== true) return { breach: false, reason: "no_active_quality_signal" };
    const checked = Math.max(0, Number(signal.checked) || 0);
    const blocked = Math.max(0, Number(signal.blocked) || 0);
    const blockedRate = Number.isFinite(Number(signal.blocked_rate)) ? Number(signal.blocked_rate) : 0;
    const lowScoreRate = Number.isFinite(Number(signal.low_score_rate)) ? Number(signal.low_score_rate) : 0;
    const avgScore = Number(signal.avg_score);
    if (blocked > 0 || (checked >= 2 && blockedRate >= 0.34)) {
      return { breach: true, reason: "call_canary_quality_blocked" };
    }
    if (checked >= 2 && lowScoreRate >= 0.5) {
      return { breach: true, reason: "call_canary_quality_low_score_rate" };
    }
    if (checked >= 2 && Number.isFinite(avgScore) && avgScore < 70) {
      return { breach: true, reason: "call_canary_quality_avg_score_low" };
    }
    return { breach: false, reason: "quality_within_threshold" };
  }

  getVoiceAgentAutoCanaryStatus() {
    const cfg = this.getVoiceAgentAutoCanaryConfig();
    const now = this.now();
    this.pruneVoiceAgentRuntimeEvents(now);
    const summary = summarizeVoiceAgentAutoCanaryEvents(
      this.runtimeEvents,
      cfg.windowMs,
      now,
      this.state.autoCanaryLastEvalAtMs,
    );
    const canaryQuality = this.getCallCanaryQualitySignal(cfg.windowMs, now);
    const qualityAssessment = this.assessCallCanaryQualityBreach(canaryQuality);
    return {
      enabled: cfg.enabled === true,
      interval_ms: cfg.intervalMs,
      window_ms: cfg.windowMs,
      cooldown_ms: cfg.cooldownMs,
      min_samples: cfg.minSamples,
      min_percent: cfg.minPercent,
      max_percent: cfg.maxPercent,
      step_up_percent: cfg.stepUpPercent,
      step_down_percent: cfg.stepDownPercent,
      max_error_rate: cfg.maxErrorRate,
      max_fallback_rate: cfg.maxFallbackRate,
      max_no_audio_fallback_rate: cfg.maxNoAudioFallbackRate,
      fail_closed_on_breach: cfg.failClosedOnBreach !== false,
      cooldown_until_ms: this.state.autoCanaryCooldownUntilMs > now ? this.state.autoCanaryCooldownUntilMs : 0,
      cooldown_until: this.state.autoCanaryCooldownUntilMs > now
        ? new Date(this.state.autoCanaryCooldownUntilMs).toISOString()
        : null,
      last_eval_at: this.state.autoCanaryLastEvalAtMs > 0
        ? new Date(this.state.autoCanaryLastEvalAtMs).toISOString()
        : null,
      summary,
      call_canary_quality: {
        ...canaryQuality,
        breach: qualityAssessment.breach,
        breach_reason: qualityAssessment.reason,
      },
    };
  }

  getVoiceRuntimeAdminStatus() {
    const runtimeConfig = this.getRuntimeConfigSnapshot();
    const effectiveRuntimeConfig = this.getEffectiveVoiceAgentRuntimeConfig();
    return {
      enabled: effectiveRuntimeConfig.enabled === true,
      configured_mode: normalizeVoiceRuntimeMode(runtimeConfig.mode),
      effective_mode: normalizeVoiceRuntimeMode(effectiveRuntimeConfig.mode),
      mode_override: this.state.modeOverride,
      configured_canary_percent: clampCanaryPercent(runtimeConfig.canaryPercent, 0),
      effective_canary_percent: clampCanaryPercent(effectiveRuntimeConfig.canaryPercent, 0),
      canary_percent_override: Number.isFinite(this.state.canaryPercentOverride)
        ? clampCanaryPercent(this.state.canaryPercentOverride, 0)
        : null,
      canary_percent_override_source: Number.isFinite(this.state.canaryPercentOverride) && this.state.canaryPercentOverrideSource
        ? this.state.canaryPercentOverrideSource
        : null,
      canary_seed: String(effectiveRuntimeConfig.canarySeed || "voice_agent").trim() || "voice_agent",
      managed_think_only: effectiveRuntimeConfig.managedThinkOnly !== false,
      override_updated_at: this.state.runtimeOverrideUpdatedAtMs > 0
        ? new Date(this.state.runtimeOverrideUpdatedAtMs).toISOString()
        : null,
      circuit: this.getVoiceAgentCircuitStatus(),
      auto_canary: this.getVoiceAgentAutoCanaryStatus(),
    };
  }

  async loadVoiceRuntimeControlSettings() {
    this.setState({
      modeOverride: null,
      canaryPercentOverride: null,
      canaryPercentOverrideSource: null,
      autoCanaryCooldownUntilMs: 0,
      autoCanaryLastEvalAtMs: 0,
      forcedLegacyUntilMs: 0,
      runtimeOverrideUpdatedAtMs: 0,
    });
    const database = this.getDatabase();
    if (!database?.getSetting) return this.getVoiceRuntimeAdminStatus();
    try {
      const raw = await database.getSetting(VOICE_RUNTIME_CONTROL_SETTING_KEY);
      if (!raw) return this.getVoiceRuntimeAdminStatus();
      const controls = sanitizePersistedVoiceRuntimeControls(JSON.parse(raw), this.now());
      this.setState({
        modeOverride: controls.modeOverride,
        canaryPercentOverride: controls.canaryPercentOverride,
        canaryPercentOverrideSource: controls.canaryPercentOverrideSource || null,
        forcedLegacyUntilMs: controls.forcedLegacyUntilMs,
        autoCanaryCooldownUntilMs: controls.autoCanaryCooldownUntilMs,
        autoCanaryLastEvalAtMs: controls.autoCanaryLastEvalAtMs,
        runtimeOverrideUpdatedAtMs: controls.updatedAt ? new Date(controls.updatedAt).getTime() : 0,
      });
    } catch (error) {
      this.logger.error?.("Failed to load voice runtime control settings:", error);
    }
    return this.getVoiceRuntimeAdminStatus();
  }

  async persistVoiceRuntimeControlSettings(source = "runtime_update") {
    const database = this.getDatabase();
    if (!database?.setSetting) return;
    try {
      const payload = buildPersistedVoiceRuntimeControlsPayload(this.state, this.now());
      payload.source = String(source || "runtime_update");
      await database.setSetting(VOICE_RUNTIME_CONTROL_SETTING_KEY, JSON.stringify(payload));
    } catch (error) {
      this.logger.error?.("Failed to persist voice runtime control settings:", error);
    }
  }

  async evaluateVoiceAgentAutoCanary(options = {}) {
    const now = this.now();
    const runtimeCfg = this.getRuntimeConfigSnapshot();
    const autoCfg = this.getVoiceAgentAutoCanaryConfig();
    if (!autoCfg.enabled) {
      this.state.autoCanaryLastEvalAtMs = now;
      return { applied: false, reason: "disabled" };
    }

    this.pruneVoiceAgentRuntimeEvents(now);
    const summary = summarizeVoiceAgentAutoCanaryEvents(
      this.runtimeEvents,
      autoCfg.windowMs,
      now,
      this.state.autoCanaryLastEvalAtMs,
    );
    const qualitySummary = this.getCallCanaryQualitySignal(autoCfg.windowMs, now);
    const qualityAssessment = this.assessCallCanaryQualityBreach(qualitySummary);
    const effectiveMode = normalizeVoiceRuntimeMode(this.state.modeOverride || runtimeCfg.mode);
    const manualCanaryOverrideActive = Number.isFinite(this.state.canaryPercentOverride) &&
      this.state.canaryPercentOverrideSource !== "auto_canary";
    const currentCanaryPercent = Number.isFinite(this.state.canaryPercentOverride)
      ? clampCanaryPercent(this.state.canaryPercentOverride, 0)
      : clampCanaryPercent(runtimeCfg.canaryPercent, 0);
    const decision = evaluateVoiceAgentAutoCanaryDecision({
      config: autoCfg,
      mode: effectiveMode,
      manualCanaryOverride: manualCanaryOverrideActive,
      currentCanaryPercent,
      configuredCanaryPercent: clampCanaryPercent(runtimeCfg.canaryPercent, 0),
      summary,
      qualityBreach: qualityAssessment.breach,
      qualityBreachReason: qualityAssessment.reason,
      qualitySummary,
      circuitOpen: this.isVoiceAgentCircuitOpen(now),
      cooldownUntilMs: this.state.autoCanaryCooldownUntilMs,
      nowMs: now,
    });
    this.state.autoCanaryLastEvalAtMs = now;

    if (decision.action !== "set_canary") {
      if (decision.reason === "manual_override_active") {
        this.state.autoCanaryCooldownUntilMs = Math.max(
          this.state.autoCanaryCooldownUntilMs,
          now + autoCfg.cooldownMs,
        );
      }
      return { applied: false, ...decision };
    }

    const nextCanaryPercent = clampCanaryPercent(decision.nextCanaryPercent, 0);
    const nextCooldownUntilMs = Number.isFinite(Number(decision.nextCooldownUntilMs))
      ? Math.max(0, Math.floor(Number(decision.nextCooldownUntilMs)))
      : 0;
    const changedCanary = !Number.isFinite(this.state.canaryPercentOverride) ||
      clampCanaryPercent(this.state.canaryPercentOverride, 0) !== nextCanaryPercent ||
      this.state.canaryPercentOverrideSource !== "auto_canary";
    const changedCooldown = nextCooldownUntilMs > 0 &&
      nextCooldownUntilMs !== this.state.autoCanaryCooldownUntilMs;
    if (!changedCanary && !changedCooldown) return { applied: false, ...decision };

    this.state.canaryPercentOverride = nextCanaryPercent;
    this.state.canaryPercentOverrideSource = "auto_canary";
    this.state.runtimeOverrideUpdatedAtMs = now;
    if (nextCooldownUntilMs > 0) this.state.autoCanaryCooldownUntilMs = nextCooldownUntilMs;

    const payload = {
      type: "voice_agent_auto_canary_update",
      reason: decision.reason,
      source: String(options.source || "interval"),
      now: new Date(now).toISOString(),
      current_canary_percent: currentCanaryPercent,
      next_canary_percent: nextCanaryPercent,
      configured_canary_percent: clampCanaryPercent(runtimeCfg.canaryPercent, 0),
      cooldown_until: this.state.autoCanaryCooldownUntilMs > 0
        ? new Date(this.state.autoCanaryCooldownUntilMs).toISOString()
        : null,
      summary: { ...summary, call_canary_quality: qualitySummary },
    };
    this.logger.warn?.(JSON.stringify(payload));
    const database = this.getDatabase();
    if (database?.logServiceHealth) {
      Promise.resolve(database.logServiceHealth("voice_agent_runtime", "auto_canary_update", payload))
        .catch(() => {});
    }
    await this.persistVoiceRuntimeControlSettings(`auto_canary_${String(decision.reason || "update")}`);
    return { applied: true, ...decision, summary };
  }

  getState() {
    return { ...this.state };
  }

  setState(state = {}) {
    for (const key of Object.keys(this.state)) {
      if (Object.prototype.hasOwnProperty.call(state, key)) this.state[key] = state[key];
    }
    return this.getState();
  }

  resetEvents() {
    this.circuitEvents.length = 0;
    this.runtimeEvents.length = 0;
  }
}

module.exports = { VoiceAgentRuntimeSupervisor };
