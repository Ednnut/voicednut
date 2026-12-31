'use strict';

const VALID_SLUG = /^[a-z0-9_-]{3,64}$/;
const MUTABLE_FIELDS = new Set([
  'description',
  'default_purpose',
  'default_emotion',
  'default_urgency',
  'default_technical_level',
  'call_script_id',
  'sms_script_name',
]);

function normalizeCreatePersona(body = {}) {
  const slug = String(body.slug || '').trim().toLowerCase();
  const label = String(body.label || '').trim();
  if (!VALID_SLUG.test(slug)) return { error: 'slug must contain 3-64 lowercase letters, numbers, hyphens, or underscores' };
  if (!label) return { error: 'label is required' };
  if (!Array.isArray(body.purposes)) return { error: 'purposes must be an array' };
  const purposes = [];
  for (const purpose of body.purposes) {
    if (!purpose || typeof purpose !== 'object' || Array.isArray(purpose)) return { error: 'purposes entries must be objects' };
    const id = String(purpose.id || '').trim();
    const purposeLabel = String(purpose.label || '').trim();
    if (!id || !purposeLabel) return { error: 'each purpose requires an id and label' };
    const normalizedPurpose = { id, label: purposeLabel };
    for (const [field, outputField] of [
      ['defaultEmotion', 'defaultEmotion'],
      ['defaultUrgency', 'defaultUrgency'],
      ['defaultTechnicalLevel', 'defaultTechnicalLevel'],
    ]) {
      if (Object.prototype.hasOwnProperty.call(purpose, field)) {
        normalizedPurpose[outputField] = purpose[field] === null ? null : String(purpose[field]);
      }
    }
    purposes.push(normalizedPurpose);
  }
  const callScriptId = body.call_script_id === null || body.call_script_id === undefined || body.call_script_id === ''
    ? null
    : Number(body.call_script_id);
  if (callScriptId !== null && (!Number.isSafeInteger(callScriptId) || callScriptId < 1)) {
    return { error: 'call_script_id must be a positive integer or null' };
  }
  return {
    persona: {
      slug,
      custom: true,
      label,
      description: body.description === null || body.description === undefined ? null : String(body.description),
      purposes,
      default_purpose: body.default_purpose ? String(body.default_purpose) : null,
      default_emotion: body.default_emotion ? String(body.default_emotion) : null,
      default_urgency: body.default_urgency ? String(body.default_urgency) : null,
      default_technical_level: body.default_technical_level ? String(body.default_technical_level) : null,
      call_script_id: callScriptId,
      sms_script_name: body.sms_script_name ? String(body.sms_script_name) : null,
    },
  };
}

function normalizePersonaUpdates(body = {}) {
  const updates = {};
  for (const field of MUTABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    if (field === 'call_script_id') {
      if (body[field] === null || body[field] === '') updates[field] = null;
      else {
        const value = Number(body[field]);
        if (!Number.isSafeInteger(value) || value < 1) return { error: 'call_script_id must be a positive integer or null' };
        updates[field] = value;
      }
    } else {
      updates[field] = body[field] === null ? null : String(body[field]);
    }
  }
  if (!Object.keys(updates).length) return { error: 'at least one supported persona field is required' };
  return { updates };
}

function registerPersonaRoutes(app, dependencies) {
  const {
    db,
    builtinPersonas,
    requireOutboundAuthorization,
    requireAdminScope,
  } = dependencies;
  const getDb = typeof dependencies.getDb === 'function'
    ? dependencies.getDb
    : () => db;

  app.get('/api/personas', requireOutboundAuthorization, async (_req, res) => {
    try {
      const db = getDb();
      const custom = await db.listCustomPersonas();
      return res.json({ success: true, builtin: builtinPersonas, custom });
    } catch (error) {
      console.error('Failed to list personas:', error);
      return res.status(500).json({ success: false, error: 'Failed to list personas' });
    }
  });

  app.post('/api/personas', requireAdminScope('admin:personas:manage'), async (req, res) => {
    const normalized = normalizeCreatePersona(req.body);
    if (normalized.error) return res.status(400).json({ success: false, error: normalized.error });
    try {
      const db = getDb();
      const actorId = req.adminIdentity?.actorId || null;
      const persona = await db.createCustomPersona(normalized.persona, actorId);
      return res.json({ success: true, persona });
    } catch (error) {
      if (error?.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ success: false, error: 'Persona slug already exists' });
      console.error('Failed to create persona:', error);
      return res.status(500).json({ success: false, error: 'Failed to create persona' });
    }
  });

  app.put('/api/personas/:slug', requireAdminScope('admin:personas:manage'), async (req, res) => {
    const slug = String(req.params?.slug || '').trim().toLowerCase();
    if (!VALID_SLUG.test(slug)) return res.status(400).json({ success: false, error: 'Invalid persona slug' });
    const normalized = normalizePersonaUpdates(req.body);
    if (normalized.error) return res.status(400).json({ success: false, error: normalized.error });
    try {
      const db = getDb();
      const persona = await db.updateCustomPersona(slug, normalized.updates, req.adminIdentity?.actorId || null);
      if (!persona) return res.status(404).json({ success: false, error: 'Persona not found' });
      return res.json({ success: true, persona });
    } catch (error) {
      console.error('Failed to update persona:', error);
      return res.status(500).json({ success: false, error: 'Failed to update persona' });
    }
  });

  app.delete('/api/personas/:slug', requireAdminScope('admin:personas:manage'), async (req, res) => {
    const slug = String(req.params?.slug || '').trim().toLowerCase();
    if (!VALID_SLUG.test(slug)) return res.status(400).json({ success: false, error: 'Invalid persona slug' });
    try {
      const db = getDb();
      const deleted = await db.deleteCustomPersona(slug);
      if (!deleted) return res.status(404).json({ success: false, error: 'Persona not found' });
      return res.json({ success: true, slug });
    } catch (error) {
      console.error('Failed to delete persona:', error);
      return res.status(500).json({ success: false, error: 'Failed to delete persona' });
    }
  });
}

module.exports = { registerPersonaRoutes, normalizeCreatePersona, normalizePersonaUpdates };
