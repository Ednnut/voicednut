const assert = require("node:assert/strict");
const { assertOutboundCallDestination } = require("../../core/callDestinationPolicy");

describe("outbound call destination policy", () => {
  const stagingContext = {
    provider: "speko",
    workspaceEnvironment: "staging",
    nodeEnvironment: "test",
    destination: "+12015550123",
    stagingTestNumber: "+12015550123",
  };

  it("allows the exact configured staging test destination", () => {
    assert.equal(assertOutboundCallDestination(stagingContext), true);
  });

  it("rejects a different staging destination before provider submission", () => {
    assert.throws(
      () => assertOutboundCallDestination({ ...stagingContext, destination: "+12015550999" }),
      (error) => error.code === "speko_staging_destination_not_allowed" && error.status === 400,
    );
  });

  it("requires a valid allowlist and blocks production processes", () => {
    assert.throws(
      () => assertOutboundCallDestination({ ...stagingContext, stagingTestNumber: "invalid" }),
      (error) => error.code === "speko_staging_test_number_required",
    );
    assert.throws(
      () => assertOutboundCallDestination({ ...stagingContext, nodeEnvironment: "production" }),
      (error) => error.code === "speko_staging_process_blocked",
    );
  });

  it("does not constrain non-staging or non-Speko traffic", () => {
    assert.equal(assertOutboundCallDestination({ ...stagingContext, provider: "twilio" }), true);
    assert.equal(assertOutboundCallDestination({ ...stagingContext, workspaceEnvironment: "development" }), true);
  });
});
