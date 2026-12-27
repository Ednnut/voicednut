"use strict";

const assert = require("node:assert/strict");
const Ajv = require("ajv");
const manifest = require("../../contracts/speko-initial-tool-manifest.json");
const { connectorPackTools } = require("../../functions/ConnectorPacks");
const {
  getProviderFunctionManifest,
} = require("../../functions/FunctionExecutionService");
const { buildConnectorPackImplementations } = require("../../functions/ConnectorPacks");
const { functionExecutionService } = require("../../functions/spekoAgentToolService");

describe("SPEKO initial tool manifest", () => {
  it("matches the runtime read-only tool set, input schemas, and execution bounds", () => {
    const runtimeTools = getProviderFunctionManifest("speko", connectorPackTools);
    const byName = new Map(runtimeTools.map((tool) => [tool.function.name, tool]));

    assert.equal(manifest.manifest_version, 1);
    assert.equal(manifest.provider, "speko");
    assert.deepEqual(
      manifest.tools.map((tool) => tool.name).sort(),
      runtimeTools.map((tool) => tool.function.name).sort(),
    );
    assert.equal(manifest.execution.timeout_ms, functionExecutionService.maxDurationMs);
    assert.equal(manifest.execution.maximum_result_bytes, functionExecutionService.maxResultBytes);
    assert.equal(manifest.execution.maximum_executions_per_call, functionExecutionService.maxExecutions);
    assert.equal(manifest.authorization.named_tool_permission_scopes, "not_supported_by_this_callback");

    for (const entry of manifest.tools) {
      const runtimeTool = byName.get(entry.name);
      assert.ok(runtimeTool);
      assert.equal(runtimeTool.function.connector.class, entry.class);
      assert.equal(runtimeTool.function.connector.risk_class, entry.risk_class);
      assert.deepEqual(entry.input_schema, runtimeTool.function.parameters);
      assert.equal(entry.timeout_ms, functionExecutionService.maxDurationMs);
      assert.equal(runtimeTool.function.connector.approval.required, manifest.approval.human_approval_required);
    }
  });

  it("describes actual connector outputs and records no raw read-tool arguments", async () => {
    const ajv = new Ajv({ allErrors: true, schemaId: "auto" });
    const validateOutput = ajv.compile(manifest.output_schema);
    const implementations = buildConnectorPackImplementations({
      callSid: "speko-tool-manifest",
      db: { updateCallState: async (_callSid, _state, data) => audits.push(data) },
      getCallConfig: () => ({}),
    });
    const marker = "Patient Alex Example alex@example.test +12025550123";
    const audits = [];
    const cases = [
      ["kb_search", { query: marker }],
      ["runbook_lookup", { incident_type: marker }],
      ["policy_lookup", { policy_name: marker }],
      ["product_doc_lookup", { product: "Account support", query: marker }],
    ];

    for (const [name, args] of cases) {
      const result = await implementations[name](args);
      assert.equal(validateOutput(result), true, `${name} output must match the manifest`);
    }

    assert.equal(audits.length, cases.length);
    assert.doesNotMatch(JSON.stringify(audits), /Patient Alex Example|alex@example\.test|\+12025550123/);
    assert.equal(audits[0].query_length, marker.length);
    assert.equal(audits[3].product_length, "Account support".length);
    assert.equal(audits[3].query_length, marker.length);
  });
});
