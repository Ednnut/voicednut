"use strict";

function stripWrappingQuotes(value = "") {
  const text = String(value || "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1).trim();
  }
  return text;
}

function normalizeFrontmatterList(value) {
  if (Array.isArray(value)) {
    return value
      .map((entry) => stripWrappingQuotes(String(entry || "")))
      .filter(Boolean);
  }
  const text = stripWrappingQuotes(value);
  if (!text) return [];
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(",")
      .map((entry) => stripWrappingQuotes(entry))
      .filter(Boolean);
  }
  if (text.includes(",")) {
    return text
      .split(",")
      .map((entry) => stripWrappingQuotes(entry))
      .filter(Boolean);
  }
  return [text];
}

function parseFrontmatterValue(rawValue = "") {
  const value = stripWrappingQuotes(rawValue);
  if (!value) return "";
  if (/^(true|false)$/i.test(value)) {
    return value.toLowerCase() === "true";
  }
  if (/^-?\d+$/.test(value)) {
    return Number(value);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    return normalizeFrontmatterList(value);
  }
  return value;
}

function parseProfilePackDocument(rawText = "") {
  const normalized = String(rawText || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (!lines.length || lines[0].trim() !== "---") {
    return {
      hasFrontmatter: false,
      frontmatter: null,
      content: normalized.trim(),
    };
  }

  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === "---") {
      closingIndex = index;
      break;
    }
  }

  if (closingIndex === -1) {
    return {
      hasFrontmatter: false,
      frontmatter: null,
      content: normalized.trim(),
    };
  }

  const frontmatter = {};
  const frontmatterLines = lines.slice(1, closingIndex);
  for (const line of frontmatterLines) {
    const trimmed = String(line || "").trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = String(match[1] || "").trim().toLowerCase();
    const rawValue = String(match[2] || "").trim();
    frontmatter[key] = parseFrontmatterValue(rawValue);
  }

  const content = lines.slice(closingIndex + 1).join("\n").trim();
  return {
    hasFrontmatter: true,
    frontmatter,
    content,
  };
}

module.exports = { normalizeFrontmatterList, parseProfilePackDocument };
