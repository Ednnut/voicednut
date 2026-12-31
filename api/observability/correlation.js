"use strict";

const crypto = require("crypto");

function normalizeCorrelationId(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, "")
    .slice(0, 80);
}

function attachCorrelationHeaders(req, res, next) {
  const requestId =
    normalizeCorrelationId(req.headers?.["x-request-id"]) ||
    normalizeCorrelationId(req.headers?.["x-correlation-id"]) ||
    (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex"));
  req.requestId = req.requestId || requestId;
  req.correlationId = normalizeCorrelationId(req.headers?.["x-correlation-id"]) || requestId;
  res.setHeader("x-request-id", req.requestId);
  res.setHeader("x-correlation-id", req.correlationId);
  next();
}

function addCorrelationToLog(logObject, req) {
  if (!logObject || typeof logObject !== "object") return logObject;
  return {
    ...logObject,
    correlation_id: normalizeCorrelationId(req?.correlationId || req?.requestId) || null,
    request_id: normalizeCorrelationId(req?.requestId) || null,
  };
}

module.exports = { normalizeCorrelationId, attachCorrelationHeaders, addCorrelationToLog };
