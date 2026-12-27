const assert = require('node:assert/strict');
const { registerProviderWebhookInboxRoutes } = require('../../routes/providerWebhookInboxRoutes');

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; },
  };
}

describe('provider webhook inbox operator routes', () => {
  it('protects sanitized list and replay operations with admin authorization', async () => {
    const routes = [];
    const requireAdminToken = function requireAdminToken(_req, _res, next) { next?.(); };
    const requireAdminScope = (scope) => Object.assign(function requireAdminScope(_req, _res, next) { next?.(); }, { requiredAdminScope: scope });
    const db = {
      async listProviderWebhookInbox(options) {
        assert.deepEqual(options, { status: 'dead_letter', provider: 'twilio', limit: '10' });
        return [{ id: 12, provider: 'twilio', call_id: 'CA_test', status: 'dead_letter' }];
      },
      async replayProviderWebhookInboxEvent(id) { assert.equal(id, '12'); return 1; },
    };
    registerProviderWebhookInboxRoutes({
      get(path, ...handlers) { routes.push({ method: 'get', path, handlers }); },
      post(path, ...handlers) { routes.push({ method: 'post', path, handlers }); },
    }, { db, requireAdminToken, requireAdminScope });

    const listRoute = routes.find((route) => route.method === 'get');
    assert.equal(listRoute.path, '/admin/provider-webhook-inbox');
    assert.equal(listRoute.handlers[0], requireAdminToken);
    const listResponse = response();
    await listRoute.handlers[1]({ query: { status: 'dead_letter', provider: 'twilio', limit: '10' } }, listResponse);
    assert.deepEqual(listResponse.body.rows, [{ id: 12, provider: 'twilio', call_id: 'CA_test', status: 'dead_letter' }]);
    assert.equal(listResponse.headers['Cache-Control'], 'no-store');

    const replayRoute = routes.find((route) => route.method === 'post');
    assert.equal(replayRoute.path, '/admin/provider-webhook-inbox/:eventRowId/replay');
    assert.equal(replayRoute.handlers[0].requiredAdminScope, 'provider:webhook-inbox:replay');
    const replayResponse = response();
    await replayRoute.handlers[1]({ params: { eventRowId: '12' } }, replayResponse);
    assert.equal(replayResponse.statusCode, 202);
    assert.deepEqual(replayResponse.body, { success: true, event_id: 12, status: 'pending' });
  });

  it('rejects malformed replay IDs and reports events that are not dead letters', async () => {
    const routes = [];
    registerProviderWebhookInboxRoutes({
      get() {},
      post(path, ...handlers) { routes.push({ path, handlers }); },
    }, {
      db: { async replayProviderWebhookInboxEvent() { return 0; } },
      requireAdminToken() {},
      requireAdminScope: () => function requiredScope() {},
    });
    const handler = routes[0].handlers[1];
    const invalidResponse = response();
    await handler({ params: { eventRowId: '../12' } }, invalidResponse);
    assert.equal(invalidResponse.statusCode, 400);
    const missingResponse = response();
    await handler({ params: { eventRowId: '12' } }, missingResponse);
    assert.equal(missingResponse.statusCode, 404);
  });
});
