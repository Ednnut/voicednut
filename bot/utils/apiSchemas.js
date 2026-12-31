'use strict';

const { z } = require('zod');

const personaPurposeSchema = z.object({
  id: z.string(),
  label: z.string(),
}).passthrough();

const runtimePersonaSchema = z.object({
  label: z.string(),
}).passthrough();

const personaListResponseSchema = z.object({
  success: z.literal(true),
  builtin: z.array(runtimePersonaSchema),
  custom: z.array(runtimePersonaSchema),
}).passthrough();

const createPersonaRequestSchema = z.object({
  slug: z.string().regex(/^[a-z0-9_-]{3,64}$/),
  label: z.string().min(1),
  purposes: z.array(personaPurposeSchema).min(1),
  description: z.string().nullable().optional(),
  default_purpose: z.string().nullable().optional(),
  default_emotion: z.string().nullable().optional(),
  default_urgency: z.string().nullable().optional(),
  default_technical_level: z.string().nullable().optional(),
  call_script_id: z.number().int().positive().nullable().optional(),
  sms_script_name: z.string().nullable().optional(),
  created_by: z.string().min(1),
}).strict();

const updatePersonaRequestSchema = z.object({
  description: z.string().nullable().optional(),
  default_purpose: z.string().nullable().optional(),
  default_emotion: z.string().nullable().optional(),
  default_urgency: z.string().nullable().optional(),
  default_technical_level: z.string().nullable().optional(),
  call_script_id: z.number().int().positive().nullable().optional(),
  sms_script_name: z.string().nullable().optional(),
  updated_by: z.string().min(1),
}).strict().refine((value) => Object.keys(value).length > 0, { message: 'At least one update field is required' });

const personaResponseSchema = z.object({
  success: z.literal(true),
  persona: runtimePersonaSchema,
}).passthrough();

const deletePersonaResponseSchema = z.object({
  success: z.literal(true),
  slug: z.string(),
}).passthrough();

module.exports = {
  personaListResponseSchema,
  createPersonaRequestSchema,
  updatePersonaRequestSchema,
  personaResponseSchema,
  deletePersonaResponseSchema,
};
