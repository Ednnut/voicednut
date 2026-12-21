const assert = require("node:assert/strict");

const {
  evaluatePostCallQuality,
  normalizePostCallQaConfig,
  resolveCallProfile,
  runPostCallQaEvaluation,
} = require("../../evaluation/postCallQaService");

const SCORABLE_TRANSCRIPT = [
  { speaker: "user", message: "I need help with a tax notice. What happens next?" },
  { speaker: "ai", message: "I understand. I can review the notice details and confirm the next step." },
  { speaker: "user", message: "Can you send me the checklist?" },
  { speaker: "ai", message: "Yes, please confirm the best delivery method and I will note a follow up." },
  { speaker: "user", message: "Email is fine." },
  { speaker: "ai", message: "Thank you. The case is scheduled for review. Have a good day." },
];

describe("postCallQaService", () => {
  it("resolves the new domain profiles from direct and nested aliases", () => {
    assert.equal(resolveCallProfile({ flow_type: "tax-support-service" }), "tax_support");

    assert.equal(
      resolveCallProfile({
        business_context: JSON.stringify({ profile: "fraud-review-support" }),
      }),
      "fraud_review",
    );

    assert.equal(
      resolveCallProfile({
        ai_analysis: JSON.stringify({
          adaptation: {
            businessContext: {
              conversation_profile: "identity-verification-plus",
            },
          },
        }),
      }),
      "identity_verification_plus",
    );
  });

  it("normalizes threshold aliases for the new domain profiles", () => {
    const config = normalizePostCallQaConfig({
      profileThresholds: {
        "tax-support-service": 81,
        fraud_review_support: 90,
        "identity-verification-plus": 88,
      },
    });

    assert.equal(config.profileThresholds.tax_support, 81);
    assert.equal(config.profileThresholds.fraud_review, 90);
    assert.equal(config.profileThresholds.identity_verification_plus, 88);
  });

  it("uses the new domain profile threshold during quality evaluation", () => {
    const report = evaluatePostCallQuality({
      callSid: "CA_test_tax_resolution",
      call: {
        business_context: JSON.stringify({
          profile: "tax-resolution-service",
        }),
      },
      transcripts: SCORABLE_TRANSCRIPT,
      config: {
        enabled: true,
        shadowMode: true,
        minTurns: 4,
      },
    });

    assert.equal(report.status, "scored");
    assert.equal(report.profile, "tax_resolution");
    assert.equal(report.metrics.threshold_score, 78);
    assert.equal(typeof report.score, "number");
  });

  it("persists tenant and exact customer-agent revision attribution with QA results", async () => {
    let savedReport = null;
    let startedRun = null;
    let completedRun = null;
    const result = await runPostCallQaEvaluation({
      callSid: "call_qa_customer_revision",
      call: {
        organization_id: "workspace-a",
        customer_agent_id: "agent-a",
        customer_agent_version_id: "revision-a2",
      },
      transcripts: SCORABLE_TRANSCRIPT,
      durationSeconds: 48,
      force: true,
      db: {
        async startCallQualityEvaluationRun(run) {
          startedRun = run;
          return { ok: true, changes: 1 };
        },
        async completeCallQualityEvaluationRun(id, report) {
          completedRun = { id, report };
          return { ok: true, changes: 1 };
        },
        async upsertCallQualityReport(report) {
          savedReport = report;
          return { ok: true };
        },
      },
    });

    assert.equal(result.persisted, true);
    assert.equal(result.evaluation_id, startedRun.id);
    assert.equal(startedRun.organization_id, "workspace-a");
    assert.equal(startedRun.agent_revision_id, "revision-a2");
    assert.equal(completedRun.id, startedRun.id);
    assert.equal(completedRun.report.status, "scored");
    assert.deepEqual(savedReport.metrics.agent_attribution, {
      organization_id: "workspace-a",
      agent_id: "agent-a",
      agent_revision_id: "revision-a2",
    });
  });

  it("records an explicit skipped lifecycle result when the QA kill switch blocks evaluation", async () => {
    let completed = null;
    const result = await runPostCallQaEvaluation({
      callSid: "call_qa_kill_switch",
      call: { organization_id: "workspace-a", customer_agent_id: "agent-a" },
      config: { enabled: true, killSwitch: true },
      db: {
        async startCallQualityEvaluationRun() { return { ok: true, changes: 1 }; },
        async completeCallQualityEvaluationRun(_id, report) {
          completed = report;
          return { ok: true, changes: 1 };
        },
      },
    });

    assert.equal(result.status, "skipped");
    assert.equal(result.persisted, true);
    assert.equal(completed.status, "skipped");
    assert.equal(completed.error_code, "kill_switch");
  });
});
