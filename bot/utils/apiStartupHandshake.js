'use strict';

const { z } = require('zod');

const MINIMUM_CONTRACT_MAJOR = 1;
const REQUIRED_CAPABILITIES = Object.freeze([
  'health', 'readiness', 'provider_status', 'outbound_call', 'call_timeline',
]);

const healthSchema = z.object({
  status: z.enum(['healthy', 'degraded', 'unhealthy']),
  timestamp: z.string().optional(),
}).passthrough();

const readinessSchema = z.object({
  status: z.string(),
  readiness: z.enum(['ready', 'degraded']).optional(),
}).passthrough();

const metaSchema = z.object({
  success: z.literal(true),
  contract_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  api_version: z.string().min(1).max(128),
  capabilities: z.array(z.string()).min(1),
}).strict();

function validateSchema(schema, data, label) {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const error = new Error(`API startup handshake returned invalid ${label} data`);
    error.code = `api_startup_${label}_invalid`;
    throw error;
  }
  return parsed.data;
}

function validateMetaContract(meta) {
  const major = Number(meta.contract_version.split('.')[0]);
  if (major !== MINIMUM_CONTRACT_MAJOR) {
    const error = new Error(`Incompatible API contract major ${major}`);
    error.code = 'api_contract_major_incompatible';
    throw error;
  }
  const missing = REQUIRED_CAPABILITIES.filter((capability) => !meta.capabilities.includes(capability));
  if (missing.length) {
    const error = new Error('API contract is missing required capabilities');
    error.code = 'api_required_capability_missing';
    throw error;
  }
}

/** @param {{ get: Function }} transport @param {string} apiUrl */
async function validateApiStartupHandshake(transport, apiUrl) {
  const root = String(apiUrl || '').replace(/\/+$/, '');
  if (!root) {
    const error = new Error('Canonical API_URL is missing');
    error.code = 'api_url_missing';
    throw error;
  }

  const healthResponse = await transport.get(null, `${root}/health`, {
    timeout: 5000,
    retry: { retries: 0 },
  });
  const health = validateSchema(healthSchema, healthResponse?.data, 'health');
  if (health.status !== 'healthy') {
    const error = new Error(`API health is ${health.status}`);
    error.code = 'api_health_not_healthy';
    throw error;
  }

  let readiness;
  try {
    const readyResponse = await transport.get(null, `${root}/ready`, {
      timeout: 8000,
      retry: { retries: 0 },
    });
    readiness = validateSchema(readinessSchema, readyResponse?.data, 'readiness');
  } catch (error) {
    if (!error?.response?.data) throw error;
    readiness = validateSchema(readinessSchema, error.response.data, 'readiness');
  }

  const metaResponse = await transport.get(null, `${root}/api/v1/meta`, {
    timeout: 8000,
    retry: { retries: 0 },
  });
  const meta = validateSchema(metaSchema, metaResponse?.data, 'metadata');
  validateMetaContract(meta);
  return {
    contractVersion: meta.contract_version,
    apiVersion: meta.api_version,
    capabilities: [...meta.capabilities],
    healthStatus: health.status,
    readinessStatus: readiness.readiness || readiness.status,
  };
}

module.exports = { MINIMUM_CONTRACT_MAJOR, REQUIRED_CAPABILITIES, validateApiStartupHandshake };
