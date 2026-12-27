'use strict';

function registerProviderWebhookInboxRoutes(app, dependencies = {}) {
  const { db, requireAdminToken, requireAdminScope } = dependencies;

  app.get('/admin/provider-webhook-inbox', requireAdminToken, async (req, res) => {
    try {
      if (typeof db?.listProviderWebhookInbox !== 'function') {
        return res.status(503).json({ success: false, error: 'provider_webhook_inbox_unavailable' });
      }
      const rows = await db.listProviderWebhookInbox({
        status: req.query?.status,
        provider: req.query?.provider,
        limit: req.query?.limit,
      });
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, rows });
    } catch (error) {
      console.error('provider_webhook_inbox_list_failed', { code: error?.code || 'provider_webhook_inbox_unavailable' });
      return res.status(503).json({ success: false, error: 'provider_webhook_inbox_unavailable' });
    }
  });

  app.post('/admin/provider-webhook-inbox/:eventRowId/replay', requireAdminScope('provider:webhook-inbox:replay'), async (req, res) => {
    const eventRowId = String(req.params?.eventRowId || '').trim();
    if (!/^[1-9]\d{0,15}$/.test(eventRowId)) {
      return res.status(400).json({ success: false, error: 'invalid_provider_webhook_inbox_event_id' });
    }
    try {
      const replayed = await db?.replayProviderWebhookInboxEvent?.(eventRowId);
      if (!replayed) {
        return res.status(404).json({ success: false, error: 'provider_webhook_inbox_event_not_replayable' });
      }
      return res.status(202).json({ success: true, event_id: Number(eventRowId), status: 'pending' });
    } catch (error) {
      console.error('provider_webhook_inbox_replay_failed', { code: error?.code || 'provider_webhook_inbox_replay_failed' });
      return res.status(503).json({ success: false, error: 'provider_webhook_inbox_replay_failed' });
    }
  });
}

module.exports = { registerProviderWebhookInboxRoutes };
