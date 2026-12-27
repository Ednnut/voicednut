"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3").verbose();
const Database = require("../../db/db");
const { customerResourceReadAuditTarget } = require("../../routes/customerAccountRoutes");

function run(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, values, function onRun(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes || 0 });
    });
  });
}

function get(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, values, (error, row) => error ? reject(error) : resolve(row || null));
  });
}

function close(db) {
  return new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
}

describe("customer resource access audit", () => {
  it("maps only tenant-authenticated GET resource routes to bounded metadata", () => {
    const customer = { organizationId: "workspace-1", userId: "user-1" };
    assert.deepEqual(customerResourceReadAuditTarget({
      method: "GET",
      route: { path: "/calls/:callSid" },
      params: { callSid: "call-7" },
      customer,
    }), { resourceType: "call", resourceId: "call-7" });
    assert.deepEqual(customerResourceReadAuditTarget({
      method: "GET",
      route: { path: "/agents" },
      customer,
    }), { resourceType: "agent_collection", resourceId: "workspace-1" });
    assert.equal(customerResourceReadAuditTarget({
      method: "GET",
      route: { path: "/calls/:callSid" },
      params: { callSid: "call-7" },
      customer: { organizationId: "", userId: "user-1" },
    }), null);
    assert.equal(customerResourceReadAuditTarget({
      method: "POST",
      route: { path: "/calls/:callSid" },
      params: { callSid: "call-7" },
      customer,
    }), null);
  });

  it("migrates the append-only audit table while preserving existing rows", async () => {
    const dbPath = path.join(os.tmpdir(), `voicednut-resource-audit-${Date.now()}-${Math.random()}.sqlite`);
    const legacy = new sqlite3.Database(dbPath);
    await run(legacy, `CREATE TABLE customer_resource_access_audit (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      resource_type TEXT NOT NULL CHECK(resource_type IN ('transcript', 'recording_metadata')),
      resource_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action = 'read'),
      request_id TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await run(legacy, `CREATE INDEX idx_customer_resource_access_audit_org_created
      ON customer_resource_access_audit(organization_id, created_at DESC, id DESC)`);
    await run(legacy, `CREATE TRIGGER customer_resource_access_audit_no_update
      BEFORE UPDATE ON customer_resource_access_audit
      BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`);
    await run(legacy, `CREATE TRIGGER customer_resource_access_audit_no_delete
      BEFORE DELETE ON customer_resource_access_audit
      BEGIN SELECT RAISE(ABORT, 'customer_resource_access_audit_is_append_only'); END`);
    await run(legacy, `INSERT INTO customer_resource_access_audit (
      id, organization_id, actor_id, resource_type, resource_id, action
    ) VALUES ('old-read', 'workspace-1', 'user-1', 'transcript', 'call-1', 'read')`);
    await close(legacy);

    const database = new Database();
    database.dbPath = dbPath;
    try {
      await database.initialize();
      const preserved = await get(database.db,
        "SELECT resource_type, resource_id FROM customer_resource_access_audit WHERE id = 'old-read'");
      assert.deepEqual(preserved, { resource_type: "transcript", resource_id: "call-1" });
      await run(database.db, `INSERT INTO customer_resource_access_audit (
        id, organization_id, actor_id, resource_type, resource_id, action
      ) VALUES ('new-read', 'workspace-1', 'user-1', 'call', 'call-2', 'read')`);
      await assert.rejects(run(database.db,
        "UPDATE customer_resource_access_audit SET resource_id = 'changed' WHERE id = 'old-read'"));
      await assert.rejects(run(database.db, `INSERT INTO customer_resource_access_audit (
        id, organization_id, actor_id, resource_type, resource_id, action
      ) VALUES ('invalid-read', 'workspace-1', 'user-1', 'phone_number', 'number-1', 'read')`));
    } finally {
      if (database.db) await close(database.db);
      [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].forEach((file) => {
        try { fs.unlinkSync(file); } catch (_) {}
      });
    }
  });
});
