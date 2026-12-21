"use strict";

const crypto = require("crypto");
const { withCustomerAgentConfiguration } = require("./agentConfiguration");

function queryOne(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, values, (error, row) => error ? reject(error) : resolve(row || null));
  });
}

function queryAll(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, values, (error, rows) => error ? reject(error) : resolve(rows || []));
  });
}

function execute(db, sql, values = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, values, function onRun(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes || 0, lastID: this.lastID || null });
    });
  });
}

class AgentVersionManager {
  constructor(options = {}) {
    if (typeof options.getDatabase !== "function" || typeof options.withTransaction !== "function") {
      throw new TypeError("AgentVersionManager requires database and transaction accessors");
    }
    this.getDatabase = options.getDatabase;
    this.withTransaction = options.withTransaction;
  }

  getDb() {
    const database = this.getDatabase();
    return database?.db || database || null;
  }

  async createSnapshot(db, agent, createdBy, rollbackOfVersionId = null, options = {}) {
    const sequence = await queryOne(db, `
      SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version
      FROM customer_agent_versions
      WHERE organization_id = ? AND agent_id = ?
    `, [agent.organization_id, agent.id]);
    const version = Math.max(1, Number(sequence?.next_version) || 1);
    const id = crypto.randomUUID();
    await execute(db, `
      INSERT INTO customer_agent_versions (
        id, organization_id, agent_id, version_number, name, description,
        system_prompt, first_message, template_variables_json, created_by, rollback_of_version_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id,
      agent.organization_id,
      agent.id,
      version,
      agent.name,
      agent.description || null,
      agent.system_prompt,
      agent.first_message,
      agent.template_variables_json || "[]",
      createdBy,
      rollbackOfVersionId,
    ]);
    let knowledgeBaseIds = options.knowledgeBaseIds;
    if (!Array.isArray(knowledgeBaseIds)) {
      const previousVersion = await queryOne(db, `
        SELECT id FROM customer_agent_versions
        WHERE organization_id = ? AND agent_id = ? AND id != ?
        ORDER BY version_number DESC LIMIT 1
      `, [agent.organization_id, agent.id, id]);
      knowledgeBaseIds = previousVersion
        ? (await queryAll(db, `
          SELECT knowledge_base_id FROM customer_agent_version_knowledge_bases
          WHERE organization_id = ? AND agent_id = ? AND agent_version_id = ?
          ORDER BY knowledge_base_id
        `, [agent.organization_id, agent.id, previousVersion.id])).map((row) => row.knowledge_base_id)
        : [];
    }
    for (const knowledgeBaseId of knowledgeBaseIds) {
      await execute(db, `
        INSERT INTO customer_agent_version_knowledge_bases (
          organization_id, agent_id, agent_version_id, knowledge_base_id
        ) VALUES (?, ?, ?, ?)
      `, [agent.organization_id, agent.id, id, knowledgeBaseId]);
    }
    return { id, version_number: version };
  }

  async list({ organizationId, agentId }) {
    const agent = await queryOne(this.getDb(), `
      SELECT id FROM customer_agents
      WHERE id = ? AND organization_id = ? AND status != 'archived'
    `, [agentId, organizationId]);
    if (!agent) return null;
    const versions = await queryAll(this.getDb(), `
      SELECT v.id, v.version_number, v.name, v.description, v.system_prompt,
        v.first_message, v.template_variables_json, v.created_by, v.created_at,
        source.version_number AS rollback_of_version,
        p.published_at,
        CASE WHEN a.published_version_id = v.id THEN 1 ELSE 0 END AS is_published
      FROM customer_agent_versions v
      JOIN customer_agents a
        ON a.id = v.agent_id AND a.organization_id = v.organization_id
      LEFT JOIN customer_agent_publications p
        ON p.version_id = v.id AND p.agent_id = v.agent_id
        AND p.organization_id = v.organization_id
      LEFT JOIN customer_agent_versions source
        ON source.id = v.rollback_of_version_id
        AND source.organization_id = v.organization_id
      WHERE v.agent_id = ? AND v.organization_id = ?
      ORDER BY v.version_number DESC
    `, [agentId, organizationId]);
    const links = await queryAll(this.getDb(), `
      SELECT l.agent_version_id, l.knowledge_base_id, b.name AS knowledge_base_name
      FROM customer_agent_version_knowledge_bases l
      JOIN customer_agent_versions v
        ON v.id = l.agent_version_id AND v.agent_id = l.agent_id
        AND v.organization_id = l.organization_id
      JOIN customer_knowledge_bases b
        ON b.id = l.knowledge_base_id AND b.organization_id = l.organization_id
      WHERE l.organization_id = ? AND l.agent_id = ?
      ORDER BY b.name COLLATE NOCASE, b.id
    `, [organizationId, agentId]);
    const byVersion = new Map();
    for (const link of links) {
      const assigned = byVersion.get(link.agent_version_id) || [];
      assigned.push({ id: link.knowledge_base_id, name: link.knowledge_base_name });
      byVersion.set(link.agent_version_id, assigned);
    }
    return versions.map((version) => withCustomerAgentConfiguration({
      ...version,
      knowledge_bases: byVersion.get(version.id) || [],
    }));
  }

  async publish({ organizationId, userId, agentId, validateVersion = null }) {
    return this.withTransaction(async (transactionDb) => {
      const agent = await queryOne(transactionDb, `
        SELECT id, organization_id, published_version_id
        FROM customer_agents
        WHERE id = ? AND organization_id = ? AND status != 'archived'
      `, [agentId, organizationId]);
      if (!agent) return { error: "customer_agent_not_found" };
      const latest = await queryOne(transactionDb, `
        SELECT id, version_number, name, description, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ?
        ORDER BY version_number DESC LIMIT 1
      `, [agent.id, organizationId]);
      if (!latest) return { error: "customer_agent_version_not_found" };
      if (typeof validateVersion === "function") {
        const validation = validateVersion(latest);
        if (validation?.valid === false) {
          return { error: "customer_agent_revision_invalid", validation };
        }
      }
      if (agent.published_version_id !== latest.id) {
        await execute(transactionDb, `
          INSERT OR IGNORE INTO customer_agent_publications (
            id, organization_id, agent_id, version_id, published_by
          ) VALUES (?, ?, ?, ?, ?)
        `, [crypto.randomUUID(), organizationId, agent.id, latest.id, userId]);
        await execute(transactionDb, `
          UPDATE customer_agents
          SET published_version_id = ?, published_at = CURRENT_TIMESTAMP,
            published_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND organization_id = ? AND status != 'archived'
        `, [latest.id, userId, agent.id, organizationId]);
      }
      const published = await queryOne(transactionDb, `
        SELECT a.id, a.name, a.description, a.system_prompt, a.first_message,
          latest.template_variables_json AS template_variables_json, a.status,
          a.created_by, a.created_at, a.updated_at, latest.version_number,
          current.version_number AS published_version_number, a.published_at,
          CASE WHEN latest.id IS NULL OR current.id IS NULL OR latest.id != current.id THEN 1 ELSE 0 END AS has_unpublished_changes
        FROM customer_agents a
        LEFT JOIN customer_agent_versions latest
          ON latest.agent_id = a.id AND latest.organization_id = a.organization_id
          AND latest.version_number = (
            SELECT MAX(v.version_number) FROM customer_agent_versions v
            WHERE v.agent_id = a.id AND v.organization_id = a.organization_id
          )
        LEFT JOIN customer_agent_versions current
          ON current.id = a.published_version_id AND current.agent_id = a.id
          AND current.organization_id = a.organization_id
        WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
      `, [agent.id, organizationId]);
      return {
        agent: withCustomerAgentConfiguration(published),
        published_version_id: latest.id,
      };
    });
  }

  async rollback({ organizationId, userId, agentId, versionNumber }) {
    return this.withTransaction(async (transactionDb) => {
      const agent = await queryOne(transactionDb, `
        SELECT id, organization_id, status FROM customer_agents
        WHERE id = ? AND organization_id = ? AND status != 'archived'
      `, [agentId, organizationId]);
      if (!agent) return { error: "customer_agent_not_found" };
      const source = await queryOne(transactionDb, `
        SELECT id, name, description, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ? AND version_number = ?
      `, [agentId, organizationId, versionNumber]);
      if (!source) return { error: "customer_agent_version_not_found" };
      const sourceKnowledgeBases = await queryAll(transactionDb, `
        SELECT knowledge_base_id FROM customer_agent_version_knowledge_bases
        WHERE organization_id = ? AND agent_id = ? AND agent_version_id = ?
        ORDER BY knowledge_base_id
      `, [organizationId, agentId, source.id]);
      const revision = await this.createSnapshot(transactionDb, {
        ...source,
        organization_id: organizationId,
        id: agent.id,
      }, userId, source.id, {
        knowledgeBaseIds: sourceKnowledgeBases.map((row) => row.knowledge_base_id),
      });
      await execute(transactionDb, `
        UPDATE customer_agents
        SET name = ?, description = ?, system_prompt = ?, first_message = ?, template_variables_json = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND organization_id = ? AND status != 'archived'
      `, [source.name, source.description, source.system_prompt, source.first_message, source.template_variables_json || "[]", agent.id, organizationId]);
      const restoredAgent = await queryOne(transactionDb, `
        SELECT a.id, a.name, a.description, a.system_prompt, a.first_message, a.template_variables_json, a.status,
          a.created_by, a.created_at, a.updated_at, a.published_at,
          published.version_number AS published_version_number
        FROM customer_agents a
        LEFT JOIN customer_agent_versions published
          ON published.id = a.published_version_id AND published.agent_id = a.id
          AND published.organization_id = a.organization_id
        WHERE a.id = ? AND a.organization_id = ?
      `, [agent.id, organizationId]);
      return {
        agent: withCustomerAgentConfiguration({
          ...restoredAgent,
          version_number: revision.version_number,
          has_unpublished_changes: 1,
        }),
        rolled_back_from_version: versionNumber,
      };
    });
  }
}

function createAgentVersionManager(options) {
  return new AgentVersionManager(options);
}

module.exports = {
  AgentVersionManager,
  createAgentVersionManager,
};
