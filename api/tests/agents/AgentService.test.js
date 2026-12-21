const assert = require("node:assert/strict");
const sqlite3 = require("sqlite3").verbose();
const { createAgentService } = require("../../agents/AgentService");

function run(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, values, function onRun(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes || 0, lastID: this.lastID || null });
    });
  });
}

async function createFixture() {
  const db = new sqlite3.Database(":memory:");
  await run(db, `CREATE TABLE customer_agents (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    system_prompt TEXT NOT NULL,
    first_message TEXT NOT NULL,
    template_variables_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft',
    published_version_id TEXT,
    published_at TEXT,
    published_by TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(db, `CREATE TABLE customer_agent_versions (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    version_number INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    system_prompt TEXT NOT NULL,
    first_message TEXT NOT NULL,
    template_variables_json TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL,
    rollback_of_version_id TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(agent_id, version_number)
  )`);
  await run(db, `CREATE TABLE customer_agent_publications (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    published_by TEXT NOT NULL,
    published_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(agent_id, version_id)
  )`);
  await run(db, `CREATE TABLE customer_knowledge_bases (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL
  )`);
  await run(db, `CREATE TABLE customer_agent_version_knowledge_bases (
    organization_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    agent_version_id TEXT NOT NULL,
    knowledge_base_id TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(agent_version_id, knowledge_base_id)
  )`);

  const service = createAgentService({
    getDatabase: () => db,
    async withTransaction(callback) {
      await run(db, "BEGIN IMMEDIATE");
      try {
        const result = await callback(db);
        await run(db, "COMMIT");
        return result;
      } catch (error) {
        await run(db, "ROLLBACK").catch(() => {});
        throw error;
      }
    },
  });
  return {
    db,
    service,
    async close() {
      await new Promise((resolve) => db.close(() => resolve()));
    },
  };
}

describe("customer AgentService", () => {
  let fixture;

  beforeEach(async () => {
    fixture = await createFixture();
  });

  afterEach(async () => {
    await fixture?.close();
  });

  it("validates the supported configuration and rejects provider/tool fields", () => {
    assert.deepEqual(fixture.service.validateConfiguration({
      name: "Support",
      description: null,
      system_prompt: "Help callers safely.",
      first_message: "Hello.",
    }), {
      ok: true,
      values: {
        name: "Support",
        description: "",
        system_prompt: "Help callers safely.",
        first_message: "Hello.",
      },
    });
    assert.equal(
      fixture.service.validateConfiguration({ name: "Support", voice: "provider-secret" }).code,
      "agent_settings_unsupported",
    );
  });

  it("creates revisions and scopes reads and writes to the requested workspace", async () => {
    const validation = fixture.service.validateConfiguration({
      name: "Support",
      system_prompt: "Answer support questions.",
      first_message: "Hello.",
    });
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: validation.values,
    });
    assert.equal(created.version_number, 1);
    assert.equal(created.agent_configuration.schema_version, 1);
    assert.equal(created.agent_configuration.identity.name, "Support");
    assert.equal(created.agent_configuration.instructions.system_prompt, "Answer support questions.");
    assert.equal(created.agent_configuration.workflows.payment.enabled, false);
    assert.equal(created.agent_configuration.workflows.digit_capture.supported, null);

    const update = fixture.service.validateConfiguration({ description: "Updated" }, { partial: true });
    const updated = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: update.values,
    });
    assert.equal(updated.agent.version_number, 2);
    assert.equal(updated.agent.agent_configuration.instructions.system_prompt, "Answer support questions.");

    assert.equal(await fixture.service.get({ agentId: created.id, organizationId: "workspace-b" }), null);
    assert.deepEqual(await fixture.service.list({ organizationId: "workspace-b" }), []);
    assert.deepEqual(await fixture.service.listVersions({ agentId: created.id, organizationId: "workspace-b" }), null);
    assert.equal((await fixture.service.list({ organizationId: "workspace-a" })).length, 1);
    const versions = await fixture.service.listVersions({
      agentId: created.id,
      organizationId: "workspace-a",
    });
    assert.equal(versions.length, 2);
    assert.equal(versions[0].agent_configuration.identity.name, "Support");
    assert.equal(versions[0].agent_configuration.instructions.system_prompt, "Answer support questions.");
    const callVersion = await fixture.service.getLatestVersionForCall({
      agentId: created.id,
      organizationId: "workspace-a",
    });
    assert.equal(callVersion.customer_agent_version_id, (await fixture.service.listVersions({
      agentId: created.id,
      organizationId: "workspace-a",
    }))[0].id);
    assert.equal(callVersion.agent_configuration.schema_version, 1);
  });

  it("rejects an update based on a stale immutable revision", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Support",
        system_prompt: "Original instructions.",
        first_message: "Hello.",
      }).values,
    });

    const updated = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({ system_prompt: "New instructions." }, { partial: true }).values,
    });
    assert.equal(updated.agent.version_number, 2);

    const stale = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({ system_prompt: "Stale instructions." }, { partial: true }).values,
    });

    assert.deepEqual(stale, { exists: true, conflict: true, currentVersionNumber: 2 });
    const current = await fixture.service.get({ agentId: created.id, organizationId: "workspace-a" });
    assert.equal(current.system_prompt, "New instructions.");
    assert.equal(current.version_number, 2);
  });

  it("clones the latest saved configuration into an unpublished workspace-owned revision", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Reception",
        description: "Original description",
        system_prompt: "Original prompt.",
        first_message: "Welcome.",
      }).values,
    });
    const edited = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({
        name: "Updated reception",
        system_prompt: "Updated prompt.",
      }, { partial: true }).values,
    });

    const clone = await fixture.service.clone({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
    });
    assert.notEqual(clone.id, created.id);
    assert.equal(clone.name, "Copy of Updated reception");
    assert.equal(clone.description, "Original description");
    assert.equal(clone.system_prompt, "Updated prompt.");
    assert.equal(clone.first_message, "Welcome.");
    assert.equal(clone.created_by, "owner-a");
    assert.equal(clone.version_number, 1);
    assert.equal(clone.published_version_number, null);
    assert.equal(clone.has_unpublished_changes, 1);
    assert.equal((await fixture.service.listVersions({
      agentId: clone.id,
      organizationId: "workspace-a",
    })).length, 1);
    assert.equal(await fixture.service.clone({
      agentId: created.id,
      organizationId: "workspace-b",
      userId: "owner-b",
    }), null);
    assert.equal(await fixture.service.clone({
      agentId: "missing-agent",
      organizationId: "workspace-a",
      userId: "owner-a",
    }), null);
    assert.equal(edited.agent.version_number, 2);
  });

  it("validates immutable revisions and refuses to publish an invalid legacy snapshot", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Valid agent",
        system_prompt: "Answer safely.",
        first_message: "Hello.",
      }).values,
    });
    const valid = await fixture.service.validateRevision({
      agentId: created.id,
      organizationId: "workspace-a",
      versionNumber: 1,
    });
    assert.equal(valid.valid, true);
    assert.deepEqual(valid.issues, []);

    await run(fixture.db, `INSERT INTO customer_agent_versions (
      id, organization_id, agent_id, version_number, name, description,
      system_prompt, first_message, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      "invalid-revision", "workspace-a", created.id, 2, " ", null, "", "Hello.", "owner-a",
    ]);
    const invalid = await fixture.service.validateRevision({
      agentId: created.id,
      organizationId: "workspace-a",
    });
    assert.equal(invalid.valid, false);
    assert.equal(invalid.version_id, "invalid-revision");
    assert.equal(invalid.issues[0].code, "validation_error");

    const publish = await fixture.service.publish({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
    });
    assert.equal(publish.error, "customer_agent_revision_invalid");
    assert.equal(publish.validation.version_number, 2);
  });

  it("compares two exact immutable revisions without exposing other workspace versions", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Support",
        description: "Initial",
        system_prompt: "Initial instructions.",
        first_message: "Hello.",
      }).values,
    });
    await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({
        description: "Updated",
        system_prompt: "Updated instructions.",
      }, { partial: true }).values,
    });

    const comparison = await fixture.service.compareRevisions({
      agentId: created.id,
      organizationId: "workspace-a",
      fromVersion: 1,
      toVersion: 2,
    });
    assert.deepEqual(comparison.changed_fields, ["description", "system_prompt"]);
    assert.equal(comparison.from_version.number, 1);
    assert.equal(comparison.to_version.number, 2);
    assert.deepEqual(comparison.changes.description, { from: "Initial", to: "Updated" });
    assert.deepEqual(comparison.changes.system_prompt, {
      from: "Initial instructions.",
      to: "Updated instructions.",
    });
    assert.equal(await fixture.service.compareRevisions({
      agentId: created.id,
      organizationId: "workspace-b",
      fromVersion: 1,
      toVersion: 2,
    }), null);
    assert.equal(await fixture.service.compareRevisions({
      agentId: created.id,
      organizationId: "workspace-a",
      fromVersion: 1,
      toVersion: 3,
    }), null);
  });

  it("publishes the latest immutable revision and rolls back by creating a new revision", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Reception",
        description: "Front desk",
        system_prompt: "Initial instructions.",
        first_message: "Welcome.",
      }).values,
    });
    const updated = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({ system_prompt: "Revised instructions." }, { partial: true }).values,
    });
    const published = await fixture.service.publish({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
    });
    assert.equal(published.agent.published_version_number, 2);

    const rolledBack = await fixture.service.rollback({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      versionNumber: 1,
    });
    assert.equal(rolledBack.agent.version_number, 3);
    assert.equal(rolledBack.rolled_back_from_version, 1);
    assert.equal(rolledBack.agent.system_prompt, "Initial instructions.");
    assert.equal(rolledBack.agent.agent_configuration.instructions.system_prompt, "Initial instructions.");
    assert.equal(rolledBack.agent.published_version_number, 2);
    assert.equal(rolledBack.agent.has_unpublished_changes, 1);

    const versions = await fixture.service.listVersions({ agentId: created.id, organizationId: "workspace-a" });
    assert.equal(versions[0].rollback_of_version, 1);
    assert.equal(versions[1].is_published, 1);
    assert.equal(versions[2].is_published, 0);
    assert.equal(updated.agent.version_number, 2);

    const { AgentVersionManager } = require("../../agents/AgentVersionManager");
    const manager = new AgentVersionManager({
      getDatabase: () => fixture.db,
      withTransaction: async (callback) => callback(fixture.db),
    });
    const managerVersions = await manager.list({ agentId: created.id, organizationId: "workspace-a" });
    assert.equal(managerVersions.length, 3);
  });

  it("uses an atomic UTF-8 size predicate for partial edits", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "OK",
        system_prompt: "😀".repeat(3800),
        first_message: "x".repeat(1000),
      }).values,
    });
    const result = await fixture.service.update({
      agentId: created.id,
      organizationId: "workspace-a",
      userId: "owner-a",
      expectedVersionNumber: 1,
      values: fixture.service.validateConfiguration({ description: "d".repeat(500) }, { partial: true }).values,
    });
    assert.equal(result.agent, undefined);
    assert.equal(result.exists, true);
    assert.equal(result.tooLarge, true);
    assert.match(result.message, /UTF-8 bytes/);
    assert.equal((await fixture.service.get({ agentId: created.id, organizationId: "workspace-a" })).description, null);
  });

  it("archives agents and hides them from customer-facing reads", async () => {
    const created = await fixture.service.create({
      organizationId: "workspace-a",
      userId: "owner-a",
      values: fixture.service.validateConfiguration({
        name: "Archived agent",
        system_prompt: "Instructions.",
        first_message: "Hello.",
      }).values,
    });
    assert.equal(await fixture.service.archive({ agentId: created.id, organizationId: "workspace-a" }), true);
    assert.equal(await fixture.service.get({ agentId: created.id, organizationId: "workspace-a" }), null);
    assert.equal(await fixture.service.archive({ agentId: created.id, organizationId: "workspace-a" }), false);
  });
});
