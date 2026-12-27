'use strict';

function createProviderWebhookInboxWorker(options = {}) {
  const db = options.db;
  const processEvent = options.processEvent;
  const leaseSeconds = Math.max(5, Math.min(300, Number(options.leaseSeconds) || 30));
  const maxAttempts = Math.max(1, Math.min(20, Number(options.maxAttempts) || 8));
  let running = false;

  async function runBatch(batchSize = 10) {
    if (running || !db?.leaseNextProviderWebhookInboxEvent || typeof processEvent !== 'function') {
      return { claimed: 0, processed: 0, retried: 0 };
    }
    running = true;
    const summary = { claimed: 0, processed: 0, retried: 0 };
    try {
      const limit = Math.max(1, Math.min(50, Number(batchSize) || 10));
      while (summary.claimed < limit) {
        const event = await db.leaseNextProviderWebhookInboxEvent(leaseSeconds);
        if (!event) break;
        summary.claimed += 1;
        let heartbeatStopped = false;
        const heartbeat = setInterval(() => {
          if (heartbeatStopped) return;
          db.renewProviderWebhookInboxEventLease(event.id, event.lease_token, leaseSeconds)
            .then((renewed) => {
              if (!heartbeatStopped && !renewed) {
                console.warn('provider_webhook_inbox_lease_fenced', { event_id: event.id, provider: event.provider });
              }
            })
            .catch((error) => {
              if (!heartbeatStopped) {
                console.error('provider_webhook_inbox_lease_renewal_failed', {
                  event_id: event.id,
                  code: error?.code || 'provider_webhook_lease_renewal_failed',
                });
              }
            });
        }, Math.max(1000, Math.floor((leaseSeconds * 1000) / 3)));
        heartbeat.unref?.();
        try {
          const result = await processEvent(event);
          if (result?.ok === false) {
            const error = new Error('provider_webhook_event_processing_failed');
            error.code = result.error || 'provider_webhook_event_processing_failed';
            throw error;
          }
          const completed = await db.completeProviderWebhookInboxEvent(event.id, event.lease_token);
          if (completed) summary.processed += 1;
          else console.warn('provider_webhook_inbox_completion_fenced', { event_id: event.id, provider: event.provider });
        } catch (error) {
          const retried = await db.retryProviderWebhookInboxEvent(
            event.id,
            error?.code || 'provider_webhook_worker_failed',
            maxAttempts,
            { leaseToken: event.lease_token },
          ).catch((retryError) => {
            console.error('provider_webhook_inbox_retry_failed', {
              event_id: event.id,
              code: retryError?.code || 'provider_webhook_retry_failed',
            });
            return null;
          });
          if (retried) summary.retried += 1;
          console.error('provider_webhook_inbox_processing_failed', {
            event_id: event.id,
            provider: event.provider,
            event_type: event.event_type,
            code: error?.code || 'provider_webhook_processing_failed',
          });
        } finally {
          heartbeatStopped = true;
          clearInterval(heartbeat);
        }
      }
      return summary;
    } finally {
      running = false;
    }
  }

  return { runBatch };
}

module.exports = { createProviderWebhookInboxWorker };
