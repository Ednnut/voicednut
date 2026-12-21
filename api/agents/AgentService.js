"use strict";

const crypto = require("crypto");
const { createAgentVersionManager } = require("./AgentVersionManager");
const { withCustomerAgentConfiguration } = require("./agentConfiguration");
const { inspectTemplateReferences, resolveTemplatePreview, validateTemplateVariables } = require("./templateVariables");

const CUSTOMER_AGENT_MUTABLE_FIELDS = Object.freeze({
  name: 80,
  description: 500,
  system_prompt: 12000,
  first_message: 1000,
});
const MAX_CUSTOMER_AGENT_CONFIG_BYTES = 16 * 1024;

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

function validateAgentRevision(version, agentId) {
  const result = validateAgentConfiguration({
    name: version.name,
    description: version.description ?? "",
    system_prompt: version.system_prompt,
    first_message: version.first_message,
  });
  const templateVariables = parseTemplateVariables(version.template_variables_json);
  const variableValidation = templateVariables === null
    ? { ok: false, code: "template_variables_invalid", message: "Stored template variable declarations are malformed" }
    : validateTemplateVariables(templateVariables);
  const references = variableValidation.ok
    ? [version.system_prompt, version.first_message].map((text) => inspectTemplateReferences(text, templateVariables))
    : [];
  const issues = result.ok ? [] : [{ code: result.code, path: "configuration", message: result.message }];
  if (!variableValidation.ok) issues.push({ code: variableValidation.code, path: "template_variables", message: variableValidation.message });
  if (variableValidation.ok) {
    for (const [index, reference] of references.entries()) {
      const path = index === 0 ? "system_prompt" : "first_message";
      for (const name of reference.unknown) issues.push({ code: "template_variable_reference_unknown", path, name });
      for (const referenceText of reference.invalid) issues.push({ code: "template_variable_reference_invalid", path, reference: referenceText });
    }
  }
  return {
    agent_id: agentId,
    version_id: version.id,
    version_number: version.version_number,
    valid: result.ok && variableValidation.ok && references.every((reference) => !reference.unknown.length && !reference.invalid.length),
    issues,
  };
}

function parseTemplateVariables(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === "") return [];
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function validateAgentConfiguration(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "validation_error", message: "A JSON request body is required" };
  }

  const unsupportedFields = Object.keys(body)
    .filter((field) => !Object.hasOwn(CUSTOMER_AGENT_MUTABLE_FIELDS, field) && field !== "template_variables");
  if (unsupportedFields.length) {
    return {
      ok: false,
      code: "agent_settings_unsupported",
      message: "Only name, description, system_prompt, first_message, and typed template_variables can be configured. Provider, language, voice, tool, integration, secret, status, and URL settings are not supported.",
    };
  }
  if (!Object.keys(body).length) {
    return { ok: false, code: "validation_error", message: "At least one agent field is required" };
  }

  const values = {};
  for (const [field, maxLength] of Object.entries(CUSTOMER_AGENT_MUTABLE_FIELDS)) {
    if (!Object.hasOwn(body, field)) continue;
    const rawValue = body[field];
    if (field === "description" && rawValue === null) {
      values[field] = "";
      continue;
    }
    if (typeof rawValue !== "string" || rawValue.trim().length > maxLength) {
      return {
        ok: false,
        code: "validation_error",
        message: `${field} is invalid or exceeds its ${maxLength} character limit`,
      };
    }
    values[field] = rawValue.trim();
  }

  if (Object.hasOwn(body, "template_variables")) {
    const variables = validateTemplateVariables(body.template_variables);
    if (!variables.ok) return variables;
    values.template_variables = variables.values;
  }

  if (!partial) {
    for (const field of ["name", "system_prompt", "first_message"]) {
      if (!Object.hasOwn(values, field)) {
        return { ok: false, code: "validation_error", message: `${field} is required` };
      }
    }
  }
  if (Object.hasOwn(values, "name") && values.name.length < 2) {
    return { ok: false, code: "validation_error", message: "name must contain 2 to 80 characters" };
  }
  if (Object.hasOwn(values, "system_prompt") && !values.system_prompt) {
    return { ok: false, code: "validation_error", message: "system_prompt is required" };
  }
  if (Object.hasOwn(values, "first_message") && !values.first_message) {
    return { ok: false, code: "validation_error", message: "first_message is required" };
  }
  if (!partial && !Object.hasOwn(values, "description")) values.description = "";

  const configBytes = Object.values(values)
    .reduce((total, value) => total + Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8"), 0);
  if (configBytes > MAX_CUSTOMER_AGENT_CONFIG_BYTES) {
    return {
      ok: false,
      code: "agent_configuration_too_large",
      message: `Agent configuration must be no larger than ${MAX_CUSTOMER_AGENT_CONFIG_BYTES} UTF-8 bytes`,
    };
  }
  return { ok: true, values };
}

class AgentService {
  constructor(options = {}) {
    if (typeof options.getDatabase !== "function" || typeof options.withTransaction !== "function") {
      throw new TypeError("AgentService requires database and transaction accessors");
    }
    this.getDatabase = options.getDatabase;
    this.withTransaction = options.withTransaction;
    this.versionManager = options.versionManager || createAgentVersionManager({
      getDatabase: this.getDatabase,
      withTransaction: this.withTransaction,
    });
  }

  getDb() {
    const database = this.getDatabase();
    return database?.db || database || null;
  }

  validateConfiguration(body, options) {
    return validateAgentConfiguration(body, options);
  }

  async list({ organizationId }) {
    const agents = await queryAll(this.getDb(), `
      SELECT a.id, a.name, a.description, a.system_prompt, a.first_message, a.template_variables_json, a.status,
        a.created_by, a.created_at, a.updated_at, latest.version_number,
        published.version_number AS published_version_number, a.published_at,
        CASE WHEN latest.id IS NULL OR published.id IS NULL OR latest.id != published.id THEN 1 ELSE 0 END AS has_unpublished_changes
      FROM customer_agents a
      LEFT JOIN customer_agent_versions latest
        ON latest.agent_id = a.id AND latest.organization_id = a.organization_id
        AND latest.version_number = (
          SELECT MAX(v.version_number) FROM customer_agent_versions v
          WHERE v.agent_id = a.id AND v.organization_id = a.organization_id
        )
      LEFT JOIN customer_agent_versions published
        ON published.id = a.published_version_id AND published.agent_id = a.id
        AND published.organization_id = a.organization_id
      WHERE a.organization_id = ? AND a.status != 'archived'
      ORDER BY a.created_at DESC, a.id DESC
    `, [organizationId]);
    return agents.map(withCustomerAgentConfiguration);
  }

  async get({ organizationId, agentId }) {
    const agent = await queryOne(this.getDb(), `
      SELECT a.id, a.name, a.description, a.system_prompt, a.first_message, a.template_variables_json, a.status,
        a.created_by, a.created_at, a.updated_at, latest.version_number,
        published.version_number AS published_version_number, a.published_at,
        CASE WHEN latest.id IS NULL OR published.id IS NULL OR latest.id != published.id THEN 1 ELSE 0 END AS has_unpublished_changes
      FROM customer_agents a
      LEFT JOIN customer_agent_versions latest
        ON latest.agent_id = a.id AND latest.organization_id = a.organization_id
        AND latest.version_number = (
          SELECT MAX(v.version_number) FROM customer_agent_versions v
          WHERE v.agent_id = a.id AND v.organization_id = a.organization_id
        )
      LEFT JOIN customer_agent_versions published
        ON published.id = a.published_version_id AND published.agent_id = a.id
        AND published.organization_id = a.organization_id
      WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
    `, [agentId, organizationId]);
    return withCustomerAgentConfiguration(agent);
  }

  async create({ organizationId, userId, values }) {
    return this.withTransaction(async (transactionDb) => {
      const id = crypto.randomUUID();
      await execute(transactionDb, `
        INSERT INTO customer_agents (
          id, organization_id, name, description, system_prompt, first_message, template_variables_json, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [id, organizationId, values.name, values.description || null, values.system_prompt, values.first_message, JSON.stringify(values.template_variables || []), userId]);
      const created = await queryOne(transactionDb, `
        SELECT id, organization_id, name, description, system_prompt, first_message, template_variables_json,
          status, created_by, created_at, updated_at
        FROM customer_agents WHERE id = ? AND organization_id = ?
      `, [id, organizationId]);
      const revision = await this.versionManager.createSnapshot(transactionDb, created, userId);
      return withCustomerAgentConfiguration({
        ...created,
        version_number: revision.version_number,
        published_version_number: null,
        published_at: null,
        has_unpublished_changes: 1,
      });
    });
  }

  async clone({ organizationId, userId, agentId }) {
    return this.withTransaction(async (transactionDb) => {
      const source = await queryOne(transactionDb, `
        SELECT id, organization_id, name, description, system_prompt, first_message, template_variables_json
        FROM customer_agents
        WHERE id = ? AND organization_id = ? AND status != 'archived'
      `, [agentId, organizationId]);
      if (!source) return null;

      const id = crypto.randomUUID();
      const name = `Copy of ${source.name}`.slice(0, CUSTOMER_AGENT_MUTABLE_FIELDS.name);
      await execute(transactionDb, `
        INSERT INTO customer_agents (
          id, organization_id, name, description, system_prompt, first_message, template_variables_json, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [id, organizationId, name, source.description, source.system_prompt, source.first_message, source.template_variables_json || "[]", userId]);
      const cloned = await queryOne(transactionDb, `
        SELECT id, organization_id, name, description, system_prompt, first_message, template_variables_json,
          status, created_by, created_at, updated_at
        FROM customer_agents WHERE id = ? AND organization_id = ?
      `, [id, organizationId]);
      const sourceKnowledgeBases = await queryAll(transactionDb, `
        SELECT l.knowledge_base_id
        FROM customer_agent_versions v
        JOIN customer_agent_version_knowledge_bases l
          ON l.agent_version_id = v.id AND l.agent_id = v.agent_id
          AND l.organization_id = v.organization_id
        WHERE v.organization_id = ? AND v.agent_id = ?
          AND v.version_number = (
            SELECT MAX(latest.version_number) FROM customer_agent_versions latest
            WHERE latest.organization_id = v.organization_id AND latest.agent_id = v.agent_id
          )
        ORDER BY l.knowledge_base_id
      `, [organizationId, source.id]);
      const revision = await this.versionManager.createSnapshot(transactionDb, cloned, userId, null, {
        knowledgeBaseIds: sourceKnowledgeBases.map((row) => row.knowledge_base_id),
      });
      return withCustomerAgentConfiguration({
        ...cloned,
        version_number: revision.version_number,
        published_version_number: null,
        published_at: null,
        has_unpublished_changes: 1,
      });
    });
  }

  async update({ organizationId, userId, agentId, values, expectedVersionNumber }) {
    const updates = [];
    const updateValues = [];
    for (const [column, value] of Object.entries(values)) {
      const storedValue = column === "template_variables" ? JSON.stringify(value) : value;
      const targetColumn = column === "template_variables" ? "template_variables_json" : column;
      updates.push(`${targetColumn} = ?`);
      updateValues.push(column === "description" ? value || null : storedValue);
    }
    updates.push("updated_at = CURRENT_TIMESTAMP");

    const sizeValues = [];
    const sizeExpressions = Object.keys(CUSTOMER_AGENT_MUTABLE_FIELDS).map((column) => {
      if (Object.hasOwn(values, column)) {
        sizeValues.push(column === "description" ? values[column] || null : values[column]);
        return column === "description"
          ? "length(CAST(COALESCE(?, '') AS BLOB))"
          : "length(CAST(? AS BLOB))";
      }
      return column === "description"
        ? "length(CAST(COALESCE(description, '') AS BLOB))"
        : `length(CAST(${column} AS BLOB))`;
    });
    if (Object.hasOwn(values, "template_variables")) {
      sizeExpressions.push("length(CAST(? AS BLOB))");
      sizeValues.push(JSON.stringify(values.template_variables));
    } else {
      sizeExpressions.push("length(CAST(template_variables_json AS BLOB))");
    }
    updateValues.push(agentId, organizationId);

    return this.withTransaction(async (transactionDb) => {
      const current = await queryOne(transactionDb, `
        SELECT a.id,
          (SELECT MAX(v.version_number) FROM customer_agent_versions v
            WHERE v.agent_id = a.id AND v.organization_id = a.organization_id) AS version_number
        FROM customer_agents a
        WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
      `, [agentId, organizationId]);
      if (!current) return { exists: false };

      const currentVersionNumber = Number(current.version_number) || 0;
      if (expectedVersionNumber === undefined || expectedVersionNumber === null) {
        return { exists: true, preconditionRequired: true, currentVersionNumber };
      }
      if (!Number.isSafeInteger(expectedVersionNumber) || expectedVersionNumber < 1) {
        return { exists: true, invalidExpectedVersion: true };
      }
      if (currentVersionNumber !== expectedVersionNumber) {
        return { exists: true, conflict: true, currentVersionNumber };
      }

      const result = await execute(transactionDb, `
        UPDATE customer_agents SET ${updates.join(", ")}
        WHERE id = ? AND organization_id = ? AND status != 'archived'
          AND (${sizeExpressions.join(" + ")}) <= ?
      `, [...updateValues, ...sizeValues, MAX_CUSTOMER_AGENT_CONFIG_BYTES]);
      if (!result.changes) {
        const exists = await queryOne(transactionDb, `
          SELECT id FROM customer_agents
          WHERE id = ? AND organization_id = ? AND status != 'archived'
        `, [agentId, organizationId]);
        return {
          exists: Boolean(exists),
          tooLarge: Boolean(exists),
          message: exists
            ? `Agent configuration must be no larger than ${MAX_CUSTOMER_AGENT_CONFIG_BYTES} UTF-8 bytes`
            : null,
        };
      }

      const agent = await queryOne(transactionDb, `
        SELECT a.id, a.organization_id, a.name, a.description, a.system_prompt, a.first_message, a.template_variables_json,
          a.status, a.created_by, a.created_at, a.updated_at, a.published_at,
          published.version_number AS published_version_number
        FROM customer_agents a
        LEFT JOIN customer_agent_versions published
          ON published.id = a.published_version_id AND published.agent_id = a.id
          AND published.organization_id = a.organization_id
        WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
      `, [agentId, organizationId]);
      const revision = await this.versionManager.createSnapshot(transactionDb, agent, userId);
      return {
        agent: withCustomerAgentConfiguration({
          ...agent,
          version_number: revision.version_number,
          has_unpublished_changes: 1,
        }),
      };
    });
  }

  async listVersions({ organizationId, agentId }) {
    return this.versionManager.list({ organizationId, agentId });
  }

  async compareRevisions({ organizationId, agentId, fromVersion, toVersion }) {
    const agent = await queryOne(this.getDb(), `
      SELECT id FROM customer_agents
      WHERE id = ? AND organization_id = ? AND status != 'archived'
    `, [agentId, organizationId]);
    if (!agent) return null;

    const versions = await queryAll(this.getDb(), `
      SELECT id, version_number, name, description, system_prompt, first_message, template_variables_json
      FROM customer_agent_versions
      WHERE agent_id = ? AND organization_id = ? AND version_number IN (?, ?)
    `, [agentId, organizationId, fromVersion, toVersion]);
    const byNumber = new Map(versions.map((version) => [Number(version.version_number), version]));
    const from = byNumber.get(fromVersion);
    const to = byNumber.get(toVersion);
    if (!from || !to) return null;

    const changes = {};
    for (const field of ["name", "description", "system_prompt", "first_message", "template_variables"]) {
      const before = field === "template_variables"
        ? parseTemplateVariables(from.template_variables_json)
        : from[field] ?? "";
      const after = field === "template_variables"
        ? parseTemplateVariables(to.template_variables_json)
        : to[field] ?? "";
      const equal = field === "template_variables"
        ? JSON.stringify(before) === JSON.stringify(after)
        : before === after;
      if (!equal) changes[field] = { from: before, to: after };
    }
    return {
      agent_id: agentId,
      from_version: { id: from.id, number: Number(from.version_number) },
      to_version: { id: to.id, number: Number(to.version_number) },
      changed_fields: Object.keys(changes),
      changes,
    };
  }

  async validateRevision({ organizationId, agentId, versionNumber = null }) {
    const agent = await queryOne(this.getDb(), `
      SELECT id FROM customer_agents
      WHERE id = ? AND organization_id = ? AND status != 'archived'
    `, [agentId, organizationId]);
    if (!agent) return null;

    const version = versionNumber === null
      ? await queryOne(this.getDb(), `
        SELECT id, version_number, name, description, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ?
        ORDER BY version_number DESC LIMIT 1
      `, [agentId, organizationId])
      : await queryOne(this.getDb(), `
        SELECT id, version_number, name, description, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ? AND version_number = ?
      `, [agentId, organizationId, versionNumber]);
    if (!version) return null;

    return validateAgentRevision(version, agentId);
  }

  async previewRevision({ organizationId, agentId, versionNumber = null, values = {} }) {
    const agent = await queryOne(this.getDb(), `
      SELECT id FROM customer_agents
      WHERE id = ? AND organization_id = ? AND status != 'archived'
    `, [agentId, organizationId]);
    if (!agent) return null;
    const version = versionNumber === null
      ? await queryOne(this.getDb(), `
        SELECT id, version_number, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ?
        ORDER BY version_number DESC LIMIT 1
      `, [agentId, organizationId])
      : await queryOne(this.getDb(), `
        SELECT id, version_number, system_prompt, first_message, template_variables_json
        FROM customer_agent_versions
        WHERE agent_id = ? AND organization_id = ? AND version_number = ?
      `, [agentId, organizationId, versionNumber]);
    if (!version) return null;
    const declarations = parseTemplateVariables(version.template_variables_json);
    if (declarations === null) return { error: "template_variables_invalid" };
    const systemPrompt = resolveTemplatePreview({ text: version.system_prompt, declarations, values });
    const greeting = resolveTemplatePreview({ text: version.first_message, declarations, values });
    return {
      agent_id: agentId,
      version_id: version.id,
      version_number: Number(version.version_number),
      valid: systemPrompt.ok && greeting.ok,
      system_prompt: systemPrompt.rendered,
      first_message: greeting.rendered,
      issues: [
        ...systemPrompt.issues.map((issue) => ({ ...issue, path: "system_prompt" })),
        ...greeting.issues.map((issue) => ({ ...issue, path: "first_message" })),
      ],
      resolved_variable_names: [...new Set([
        ...systemPrompt.resolved_variable_names,
        ...greeting.resolved_variable_names,
      ])],
      unresolved_secret_references: [...new Set([
        ...systemPrompt.unresolved_secret_references,
        ...greeting.unresolved_secret_references,
      ])],
    };
  }

  async publish({ organizationId, userId, agentId }) {
    return this.versionManager.publish({
      organizationId,
      userId,
      agentId,
      validateVersion: (version) => validateAgentRevision(version, agentId),
    });
  }

  async rollback({ organizationId, userId, agentId, versionNumber }) {
    return this.versionManager.rollback({ organizationId, userId, agentId, versionNumber });
  }

  async archive({ organizationId, agentId }) {
    const result = await execute(this.getDb(), `
      UPDATE customer_agents SET status = 'archived', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND organization_id = ? AND status != 'archived'
    `, [agentId, organizationId]);
    return result.changes > 0;
  }

  async getLatestVersionForCall({ organizationId, agentId }) {
    const agent = await queryOne(this.getDb(), `
      SELECT a.id, a.name, a.system_prompt, a.first_message, v.template_variables_json, a.updated_at,
        v.id AS customer_agent_version_id, v.version_number
      FROM customer_agents a
      JOIN customer_agent_versions v
        ON v.agent_id = a.id AND v.organization_id = a.organization_id
      WHERE a.id = ? AND a.organization_id = ? AND a.status != 'archived'
      ORDER BY v.version_number DESC LIMIT 1
    `, [agentId, organizationId]);
    return withCustomerAgentConfiguration(agent);
  }
}

function createAgentService(options) {
  return new AgentService(options);
}

module.exports = {
  AgentService,
  createAgentService,
  validateAgentConfiguration,
};
