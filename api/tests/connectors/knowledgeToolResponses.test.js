"use strict";

const assert = require("node:assert/strict");
const { createKnowledgeToolResponseBuilder } = require("../../functions/knowledgeToolResponses");

describe("knowledge tool response projection", () => {
  const now = Date.parse("2026-12-26T12:00:00.000Z");
  const docs = [
    {
      id: "runbook-1",
      title: "Password Reset Runbook",
      version: "v3",
      updated_at: "2026-12-25T12:00:00.000Z",
      url: "https://internal.example/runbook/password",
      body: "Verify identity before issuing a secure reset link and confirming completion.",
      tags: ["runbook", "support"],
    },
    {
      id: "policy-1",
      title: "Refund Policy",
      version: "v2",
      updated_at: "2026-11-01T12:00:00.000Z",
      url: "https://internal.example/policy/refund",
      body: "Refunds require the original payment reference and documented reason.",
      tags: ["policy", "billing"],
    },
  ];

  function createBuilder(overrides = {}) {
    return createKnowledgeToolResponseBuilder({
      docs,
      getPolicy: () => ({ stale_doc_hours: 24 * 30 }),
      now: () => now,
      ...overrides,
    });
  }

  it("returns ranked, bounded documents with staleness and citations", () => {
    const result = createBuilder()("runbook_lookup", "password", ["runbook", "support"]);
    assert.deepEqual(result, {
      status: "ok",
      connector_mode: "stub",
      action: "runbook_lookup",
      query: "password",
      citation_required: false,
      documents: [{
        id: "runbook-1",
        title: "Password Reset Runbook",
        version: "v3",
        updated_at: "2026-12-25T12:00:00.000Z",
        stale: false,
        age_hours: 24,
        url: "https://internal.example/runbook/password",
        summary: "Verify identity before issuing a secure reset link and confirming completion.",
        citation: "Password Reset Runbook (v3)",
      }],
      citations: ["Password Reset Runbook (v3)"],
    });
  });

  it("requires a citation for policy lookups and does not invent one for no match", () => {
    assert.deepEqual(createBuilder({ docs: [] })("policy_lookup", "unknown"), {
      error: "citation_required",
      message: "No citation-backed knowledge documents found for this high-risk query.",
    });
    const noMatch = createBuilder()("kb_search", "no matching document");
    assert.equal(noMatch.status, "ok");
    assert.deepEqual(noMatch.documents, []);
    assert.deepEqual(noMatch.citations, []);
  });

  it("caps results at four and uses the injected staleness policy", () => {
    const manyDocs = Array.from({ length: 6 }, (_, index) => ({
      id: `doc-${index}`,
      title: `Support document ${index}`,
      version: "v1",
      updated_at: "2026-01-01T00:00:00.000Z",
      url: `https://internal.example/docs/${index}`,
      body: `Support guidance ${index}.`,
      tags: ["support"],
    }));
    const result = createBuilder({
      docs: manyDocs,
      getPolicy: () => ({ stale_doc_hours: 1 }),
    })("kb_search", "support", ["support"]);
    assert.equal(result.documents.length, 4);
    assert.equal(result.documents.every((doc) => doc.stale), true);
  });
});
