"use strict";

let sdk = null;
let sentry = null;

function initializeTelemetry(options = {}) {
  const logger = options.logger || console;
  const sentryDsn = String(options.sentryDsn || process.env.SENTRY_DSN || "").trim();
  if (sentryDsn) {
    try {
      sentry = require("@sentry/node");
      sentry.init({
        dsn: sentryDsn,
        environment: process.env.NODE_ENV || "development",
        tracesSampleRate: 0,
        sendDefaultPii: false,
      });
    } catch (error) {
      logger.error("sentry_initialization_failed", {
        code: error?.code || "sentry_initialization_failed",
      });
    }
  }

  const otelEnabled = options.otelEnabled === true ||
    String(process.env.OTEL_ENABLED || "").trim().toLowerCase() === "true";
  if (otelEnabled) {
    try {
      const { NodeSDK } = require("@opentelemetry/sdk-node");
      const { getNodeAutoInstrumentations } = require("@opentelemetry/auto-instrumentations-node");
      const sdkOptions = {
        serviceName: String(options.otelServiceName || process.env.OTEL_SERVICE_NAME || "voicednut-api").trim(),
        instrumentations: [getNodeAutoInstrumentations()],
      };
      const endpoint = String(options.otelEndpoint || process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim();
      if (endpoint) {
        const { OTLPTraceExporter } = require("@opentelemetry/exporter-trace-otlp-http");
        sdkOptions.traceExporter = new OTLPTraceExporter({ url: endpoint });
      }
      sdk = new NodeSDK(sdkOptions);
      sdk.start();
    } catch (error) {
      logger.error("otel_initialization_failed", {
        code: error?.code || "otel_initialization_failed",
      });
    }
  }

  return {
    sentryEnabled: Boolean(sentryDsn),
    otelEnabled: Boolean(sdk),
  };
}

async function shutdownTelemetry() {
  if (sdk?.shutdown) await sdk.shutdown();
  if (sentry?.close) await sentry.close(2000);
}

module.exports = { initializeTelemetry, shutdownTelemetry };
