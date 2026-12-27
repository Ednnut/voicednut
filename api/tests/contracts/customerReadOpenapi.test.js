"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const contract = require("../../contracts/customer-read.openapi.json");

describe("customer read OpenAPI contract", () => {
  const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
  ajv.addSchema(contract, "customer-read");

  it("documents the current tenant-scoped reads and validates their envelopes", () => {
    assert.equal(contract.openapi, "3.1.0");
    assert.deepEqual(Object.keys(contract.paths).sort(), [
      "/calls",
      "/calls/{callSid}/recording",
      "/calls/{callSid}/transcript",
      "/usage",
    ]);
    for (const name of ["CallListResponse", "UsageResponse", "WorkspaceUsage", "AgentVersionUsage", "TranscriptResponse", "RecordingMetadataResponse", "ErrorResponse"]) {
      assert.equal(typeof ajv.getSchema(`customer-read#/components/schemas/${name}`), "function");
    }

    const validateCalls = ajv.getSchema("customer-read#/components/schemas/CallListResponse");
    assert.equal(validateCalls({ success: true, calls: [], request_id: null }), true);
    const validateRecording = ajv.getSchema("customer-read#/components/schemas/RecordingMetadataResponse");
    assert.equal(validateRecording({
      success: true,
      recording: { status: "ready", available: true, duration_ms: 1200 },
      request_id: "request-1",
    }), true);
    assert.equal(validateRecording({
      success: true,
      recording: { status: "ready", available: true, duration_ms: 1200, recording_url: "https://invalid.test" },
      request_id: null,
    }), false);

    const validateUsage = ajv.getSchema("customer-read#/components/schemas/UsageResponse");
    assert.equal(validateUsage({
      success: true,
      usage: {
        total_calls: 2,
        completed_calls: 1,
        total_duration_seconds: 45.5,
        by_agent_version: [{
          agent_id: "agent-1",
          agent_name: "Support",
          agent_version_id: "version-2",
          version_number: 2,
          total_calls: 2,
          completed_calls: 1,
          total_duration_seconds: 45.5,
        }],
      },
      request_id: "request-1",
    }), true);
    assert.equal(validateUsage({
      success: true,
      usage: { total_calls: 0, completed_calls: 0, total_duration_seconds: 0, by_agent_version: [], total_charges: 0 },
      request_id: null,
    }), false);
  });
});
