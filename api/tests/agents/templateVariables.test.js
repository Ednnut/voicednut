"use strict";

const assert = require("node:assert/strict");
const {
  inspectTemplateReferences,
  resolveTemplatePreview,
  validateTemplateVariables,
} = require("../../agents/templateVariables");

describe("typed agent template variables", () => {
  const declarations = [
    { name: "customer_name", type: "string", required: true, example_value: "Ari", validation: { min_length: 2 } },
    { name: "balance", type: "number", required: false, default_value: 0, validation: { min: 0 } },
    { name: "verified", type: "boolean", required: false, example_value: false },
    { name: "appointment_date", type: "date", required: false },
    { name: "plan", type: "enum", required: true, options: ["basic", "premium"] },
  ];

  it("validates declarations and rejects unsafe or ambiguous schemas", () => {
    assert.equal(validateTemplateVariables(declarations).ok, true);
    for (const invalid of [
      [{ name: "BadName", type: "string", required: true }],
      [{ name: "name", type: "enum", required: true, options: ["a", "a"] }],
      [{ name: "key", type: "string", required: true, source: "secret_reference", secret_reference: "vault.key", example_value: "secret" }],
      [{ name: "input", type: "string", required: true, validation: { pattern: ".*" } }],
    ]) assert.equal(validateTemplateVariables(invalid).ok, false);
  });

  it("resolves only typed literal values and declared defaults/examples", () => {
    const result = resolveTemplatePreview({
      text: "Hi {{customer_name}}; balance={{balance}}; date={{appointment_date}}",
      declarations,
      values: { customer_name: "Sam", appointment_date: "2026-12-21" },
    });
    assert.equal(result.ok, false);
    assert.equal(result.rendered, "Hi Sam; balance=0; date=2026-12-21");
    assert.deepEqual(result.issues, [{ code: "required_variable_missing", name: "plan" }]);
    const invalid = resolveTemplatePreview({
      text: "{{customer_name}} {{unknown}}",
      declarations,
      values: { customer_name: { expression: "arbitrary" }, extra: "ignored" },
    });
    assert.equal(invalid.ok, false);
    assert.ok(invalid.issues.some((issue) => issue.code === "variable_value_invalid"));
    assert.ok(invalid.issues.some((issue) => issue.code === "unknown_variable"));
    assert.ok(invalid.issues.some((issue) => issue.code === "unknown_variable_reference"));
  });

  it("keeps secret references separate and masks them in previews", () => {
    const secretDeclarations = [{
      name: "api_key",
      type: "string",
      required: true,
      source: "secret_reference",
      secret_reference: "workspace.provider.key",
    }];
    const result = resolveTemplatePreview({
      text: "Configured={{api_key}}",
      declarations: secretDeclarations,
      values: { api_key: "should-not-be-used" },
    });
    assert.equal(result.ok, false);
    assert.equal(result.rendered, "Configured=[secret reference not resolved in preview]");
    assert.deepEqual(result.unresolved_secret_references, ["api_key"]);
    assert.equal(result.rendered.includes("should-not-be-used"), false);
  });

  it("reports undeclared references without evaluating expression syntax", () => {
    const result = inspectTemplateReferences("{{name}} {{unknown}} {{ name }}", [
      { name: "name", type: "string", required: true },
    ]);
    assert.deepEqual(result.unknown, ["unknown"]);
    assert.deepEqual(result.invalid, [" name "]);
  });
});
