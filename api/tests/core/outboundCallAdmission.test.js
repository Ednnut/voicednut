const assert = require("node:assert/strict");
const {
  completeOutboundCallAdmission,
  createOutboundCallAdmissionContext,
  reserveOutboundCallAdmission,
} = require("../../core/outboundCallAdmission");

describe("outbound call admission policy", () => {
  it("creates opaque, operator-scoped actor and destination keys", () => {
    const first = createOutboundCallAdmissionContext({
      payload: { user_chat_id: "operator-1", number: "+12015550123" },
      idempotencyKey: "attempt-key-123",
    });
    const sameActor = createOutboundCallAdmissionContext({
      payload: { user_chat_id: "operator-1", number: "+12015550123" },
      idempotencyKey: "attempt-key-456",
    });
    const otherActor = createOutboundCallAdmissionContext({
      payload: { user_chat_id: "operator-2", number: "+12015550123" },
      idempotencyKey: "attempt-key-789",
    });

    assert.match(first.actorKey, /^[a-f0-9]{64}$/);
    assert.match(first.destinationKey, /^[a-f0-9]{64}$/);
    assert.equal(first.actorKey, sameActor.actorKey);
    assert.notEqual(first.actorKey, otherActor.actorKey);
    assert.equal(first.destinationKey, otherActor.destinationKey);
  });

  it("uses the trusted tenant context for customer admission keys", () => {
    const context = createOutboundCallAdmissionContext({
      payload: { number: "+12015550123" },
      customerOwnership: {
        organization_id: "workspace-a",
        customer_user_id: "user-a",
      },
      idempotencyKey: "customer-provider-key",
    });
    const otherWorkspace = createOutboundCallAdmissionContext({
      payload: { number: "+12015550123" },
      customerOwnership: {
        organization_id: "workspace-b",
        customer_user_id: "user-a",
      },
      idempotencyKey: "customer-provider-key",
    });

    assert.notEqual(context.actorKey, otherWorkspace.actorKey);
    assert.equal(context.destinationKey, otherWorkspace.destinationKey);
  });

  it("reserves using configured limits and preserves safe retry guidance", async () => {
    let reservation;
    const context = createOutboundCallAdmissionContext({
      payload: { user_chat_id: "operator-1", number: "+12015550123" },
      idempotencyKey: "attempt-key-123",
    });
    const result = await reserveOutboundCallAdmission({
      context,
      limits: {
        perOperatorDaily: 7,
        maxConcurrentPerOperator: 2,
        destinationCooldownMs: 30000,
      },
      database: {
        async reserveOutboundCallAdmission(payload) {
          reservation = payload;
          return { reserved: true, reused: true };
        },
      },
    });

    assert.deepEqual(reservation, {
      idempotency_key: "attempt-key-123",
      actor_key: context.actorKey,
      destination_key: context.destinationKey,
      daily_limit: 7,
      concurrency_limit: 2,
      destination_cooldown_ms: 30000,
    });
    assert.deepEqual(result, { reserved: true, reused: true });

    await assert.rejects(
      reserveOutboundCallAdmission({
        context,
        limits: {},
        database: { async reserveOutboundCallAdmission() {
          return { reserved: false, reason: "daily_limit", retry_after_seconds: 45 };
        } },
      }),
      { code: "outbound_call_limit_exceeded", status: 429, retryAfterSeconds: 45, uncertain: false },
    );
  });

  it("fails closed on storage errors and finalizes active or terminal attempts", async () => {
    const context = createOutboundCallAdmissionContext({
      payload: { number: "+12015550123" },
      idempotencyKey: "attempt-key-123",
    });
    await assert.rejects(
      reserveOutboundCallAdmission({
        context,
        limits: {},
        database: { async reserveOutboundCallAdmission() { throw new Error("private database detail"); } },
      }),
      (error) => error.code === "outbound_call_admission_unavailable" &&
        error.status === 503 && error.uncertain === false &&
        !error.message.includes("private database detail"),
    );

    const completions = [];
    const database = {
      async completeOutboundCallAdmission(payload) {
        completions.push(payload);
        return 1;
      },
    };
    assert.equal(await completeOutboundCallAdmission({
      database, context, callSid: "call-1", callStatus: "initiated",
    }), 1);
    assert.equal(await completeOutboundCallAdmission({
      database, context, callSid: "call-1", callStatus: "completed",
    }), 1);
    assert.deepEqual(completions.map((entry) => entry.status), ["active", "completed"]);
    assert.equal(await completeOutboundCallAdmission({ context }), 0);
  });

  it("fails closed when atomic reservation support is unavailable", async () => {
    const context = createOutboundCallAdmissionContext({
      payload: { number: "+12015550123" },
      idempotencyKey: "attempt-key-123",
    });
    await assert.rejects(
      reserveOutboundCallAdmission({ context, limits: {}, database: {} }),
      (error) => error.code === "outbound_call_admission_unavailable" &&
        error.status === 503 && error.uncertain === false,
    );
  });
});
