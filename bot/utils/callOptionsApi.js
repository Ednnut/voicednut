'use strict';

const { z } = require('zod');

const CatalogPageSchema = z.object({
  items: z.array(z.unknown()),
  total: z.number().int().nonnegative(),
  next_cursor: z.string().nullable(),
});

const CallOptionsResponseSchema = z.object({
  success: z.literal(true),
  provider: z.string().min(1),
  active_provider: z.string().min(1),
  readiness: z.enum(['ready', 'warning', 'unknown']),
  caller_ids: z.array(z.unknown()),
  quota: z.unknown().nullable(),
  capabilities: z.record(z.string(), z.unknown()),
  agents: CatalogPageSchema.extend({
    default_agent_id: z.string().nullable(),
    stale: z.boolean(),
  }),
  scripts: CatalogPageSchema,
  recommended: z.object({
    agent_id: z.string().nullable(),
    script_id: z.union([z.string(), z.number()]).nullable(),
  }),
  recent: z.array(z.unknown()),
  favorites: z.array(z.unknown()),
  operator_preferences: z.object({
    layout: z.enum(['compact', 'expanded']),
    transcript_turns: z.number().int().min(0).max(5),
    notification_level: z.string(),
    language: z.string(),
  }),
}).passthrough();

/**
 * @param {{ get: (ctx: null, url: string, options: object) => Promise<{ data: unknown }> }} transport
 * @param {string} apiUrl
 * @param {Record<string, string>} headers
 */
async function getCallOptions(transport, apiUrl, headers) {
  const response = await transport.get(null, `${String(apiUrl || '').replace(/\/+$/, '')}/api/v1/call-options`, {
    timeout: 15000,
    headers,
    responseSchema: CallOptionsResponseSchema,
  });
  return response.data;
}

module.exports = {
  CallOptionsResponseSchema,
  getCallOptions,
};
