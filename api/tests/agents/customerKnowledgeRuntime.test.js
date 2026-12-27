"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Database = require("../../db/db");
const {
  hasCustomerAgentKnowledgeAccess,
  searchCustomerAgentKnowledge,
} = require("../../agents/CustomerKnowledgeService");

function run(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, values, (error) => error ? reject(error) : resolve());
  });
}

describe("customer knowledge runtime authorization", function () {
  this.timeout(10000);
  let database;

  beforeEach(async () => {
    database = new Database();
    database.dbPath = ":memory:";
    await database.initialize();
    const inserts = [
      ["INSERT INTO customer_users (id, email, display_name, password_hash, password_salt) VALUES (?, ?, ?, 'hash', 'salt')", ["user-a", "a@example.test", "User A"]],
      ["INSERT INTO customer_users (id, email, display_name, password_hash, password_salt) VALUES (?, ?, ?, 'hash', 'salt')", ["user-b", "b@example.test", "User B"]],
      ["INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)", ["org-a", "Workspace A", "user-a"]],
      ["INSERT INTO organizations (id, name, owner_user_id) VALUES (?, ?, ?)", ["org-b", "Workspace B", "user-b"]],
      ["INSERT INTO customer_agents (id, organization_id, name, system_prompt, first_message, created_by, status) VALUES (?, ?, ?, 'Help.', 'Hello.', ?, 'active')", ["agent-a", "org-a", "Agent A", "user-a"]],
      ["INSERT INTO customer_agents (id, organization_id, name, system_prompt, first_message, created_by, status) VALUES (?, ?, ?, 'Help.', 'Hello.', ?, 'active')", ["agent-b", "org-b", "Agent B", "user-b"]],
      ["INSERT INTO customer_agent_versions (id, organization_id, agent_id, version_number, name, system_prompt, first_message, created_by) VALUES (?, ?, ?, 1, ?, 'Help.', 'Hello.', ?)", ["version-a1", "org-a", "agent-a", "Agent A", "user-a"]],
      ["INSERT INTO customer_agent_versions (id, organization_id, agent_id, version_number, name, system_prompt, first_message, created_by) VALUES (?, ?, ?, 2, ?, 'Help.', 'Hello.', ?)", ["version-a2", "org-a", "agent-a", "Agent A", "user-a"]],
      ["INSERT INTO customer_agent_versions (id, organization_id, agent_id, version_number, name, system_prompt, first_message, created_by) VALUES (?, ?, ?, 1, ?, 'Help.', 'Hello.', ?)", ["version-b1", "org-b", "agent-b", "Agent B", "user-b"]],
      ["INSERT INTO customer_knowledge_bases (id, organization_id, name, created_by) VALUES (?, ?, ?, ?)", ["kb-a", "org-a", "Support", "user-a"]],
      ["INSERT INTO customer_agent_version_knowledge_bases (organization_id, agent_id, agent_version_id, knowledge_base_id) VALUES (?, ?, ?, ?)", ["org-a", "agent-a", "version-a1", "kb-a"]],
      ["INSERT INTO customer_knowledge_documents (id, organization_id, knowledge_base_id, document_key, title, latest_version_number, created_by) VALUES (?, ?, ?, ?, ?, 1, ?)", ["document-a", "org-a", "kb-a", "refund rules", "Refund rules", "user-a"]],
      ["INSERT INTO customer_knowledge_document_versions (id, organization_id, knowledge_base_id, document_id, version_number, content_sha256, content, processing_status, created_by) VALUES (?, ?, ?, ?, 1, ?, ?, 'indexed', ?)", ["doc-version-a", "org-a", "kb-a", "document-a", crypto.createHash("sha256").update("Refunds require an invoice review.").digest("hex"), "Refunds require an invoice review.", "user-a"]],
      ["INSERT INTO customer_knowledge_fts (version_id, organization_id, knowledge_base_id, document_id, title, content) VALUES (?, ?, ?, ?, ?, ?)", ["doc-version-a", "org-a", "kb-a", "document-a", "Refund rules", "Refunds require an invoice review."]],
    ];
    for (const [sql, values] of inserts) await run(database.db, sql, values);
  });

  afterEach(async () => {
    await database?.close();
    database = null;
  });

  it("searches only active knowledge assigned to the exact persisted agent revision", async () => {
    const ownership = { organizationId: "org-a", agentId: "agent-a", agentVersionId: "version-a1" };
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, ownership), true);
    const results = await searchCustomerAgentKnowledge(database.db, {
      ...ownership,
      query: "refund invoice",
      limit: 2,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].document_version_id, "doc-version-a");
    assert.equal(results[0].content_trust, "untrusted_document_content");

    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: "org-b", agentId: "agent-a", agentVersionId: "version-a1",
    }), false);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: "org-a", agentId: "agent-b", agentVersionId: "version-a1",
    }), false);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: "org-a", agentId: "agent-a", agentVersionId: "version-a2",
    }), false);
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, {
      organizationId: "org-a", agentId: "agent-a", agentVersionId: "version-b1",
    }), false);
  });

  it("removes archived knowledge bases from runtime access and search", async () => {
    await run(database.db, "UPDATE customer_knowledge_bases SET status = 'archived' WHERE id = ?", ["kb-a"]);
    const ownership = { organizationId: "org-a", agentId: "agent-a", agentVersionId: "version-a1" };
    assert.equal(await hasCustomerAgentKnowledgeAccess(database.db, ownership), false);
    assert.deepEqual(await searchCustomerAgentKnowledge(database.db, {
      ...ownership,
      query: "refund invoice",
    }), []);
  });
});
