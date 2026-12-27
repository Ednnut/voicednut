"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const { VoiceAgentRuntimeSupervisor } = require("../../services/voiceAgentRuntimeSupervisor");

describe("VoiceAgentRuntimeSupervisor", () => {
  it("opens the circuit at the configured threshold and expires failures outside its window", () => {
    let now = 100000;
    const supervisor = new VoiceAgentRuntimeSupervisor({
      now: () => now,
      getRuntimeConfig: () => ({ circuitBreaker: {
        enabled: true,
        failureThreshold: 2,
        windowMs: 10000,
        cooldownMs: 5000,
      } }),
      logger: { warn() {} },
    });

    supervisor.recordVoiceAgentCircuitEvent("runtime_error", "call-a");
    assert.equal(supervisor.isVoiceAgentCircuitOpen(now), false);
    now += 1000;
    supervisor.recordVoiceAgentCircuitEvent("runtime_error", "call-b");
    assert.equal(supervisor.isVoiceAgentCircuitOpen(now), true);
    assert.equal(supervisor.getVoiceAgentCircuitStatus().recent_failures, 2);

    now += 5000;
    assert.equal(supervisor.isVoiceAgentCircuitOpen(now), false);
    now += 5000;
    assert.equal(supervisor.pruneVoiceAgentCircuitEvents(now), 1);
  });

  it("applies an eligible automatic canary decision and persists its state", async () => {
    let now = 200000;
    const persisted = [];
    const supervisor = new VoiceAgentRuntimeSupervisor({
      now: () => now,
      getRuntimeConfig: () => ({
        enabled: true,
        mode: "hybrid",
        canaryPercent: 10,
        autoCanary: {
          enabled: true,
          minSamples: 1,
          minPercent: 5,
          maxPercent: 50,
          stepUpPercent: 5,
          stepDownPercent: 10,
          maxErrorRate: 0.5,
          maxFallbackRate: 0.5,
          maxNoAudioFallbackRate: 0.5,
          windowMs: 300000,
          cooldownMs: 10000,
        },
      }),
      getDatabase: () => ({
        setSetting: async (_key, value) => persisted.push(JSON.parse(value)),
      }),
      logger: { warn() {}, error() {} },
    });
    supervisor.recordVoiceAgentRuntimeEvent("selected", "call-a");
    supervisor.setState({
      canaryPercentOverride: 5,
      canaryPercentOverrideSource: "auto_canary",
    });

    const decision = await supervisor.evaluateVoiceAgentAutoCanary();

    assert.equal(decision.applied, true);
    assert.equal(supervisor.getState().canaryPercentOverrideSource, "auto_canary");
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].canary_percent_override, supervisor.getState().canaryPercentOverride);
  });
});
