"use strict";

const assert = require("node:assert/strict");
const { initializeTelemetry } = require("../../observability/telemetry");

describe("optional telemetry initialization", () => {
  it("starts disabled when external SDK configuration is absent", () => {
    const previousDsn = process.env.SENTRY_DSN;
    const previousOtel = process.env.OTEL_ENABLED;
    delete process.env.SENTRY_DSN;
    delete process.env.OTEL_ENABLED;
    try {
      const result = initializeTelemetry({ logger: { error() {} } });
      assert.deepEqual(result, { sentryEnabled: false, otelEnabled: false });
    } finally {
      if (previousDsn !== undefined) process.env.SENTRY_DSN = previousDsn;
      if (previousOtel !== undefined) process.env.OTEL_ENABLED = previousOtel;
    }
  });
});
