"use strict";

const E164_PATTERN = /^\+[1-9]\d{1,14}$/;

function assertOutboundCallDestination({
  provider,
  workspaceEnvironment,
  nodeEnvironment,
  destination,
  stagingTestNumber,
} = {}) {
  const normalizedProvider = String(provider || "").trim().toLowerCase();
  const normalizedWorkspace = String(workspaceEnvironment || "").trim().toLowerCase();
  if (normalizedProvider !== "speko" || normalizedWorkspace !== "staging") {
    return true;
  }

  const makeError = (code, message) => {
    const error = new Error(message);
    error.code = code;
    error.status = 400;
    return error;
  };

  if (String(nodeEnvironment || "").trim().toLowerCase() === "production") {
    throw makeError(
      "speko_staging_process_blocked",
      "Speko staging calls are blocked from a production process.",
    );
  }

  const allowedNumber = String(stagingTestNumber || "").trim();
  if (!E164_PATTERN.test(allowedNumber)) {
    throw makeError(
      "speko_staging_test_number_required",
      "A valid SPEKO_STAGING_TEST_NUMBER is required before staging calls are enabled.",
    );
  }

  if (String(destination || "").trim() !== allowedNumber) {
    throw makeError(
      "speko_staging_destination_not_allowed",
      "This Speko staging destination is not allowlisted.",
    );
  }

  return true;
}

module.exports = { assertOutboundCallDestination };
