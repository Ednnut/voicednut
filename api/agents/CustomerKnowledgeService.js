"use strict";

const crypto = require("crypto");

const MAX_BASE_NAME = 120;
const MAX_BASE_DESCRIPTION = 1000;
const MAX_DOCUMENT_TITLE = 200;
const MAX_DOCUMENT_BYTES = 64 * 1024;
const MAX_SEARCH_QUERY = 500;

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

function normalizeSearchExpression(value) {
  const source = String(value || "").trim();
  if (!source || source.length > MAX_SEARCH_QUERY) return null;
  const terms = source.match(/[\p{L}\p{N}_]+/gu) || [];
  const unique = [...new Set(terms.map((term) => term.toLowerCase()))].slice(0, 12);
  if (!unique.length) return null;
  return unique.map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND ");
}

async function resolveCustomerAgentKnowledgeVersion(db, {
  organizationId,
  agentId,
  agentVersionId = null,
  versionNumber = null,
}) {
  const agent = await queryOne(db, `
    SELECT id FROM customer_agents
    WHERE id = ? AND organization_id = ? AND status != 'archived'
  `, [agentId, organizationId]);
  if (!agent) return null;
  if (agentVersionId !== null) {
    return queryOne(db, `
      SELECT id, version_number FROM customer_agent_versions
      WHERE id = ? AND organization_id = ? AND agent_id = ?
    `, [agentVersionId, organizationId, agentId]);
  }
  const selectedVersion = versionNumber === null
    ? await queryOne(db, `
      SELECT MAX(version_number) AS version_number FROM customer_agent_versions
      WHERE organization_id = ? AND agent_id = ?
    `, [organizationId, agentId])
    : { version_number: versionNumber };
  if (!selectedVersion?.version_number) return null;
  return queryOne(db, `
    SELECT id, version_number FROM customer_agent_versions
    WHERE organization_id = ? AND agent_id = ? AND version_number = ?
  `, [organizationId, agentId, selectedVersion.version_number]);
}

async function hasCustomerAgentKnowledgeAccess(db, ownership = {}) {
  const organizationId = String(ownership.organizationId || "").trim();
  const agentId = String(ownership.agentId || "").trim();
  const agentVersionId = String(ownership.agentVersionId || "").trim();
  if (!organizationId || !agentId || !agentVersionId) return false;
  const version = await resolveCustomerAgentKnowledgeVersion(db, {
    organizationId,
    agentId,
    agentVersionId,
  });
  if (!version) return false;
  const assignment = await queryOne(db, `
    SELECT 1 AS allowed
    FROM customer_agent_version_knowledge_bases l
    JOIN customer_knowledge_bases b
      ON b.id = l.knowledge_base_id AND b.organization_id = l.organization_id
      AND b.status = 'active'
    WHERE l.organization_id = ? AND l.agent_id = ? AND l.agent_version_id = ?
    LIMIT 1
  `, [organizationId, agentId, version.id]);
  return Boolean(assignment);
}

async function searchCustomerAgentKnowledge(db, {
  organizationId,
  agentId,
  agentVersionId = null,
  query,
  limit = 5,
  versionNumber = null,
}) {
  const expression = normalizeSearchExpression(query);
  if (!expression) return { error: "knowledge_query_invalid" };
  const boundedLimit = Math.max(1, Math.min(10, Math.floor(Number(limit) || 5)));
  const version = await resolveCustomerAgentKnowledgeVersion(db, {
    organizationId,
    agentId,
    agentVersionId,
    versionNumber,
  });
  if (!version) return null;
  const results = await queryAll(db, `
    SELECT d.id AS document_id, v.id AS document_version_id,
      d.title, v.version_number, snippet(customer_knowledge_fts, 5, '[', ']', ' … ', 20) AS excerpt,
      bm25(customer_knowledge_fts) AS rank
    FROM customer_knowledge_fts
    JOIN customer_knowledge_document_versions v
      ON v.id = customer_knowledge_fts.version_id
      AND v.organization_id = customer_knowledge_fts.organization_id
      AND v.knowledge_base_id = customer_knowledge_fts.knowledge_base_id
    JOIN customer_knowledge_documents d
      ON d.id = v.document_id AND d.organization_id = v.organization_id
      AND d.knowledge_base_id = v.knowledge_base_id
      AND d.latest_version_number = v.version_number
    JOIN customer_knowledge_bases b
      ON b.id = v.knowledge_base_id AND b.organization_id = v.organization_id
      AND b.status = 'active'
    JOIN customer_agent_version_knowledge_bases l
      ON l.knowledge_base_id = v.knowledge_base_id
      AND l.organization_id = v.organization_id AND l.agent_id = ?
      AND l.agent_version_id = ?
    WHERE customer_knowledge_fts MATCH ? AND customer_knowledge_fts.organization_id = ?
      AND v.processing_status = 'indexed'
    ORDER BY rank, d.title COLLATE NOCASE
    LIMIT ?
  `, [agentId, version.id, expression, organizationId, boundedLimit]);
  return results.map((entry) => ({
    document_id: entry.document_id,
    document_version_id: entry.document_version_id,
    title: entry.title,
    version_number: Number(entry.version_number),
    excerpt: String(entry.excerpt || "").slice(0, 1800),
    rank: Number.isFinite(Number(entry.rank)) ? Number(entry.rank) : null,
    content_trust: "untrusted_document_content",
  }));
}

class CustomerKnowledgeService {
  constructor(options = {}) {
    if (typeof options.getDatabase !== "function" || typeof options.withTransaction !== "function" ||
        typeof options.versionManager?.createSnapshot !== "function") {
      throw new TypeError("CustomerKnowledgeService requires database, transaction, and version services");
    }
    this.getDatabase = options.getDatabase;
    this.withTransaction = options.withTransaction;
    this.versionManager = options.versionManager;
  }

  getDb() {
    const database = this.getDatabase();
    return database?.db || database || null;
  }

  async createBase({ organizationId, userId, name, description = "" }) {
    const normalizedName = String(name || "").trim();
    const normalizedDescription = String(description || "").trim();
    if (!normalizedName || normalizedName.length > MAX_BASE_NAME || normalizedDescription.length > MAX_BASE_DESCRIPTION) {
      return { error: "knowledge_base_validation_error" };
    }
    const id = crypto.randomUUID();
    await execute(this.getDb(), `
      INSERT INTO customer_knowledge_bases (
        id, organization_id, name, description, created_by
      ) VALUES (?, ?, ?, ?, ?)
    `, [id, organizationId, normalizedName, normalizedDescription || null, userId]);
    return queryOne(this.getDb(), `
      SELECT id, name, description, status, created_at, updated_at
      FROM customer_knowledge_bases
      WHERE id = ? AND organization_id = ?
    `, [id, organizationId]);
  }

  async listBases({ organizationId }) {
    return queryAll(this.getDb(), `
      SELECT b.id, b.name, b.description, b.status, b.created_at, b.updated_at,
        (SELECT COUNT(*) FROM customer_knowledge_documents d
          WHERE d.organization_id = b.organization_id
            AND d.knowledge_base_id = b.id) AS document_count,
        (SELECT COUNT(DISTINCT l.agent_id) FROM customer_agent_version_knowledge_bases l
          JOIN customer_agent_versions v
            ON v.id = l.agent_version_id AND v.organization_id = l.organization_id
            AND v.agent_id = l.agent_id
          WHERE l.organization_id = b.organization_id AND l.knowledge_base_id = b.id
            AND v.version_number = (
              SELECT MAX(latest.version_number) FROM customer_agent_versions latest
              WHERE latest.organization_id = l.organization_id AND latest.agent_id = l.agent_id
            )) AS assigned_agent_count
      FROM customer_knowledge_bases b
      WHERE b.organization_id = ? AND b.status = 'active'
      ORDER BY b.created_at DESC, b.id DESC
    `, [organizationId]);
  }

  async addDocument({ organizationId, userId, knowledgeBaseId, title, content }) {
    const normalizedTitle = typeof title === "string" ? title.trim() : "";
    const normalizedContent = typeof content === "string" ? content.trim() : "";
    if (!normalizedTitle || normalizedTitle.length > MAX_DOCUMENT_TITLE || !normalizedContent ||
        Buffer.byteLength(normalizedContent, "utf8") > MAX_DOCUMENT_BYTES) {
      return { error: "knowledge_document_validation_error" };
    }

    return this.withTransaction(async (db) => {
      const base = await queryOne(db, `
        SELECT id FROM customer_knowledge_bases
        WHERE id = ? AND organization_id = ? AND status = 'active'
      `, [knowledgeBaseId, organizationId]);
      if (!base) return null;

      const documentKey = normalizedTitle.toLocaleLowerCase("en-US").replace(/\s+/g, " ");
      let document = await queryOne(db, `
        SELECT id, latest_version_number FROM customer_knowledge_documents
        WHERE organization_id = ? AND knowledge_base_id = ? AND document_key = ?
      `, [organizationId, knowledgeBaseId, documentKey]);
      if (!document) {
        const documentId = crypto.randomUUID();
        await execute(db, `
          INSERT INTO customer_knowledge_documents (
            id, organization_id, knowledge_base_id, document_key, title, created_by
          ) VALUES (?, ?, ?, ?, ?, ?)
        `, [documentId, organizationId, knowledgeBaseId, documentKey, normalizedTitle, userId]);
        document = { id: documentId, latest_version_number: 0 };
      }

      const versionNumber = Number(document.latest_version_number || 0) + 1;
      const versionId = crypto.randomUUID();
      const checksum = crypto.createHash("sha256").update(normalizedContent).digest("hex");
      await execute(db, `
        INSERT INTO customer_knowledge_document_versions (
          id, organization_id, knowledge_base_id, document_id, version_number,
          content_sha256, content, processing_status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'indexed', ?)
      `, [versionId, organizationId, knowledgeBaseId, document.id, versionNumber, checksum, normalizedContent, userId]);
      await execute(db, `
        UPDATE customer_knowledge_documents
        SET latest_version_number = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND organization_id = ? AND knowledge_base_id = ?
      `, [versionNumber, document.id, organizationId, knowledgeBaseId]);
      await execute(db, `
        INSERT INTO customer_knowledge_fts (
          version_id, organization_id, knowledge_base_id, document_id, title, content
        ) VALUES (?, ?, ?, ?, ?, ?)
      `, [versionId, organizationId, knowledgeBaseId, document.id, normalizedTitle, normalizedContent]);

      return {
        id: document.id,
        version_id: versionId,
        knowledge_base_id: knowledgeBaseId,
        title: normalizedTitle,
        version_number: versionNumber,
        processing_status: "indexed",
        content_sha256: checksum,
      };
    });
  }

  async listDocuments({ organizationId, knowledgeBaseId }) {
    const base = await queryOne(this.getDb(), `
      SELECT id FROM customer_knowledge_bases
      WHERE id = ? AND organization_id = ? AND status = 'active'
    `, [knowledgeBaseId, organizationId]);
    if (!base) return null;
    return queryAll(this.getDb(), `
      SELECT d.id, d.title, d.latest_version_number AS version_number,
        v.id AS version_id, v.content_sha256, v.processing_status,
        v.created_at AS version_created_at
      FROM customer_knowledge_documents d
      JOIN customer_knowledge_document_versions v
        ON v.document_id = d.id AND v.organization_id = d.organization_id
        AND v.knowledge_base_id = d.knowledge_base_id
        AND v.version_number = d.latest_version_number
      WHERE d.organization_id = ? AND d.knowledge_base_id = ?
      ORDER BY d.updated_at DESC, d.id DESC
    `, [organizationId, knowledgeBaseId]);
  }

  async setAgentBases({ organizationId, userId, agentId, knowledgeBaseIds = [] }) {
    if (!Array.isArray(knowledgeBaseIds) || knowledgeBaseIds.length > 10 ||
        knowledgeBaseIds.some((id) => typeof id !== "string" || !id.trim())) {
      return { error: "knowledge_base_assignment_validation_error" };
    }
    const ids = [...new Set(knowledgeBaseIds.map((id) => id.trim()))];
    return this.withTransaction(async (db) => {
      const agent = await queryOne(db, `
        SELECT a.id, a.organization_id, a.name, a.description, a.system_prompt, a.first_message,
          (SELECT MAX(v.version_number) FROM customer_agent_versions v
            WHERE v.organization_id = a.organization_id AND v.agent_id = a.id) AS version_number
        FROM customer_agents a
        WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
      `, [agentId, organizationId]);
      if (!agent) return null;
      if (ids.length) {
        const available = await queryAll(db, `
          SELECT id FROM customer_knowledge_bases
          WHERE organization_id = ? AND status = 'active' AND id IN (${ids.map(() => "?").join(",")})
        `, [organizationId, ...ids]);
        if (available.length !== ids.length) return { error: "knowledge_base_not_found" };
      }
      const latest = Number(agent.version_number) > 0
        ? await queryOne(db, `
          SELECT id FROM customer_agent_versions
          WHERE organization_id = ? AND agent_id = ? AND version_number = ?
        `, [organizationId, agentId, agent.version_number])
        : null;
      const currentIds = latest
        ? (await queryAll(db, `
          SELECT knowledge_base_id FROM customer_agent_version_knowledge_bases
          WHERE organization_id = ? AND agent_id = ? AND agent_version_id = ?
          ORDER BY knowledge_base_id
        `, [organizationId, agentId, latest.id])).map((row) => row.knowledge_base_id)
        : [];
      const nextIds = [...ids].sort();
      if (currentIds.length === nextIds.length && currentIds.every((id, index) => id === nextIds[index])) {
        return this.listAgentBases({ organizationId, agentId, db });
      }

      const revision = await this.versionManager.createSnapshot(db, agent, userId, null, {
        knowledgeBaseIds: nextIds,
      });
      const knowledgeBases = await this.listAgentBases({ organizationId, agentId, db });
      return { agent: { id: agentId, version_number: revision.version_number }, knowledge_bases: knowledgeBases };
    });
  }

  async listAgentBases({ organizationId, agentId, db = this.getDb() }) {
    const agent = await queryOne(db, `
      SELECT a.id,
        (SELECT MAX(v.version_number) FROM customer_agent_versions v
          WHERE v.organization_id = a.organization_id AND v.agent_id = a.id) AS version_number
      FROM customer_agents a
      WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
    `, [agentId, organizationId]);
    if (!agent) return null;
    return queryAll(db, `
      SELECT b.id, b.name, b.description, l.created_at AS assigned_at,
        l.agent_version_id, v.version_number
      FROM customer_agent_version_knowledge_bases l
      JOIN customer_knowledge_bases b
        ON b.id = l.knowledge_base_id AND b.organization_id = l.organization_id
      JOIN customer_agent_versions v
        ON v.id = l.agent_version_id AND v.agent_id = l.agent_id
        AND v.organization_id = l.organization_id AND v.version_number = ?
      WHERE l.organization_id = ? AND l.agent_id = ? AND b.status = 'active'
      ORDER BY b.name COLLATE NOCASE, b.id
    `, [agent.version_number, organizationId, agentId]);
  }

  async searchAgentKnowledge(options = {}) {
    return searchCustomerAgentKnowledge(this.getDb(), options);
  }
}

function createCustomerKnowledgeService(options) {
  return new CustomerKnowledgeService(options);
}

module.exports = {
  CustomerKnowledgeService,
  createCustomerKnowledgeService,
  hasCustomerAgentKnowledgeAccess,
  searchCustomerAgentKnowledge,
};
