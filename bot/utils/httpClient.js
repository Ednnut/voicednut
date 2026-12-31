const axios = require('axios');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const config = require('../config');
const { attachHmacAuth } = require('./apiAuth');
const { getAdminTokenForTelegramUser } = require('./releaseApprovalApi');

const DEFAULT_TIMEOUT_MS = 12000;
const ADMIN_HEADER = 'x-admin-token';
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_RESET_TIMEOUT_MS = 15000;
const circuitBreakers = new Map();
const ADMIN_ORIGINS = new Set();
try {
  if (config.apiUrl) {
    ADMIN_ORIGINS.add(new URL(config.apiUrl).origin);
  }
} catch (_) {}

/**
 * @typedef {{ retries?: number, baseDelayMs?: number, maxDelayMs?: number, jitterRatio?: number, retryOn?: (error: any) => boolean }} ApiRetryOptions
 * @typedef {{ safeParse: (value: unknown) => { success: true, data: unknown } | { success: false, error?: { issues?: Array<{ path?: unknown[] }> } } }} ApiRuntimeSchema
 * @typedef {{ timeout?: number, headers?: Record<string, string>, params?: Record<string, unknown>, signal?: AbortSignal, admin?: boolean, retry?: ApiRetryOptions, requestSchema?: ApiRuntimeSchema, responseSchema?: ApiRuntimeSchema }} ApiRequestOptions
 * @typedef {{ data: any, status?: number, headers?: Record<string, any> }} ApiResponse
 */
attachHmacAuth(axios, {
  secret: config.apiAuth?.hmacSecret,
  allowedOrigins: ADMIN_ORIGINS,
  defaultBaseUrl: config.apiUrl,
});

if (!axios.defaults.httpAgent) {
  axios.defaults.httpAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 64,
    maxFreeSockets: 16,
  });
}
if (!axios.defaults.httpsAgent) {
  axios.defaults.httpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 64,
    maxFreeSockets: 16,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** @param {() => Promise<any>} fn @param {ApiRetryOptions} [options] */
async function withRetry(fn, options = {}) {
  const {
    retries = 2,
    baseDelayMs = 300,
    maxDelayMs = 3000,
    jitterRatio = 0.2,
    retryOn = (error) => {
      if (!error) return false;
      if (error.code && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNABORTED'].includes(error.code)) {
        return true;
      }
      const status = error.response?.status;
      if (status === 429) return true;
      return status >= 500 && status < 600;
    }
  } = options;

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      attempt += 1;
      if (attempt > retries || !retryOn(error)) {
        throw error;
      }
      const retryAfter = Number(error?.response?.headers?.['retry-after']);
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const baseDelay = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : expDelay;
      const jitter = baseDelay * jitterRatio * (Math.random() * 2 - 1);
      const delay = Math.max(0, Math.round(baseDelay + jitter));
      await sleep(delay);
    }
  }
}

function sanitizeUrl(url = '') {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch (_) {
    return String(url || '');
  }
}

function shouldAttachAdmin(url) {
  if (!url) return false;
  try {
    const origin = new URL(url).origin;
    return ADMIN_ORIGINS.has(origin);
  } catch (_) {
    return false;
  }
}

function withAdminHeader(headers = {}, enableAdmin = true, ctx = null) {
  const merged = { ...headers };
  if (enableAdmin && !merged[ADMIN_HEADER]) {
    const token = getAdminTokenForTelegramUser(
      config.admin?.namedApiTokensByTelegramUserId,
      ctx?.from?.id,
      config.admin?.apiToken,
    );
    if (token) merged[ADMIN_HEADER] = token;
  }
  return merged;
}

/** @param {ApiRequestOptions} [options] @param {string} [url] @param {{ from?: { id?: number | string } } | null} [ctx] */
function normalizeOptions(options = {}, url, ctx = null) {
  const enableAdmin = options.admin !== false && shouldAttachAdmin(url);
  const headers = withAdminHeader(options.headers || {}, enableAdmin, ctx);
  if (!headers['x-request-id']) {
    headers['x-request-id'] = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex');
  }
  if (!headers['x-correlation-id']) headers['x-correlation-id'] = headers['x-request-id'];
  const timeout = Number.isFinite(options.timeout) ? options.timeout : DEFAULT_TIMEOUT_MS;
  return {
    ...options,
    headers,
    timeout
  };
}

function extractRequestId(error) {
  return (
    error?.response?.headers?.['x-request-id'] ||
    error?.response?.headers?.['x-requestid'] ||
    error?.response?.data?.request_id ||
    error?.response?.data?.requestId ||
    null
  );
}

function getRequestId(error) {
  const value = extractRequestId(error) ||
    error?.apiContext?.requestId ||
    error?.config?.headers?.['x-request-id'] ||
    error?.config?.headers?.['X-Request-Id'];
  if (!value) return null;
  const requestId = String(value).trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 80);
  return requestId || null;
}

function mapErrorToUserMessage(error) {
  if (error?.code === 'api_circuit_open') {
    return 'The API is temporarily unavailable. Wait briefly before trying again.';
  }
  const apiCode = String(error?.response?.data?.code || error?.response?.data?.error || '');
  if (['outbound_call_outcome_unknown', 'speko_outcome_unknown', 'outbound_persistence_failed'].includes(apiCode)) {
    return 'The call may have been placed, but confirmation is uncertain. Do not retry or create another call until an administrator reconciles the outcome.';
  }
  if (apiCode === 'idempotency_conflict') {
    return 'This call key is already bound to a different request. Check call history before creating a new call.';
  }
  if (apiCode === 'idempotency_failed') {
    return 'This call key has a recorded failure. No new call was submitted. Review call history, then use a new key only for an explicit new attempt.';
  }
  if (apiCode === 'idempotency_in_progress') {
    return 'This call request is still processing. Wait and check call history before creating another call.';
  }
  const status = error?.response?.status;
  if (status === 401 || status === 403) {
    return 'Not authorized. Check the ADMIN token / API secret.';
  }
  if (status === 404) {
    return 'API endpoint not found.';
  }
  if (status === 422) {
    return 'Invalid request. Please review the inputs.';
  }
  if (status === 429) {
    return 'Rate limited by the API. Please try again shortly.';
  }
  if (status >= 500) {
    return 'API error. Please try again.';
  }
  if (error?.code === 'ECONNABORTED') {
    return 'API timeout. Please try again.';
  }
  if (error?.request && !error?.response) {
    return 'API unreachable. Please check the server and network.';
  }
  return 'API request failed. Please try again.';
}

function enrichError(error, context = {}) {
  if (!error || typeof error !== 'object') {
    return error;
  }
  const requestId = getRequestId(error) || context.requestId || null;
  const status = error?.response?.status;
  const method = context.method || error?.config?.method?.toUpperCase() || 'GET';
  const url = sanitizeUrl(context.url || error?.config?.url || '');
  error.userMessage = error.userMessage || mapErrorToUserMessage(error);
  error.apiContext = {
    method,
    url,
    status,
    requestId
  };
  return error;
}

function logError(error, context = {}) {
  const enriched = enrichError(error, context);
  const apiContext = enriched?.apiContext || {};
  console.error('API request failed', apiContext);
}

function getUserMessage(error, fallback = 'API request failed.') {
  if (!error) return fallback;
  const message = error.userMessage || mapErrorToUserMessage(error) || fallback;
  const requestId = getRequestId(error);
  return requestId ? `${message}\nSupport reference: ${requestId}` : message;
}

function getRetryOptions(method, retry) {
  if (['get', 'head', 'options'].includes(String(method || '').toLowerCase())) {
    return retry;
  }
  return { retries: 0 };
}

function isTransientFailure(error) {
  const status = error?.response?.status;
  return Boolean(
    (status >= 500 && status < 600) ||
    ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNABORTED'].includes(error?.code),
  );
}

function makeCircuitOpenError() {
  const error = new Error('API circuit breaker is open');
  error.code = 'api_circuit_open';
  return error;
}

async function withCircuitBreaker(url, operation) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch (_) {
    return operation();
  }
  const now = Date.now();
  const state = circuitBreakers.get(origin);
  if (state?.openUntil > now) throw makeCircuitOpenError();
  if (state?.openUntil && state.probeInFlight) throw makeCircuitOpenError();
  if (state?.openUntil) state.probeInFlight = true;

  try {
    const result = await operation();
    circuitBreakers.delete(origin);
    return result;
  } catch (error) {
    if (isTransientFailure(error)) {
      const next = state || { failures: 0, openUntil: 0, probeInFlight: false };
      next.failures += 1;
      next.probeInFlight = false;
      if (next.failures >= CIRCUIT_FAILURE_THRESHOLD) {
        next.openUntil = Date.now() + CIRCUIT_RESET_TIMEOUT_MS;
      }
      circuitBreakers.set(origin, next);
    } else if (state?.openUntil) {
      circuitBreakers.delete(origin);
    }
    throw error;
  }
}

/** @param {ApiRuntimeSchema | undefined | null} schema @param {unknown} value @param {'request' | 'response'} kind @returns {unknown} */
function validateApiValue(schema, value, kind) {
  if (schema === undefined || schema === null) return value;
  if (!schema || typeof schema.safeParse !== 'function') {
    const error = new TypeError(`${kind} schema must provide safeParse()`);
    error.code = 'api_schema_invalid';
    throw error;
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const error = new Error(`API ${kind} validation failed`);
  error.code = `api_${kind}_validation_failed`;
  error.field_paths = Array.isArray(parsed.error?.issues)
    ? parsed.error.issues.slice(0, 20).map((issue) => Array.isArray(issue.path)
      ? issue.path.map((part) => String(part).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)).join('.')
      : '').filter(Boolean)
    : [];
  throw error;
}

/** @param {'get' | 'post' | 'put' | 'patch' | 'delete'} method @param {{ from?: { id?: number | string } } | null} ctx @param {string} url @param {unknown} data @param {ApiRequestOptions} [options] @returns {Promise<ApiResponse>} */
async function request(method, ctx, url, data, options = {}) {
  method = String(method || 'get').toLowerCase();
  const normalized = normalizeOptions(options, url, ctx);
  const { retry, requestSchema, responseSchema, ...axiosOptions } = normalized;
  const retryOptions = getRetryOptions(method, retry);
  const validatedData = validateApiValue(requestSchema, data, 'request');
  try {
    let response;
    if (method === 'get') {
      response = await withCircuitBreaker(url, () => withRetry(() => axios.get(url, axiosOptions), retryOptions));
    } else if (method === 'delete') {
      response = await withCircuitBreaker(url, () => withRetry(() => axios.delete(url, axiosOptions), retryOptions));
    } else if (method === 'put') {
      response = await withCircuitBreaker(url, () => withRetry(() => axios.put(url, validatedData, axiosOptions), retryOptions));
    } else if (method === 'patch') {
      response = await withCircuitBreaker(url, () => withRetry(() => axios.patch(url, validatedData, axiosOptions), retryOptions));
    } else {
      response = await withCircuitBreaker(url, () => withRetry(() => axios.post(url, validatedData, axiosOptions), retryOptions));
    }
    if (responseSchema) response.data = validateApiValue(responseSchema, response.data, 'response');
    return response;
  } catch (error) {
    const requestContext = {
      method: method.toUpperCase(),
      url,
      requestId: normalized.headers['x-request-id'],
    };
    logError(error, requestContext);
    const enriched = enrichError(error, requestContext);
    if (enriched?.userMessage && typeof enriched.message === 'string' && /request failed/i.test(enriched.message)) {
      enriched.message = enriched.userMessage;
    }
    throw enriched;
  }
}

/** @param {{ from?: { id?: number | string } } | null} ctx @param {string} url @param {ApiRequestOptions} [options] @returns {Promise<ApiResponse>} */
async function get(ctx, url, options = {}) {
  return request('get', ctx, url, null, options);
}

/** @param {{ from?: { id?: number | string } } | null} ctx @param {string} url @param {unknown} data @param {ApiRequestOptions} [options] @returns {Promise<ApiResponse>} */
async function post(ctx, url, data, options = {}) {
  return request('post', ctx, url, data, options);
}

/** @param {{ from?: { id?: number | string } } | null} ctx @param {string} url @param {unknown} data @param {ApiRequestOptions} [options] @returns {Promise<ApiResponse>} */
async function put(ctx, url, data, options = {}) {
  return request('put', ctx, url, data, options);
}

/** @param {{ from?: { id?: number | string } } | null} ctx @param {string} url @param {ApiRequestOptions} [options] @returns {Promise<ApiResponse>} */
async function del(ctx, url, options = {}) {
  return request('delete', ctx, url, null, options);
}

module.exports = {
  withRetry,
  getUserMessage,
  getRequestId,
  getRetryOptions,
  withCircuitBreaker,
  resetCircuitBreakers: () => circuitBreakers.clear(),
  mapErrorToUserMessage,
  sanitizeUrl,
  get,
  post,
  put,
  del,
  request
};
