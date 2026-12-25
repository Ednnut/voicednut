"use strict";

const ACTIVE_STATUSES = ["requested", "validating", "in_progress", "outcome_unknown", "reconciliation_required"];

function run(database, sql, values = []) {
  return new Promise((resolve, reject) => database.run(sql, values, function onRun(error) {
    if (error) return reject(error);
    resolve({ changes: this.changes, lastID: this.lastID });
  }));
}

async function createDraftUpdateOperation(database, operation) {
  try {
    await run(database, "BEGIN IMMEDIATE");
    const activeReleaseOperation = await new Promise((resolve, reject) => database.get(`SELECT id
      FROM speko_agent_release_operations WHERE agent_id = ?
        AND status IN (${ACTIVE_STATUSES.map(() => "?").join(", ")}) LIMIT 1`,
    [operation.agentId, ...ACTIVE_STATUSES], (error, row) => error ? reject(error) : resolve(row || null)));
    if (activeReleaseOperation) {
      await run(database, "ROLLBACK");
      return { created: false, conflict: true };
    }
    await run(database, `INSERT INTO speko_agent_draft_update_operations
      (id, agent_id, actor_id, expected_draft_version, status)
      VALUES (?, ?, ?, ?, 'requested')`, [operation.id, operation.agentId, operation.actorId || null,
      operation.expectedDraftVersion ?? null]);
    await run(database, "COMMIT");
    return { created: true };
  } catch (error) {
    await run(database, "ROLLBACK").catch(() => {});
    if (error?.code === "SQLITE_CONSTRAINT" || /UNIQUE constraint failed/i.test(String(error?.message || ""))) {
      return { created: false, conflict: true };
    }
    throw error;
  }
}

async function updateDraftUpdateOperation(database, operationId, agentId, status, details = {}) {
  const terminal = ["succeeded", "failed"].includes(status);
  const result = await run(database, `UPDATE speko_agent_draft_update_operations
    SET status = ?, resulting_draft_version = COALESCE(?, resulting_draft_version),
        error_code = ?, completed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE completed_at END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND agent_id = ? AND status IN (${ACTIVE_STATUSES.map(() => "?").join(", ")})`,
  [status, details.resultingDraftVersion ?? null, details.errorCode || null, terminal ? 1 : 0,
    operationId, agentId, ...ACTIVE_STATUSES]);
  return result.changes > 0;
}

module.exports = { ACTIVE_STATUSES, createDraftUpdateOperation, updateDraftUpdateOperation };
