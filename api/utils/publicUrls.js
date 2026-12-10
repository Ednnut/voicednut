"use strict";

const defaultConfig = require("../config");

function normalizeHost(value) {
  const input = String(value || "").trim();
  if (!input) return "";
  try {
    return new URL(input.includes("://") ? input : `https://${input}`).host;
  } catch {
    return input.replace(/^https?:\/\//i, "").replace(/^wss?:\/\//i, "").replace(/\/+$/, "");
  }
}

function getPublicBaseUrl(transport, options = {}) {
  const config = options.config || defaultConfig;
  const server = config?.server || {};
  const scheme = transport === "ws" ? "wss" : "https";
  const configured = transport === "ws" ? server.publicWsBaseUrl : server.publicHttpBaseUrl;
  if (configured) return String(configured).replace(/\/+$/, "");
  const host = normalizeHost(options.host || server.hostname);
  return host ? `${scheme}://${host}` : "";
}

function buildPublicUrl(transport, pathname, options = {}) {
  const base = getPublicBaseUrl(transport, options);
  if (!base) return "";
  const path = String(pathname || "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function buildPublicHttpUrl(pathname, options = {}) {
  return buildPublicUrl("http", pathname, options);
}

function buildPublicWsUrl(pathname, options = {}) {
  return buildPublicUrl("ws", pathname, options);
}

module.exports = {
  buildPublicHttpUrl,
  buildPublicWsUrl,
  getPublicBaseUrl,
};
