'use strict';

const assert = require('node:assert/strict');
const Ajv = require('ajv');
const Database = require('../../db/db');
const contract = require('../../contracts/bot-personas.openapi.json');
const { app } = require('../../app');
const { registerPersonaRoutes } = require('../../routes/personaRoutes');

describe('runtime persona routes and persistence', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema(contract, 'bot-personas');
  let db;

  beforeEach(async () => {
    db = new Database();
    db.dbPath = ':memory:';
    await db.initialize();
  });

  afterEach(async () => {
    if (db?.db) await new Promise((resolve) => db.db.close(resolve));
  });

  it('registers the existing list plus scoped create, update, and delete endpoints', () => {
    const stack = app._router?.stack || app.router?.stack || [];
    const expected = [
      ['get', '/api/personas'],
      ['post', '/api/personas'],
      ['put', '/api/personas/:slug'],
      ['delete', '/api/personas/:slug'],
    ];
    for (const [method, path] of expected) {
      assert.ok(stack.some((layer) => layer.route?.path === path && layer.route.methods?.[method]), `${method.toUpperCase()} ${path} must remain registered`);
    }
    const listRoute = stack.find((layer) => layer.route?.path === '/api/personas' && layer.route.methods?.get)?.route;
    assert.equal(listRoute.stack[0]?.handle?.name, 'requireOutboundAuthorization');
    assert.deepEqual(contract.paths['/api/personas'].get.security, [
      { apiHmacTimestamp: [], apiHmacSignature: [] },
      { adminToken: [] },
    ]);
    for (const method of ['post', 'put', 'delete']) {
      const route = stack.find((layer) => layer.route?.path === (method === 'post' ? '/api/personas' : '/api/personas/:slug') && layer.route.methods?.[method])?.route;
      assert.ok(route.stack.some((layer) => layer.handle.requiredAdminScope === 'admin:personas:manage'));
      assert.equal(contract.paths[method === 'post' ? '/api/personas' : '/api/personas/{slug}'][method]['x-required-admin-scope'], 'admin:personas:manage');
    }
  });

  it('resolves the database when a request arrives after API startup', async () => {
    let activeDb;
    let listHandler;
    const fakeApp = {
      get(_path, _authorization, handler) { listHandler = handler; },
      post() {},
      put() {},
      delete() {},
    };
    registerPersonaRoutes(fakeApp, {
      getDb: () => activeDb,
      builtinPersonas: [{ id: 'general', label: 'General', purposes: [] }],
      requireOutboundAuthorization: (_req, _res, next) => next(),
      requireAdminScope: () => (_req, _res, next) => next(),
    });

    activeDb = {
      async listCustomPersonas() {
        return [{ slug: 'support_helper', label: 'Support helper' }];
      },
    };
    let responseBody;
    let responseStatus = 200;
    const response = {
      status(status) { responseStatus = status; return this; },
      json(body) { responseBody = body; return this; },
    };
    await listHandler({}, response);

    assert.equal(responseStatus, 200);
    assert.deepEqual(responseBody.custom, [
      { slug: 'support_helper', label: 'Support helper' },
    ]);
  });

  it('persists custom persona rows and only updates requested fields', async () => {
    const created = await db.createCustomPersona({
      slug: 'support_helper', label: 'Support helper', description: null,
      purposes: [{ id: 'support', label: 'Support helper' }], default_purpose: 'support',
      default_emotion: 'calm', default_urgency: 'normal', default_technical_level: 'general',
      call_script_id: null, sms_script_name: null,
    }, 'telegram-123');
    assert.equal(created.created_by, 'telegram-123');
    assert.deepEqual((await db.listCustomPersonas()).map((persona) => persona.slug), ['support_helper']);

    const updated = await db.updateCustomPersona('support_helper', { description: 'A saved profile' }, 'telegram-456');
    assert.equal(updated.description, 'A saved profile');
    assert.equal(updated.default_emotion, 'calm');
    assert.equal(updated.created_by, 'telegram-123');
    assert.equal(updated.updated_by, 'telegram-456');
    assert.equal(await db.deleteCustomPersona('support_helper'), 1);
    assert.deepEqual(await db.listCustomPersonas(), []);
  });

  it('returns the existing response envelopes and derives audit actors from authenticated request context', async () => {
    const registered = new Map();
    const fakeApp = {
      get(path, ...handlers) { registered.set(`get ${path}`, handlers.at(-1)); },
      post(path, ...handlers) { registered.set(`post ${path}`, handlers.at(-1)); },
      put(path, ...handlers) { registered.set(`put ${path}`, handlers.at(-1)); },
      delete(path, ...handlers) { registered.set(`delete ${path}`, handlers.at(-1)); },
    };
    registerPersonaRoutes(fakeApp, {
      db,
      builtinPersonas: [{ id: 'general', label: 'General', purposes: [] }],
      requireOutboundAuthorization: (_req, _res, next) => next(),
      requireAdminScope: () => (_req, _res, next) => next(),
    });
    const invoke = async (method, path, request) => {
      let status = 200;
      let body;
      const response = { status(code) { status = code; return this; }, json(value) { body = value; return this; } };
      await registered.get(`${method} ${path}`)(request, response);
      return { status, body };
    };

    const listed = await invoke('get', '/api/personas', { params: {} });
    assert.equal(ajv.getSchema('bot-personas#/components/schemas/PersonaListResponse')(listed.body), true);
    assert.equal(listed.body.builtin[0].id, 'general');
    assert.deepEqual(listed.body.custom, []);

    const created = await invoke('post', '/api/personas', {
      body: { slug: 'friendly_helper', label: 'Friendly helper', purposes: [{ id: 'general', label: 'Friendly helper' }], created_by: 'forged-actor' },
      adminIdentity: { actorId: 'telegram-789' },
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.persona.created_by, 'telegram-789');
    assert.equal(created.body.persona.custom, true);
    assert.equal(ajv.getSchema('bot-personas#/components/schemas/PersonaResponse')(created.body), true);

    const duplicate = await invoke('post', '/api/personas', {
      body: { slug: 'friendly_helper', label: 'Duplicate', purposes: [] },
      adminIdentity: { actorId: 'telegram-789' },
    });
    assert.equal(duplicate.status, 409);
    const invalid = await invoke('post', '/api/personas', { body: { slug: 'bad slug', label: '', purposes: [] } });
    assert.equal(invalid.status, 400);

    const updated = await invoke('put', '/api/personas/:slug', {
      params: { slug: 'friendly_helper' }, body: { default_emotion: 'warm', updated_by: 'forged-actor' },
      adminIdentity: { actorId: 'telegram-999' },
    });
    assert.equal(updated.body.persona.updated_by, 'telegram-999');
    assert.equal(updated.body.persona.default_emotion, 'warm');

    const deleted = await invoke('delete', '/api/personas/:slug', { params: { slug: 'friendly_helper' } });
    assert.equal(ajv.getSchema('bot-personas#/components/schemas/DeletePersonaResponse')(deleted.body), true);
    assert.equal(deleted.body.slug, 'friendly_helper');
  });
});
