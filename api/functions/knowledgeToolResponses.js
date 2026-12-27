"use strict";

function createKnowledgeToolResponseBuilder(options = {}) {
  const docs = Array.isArray(options.docs) ? options.docs : [];
  const getPolicy = typeof options.getPolicy === "function" ? options.getPolicy : () => ({});
  const normalizeText = typeof options.normalizeText === "function"
    ? options.normalizeText
    : (value, maxLength = 240) => String(value || "").trim().slice(0, maxLength);
  const truncateWords = typeof options.truncateWords === "function"
    ? options.truncateWords
    : (value, maxWords = 26) => String(value || "").trim().split(/\s+/).filter(Boolean).slice(0, maxWords).join(" ");
  const now = typeof options.now === "function" ? options.now : Date.now;

  function queryDocs(query = "", tags = [], maxResults = 3) {
    const needle = normalizeText(query, 220).toLowerCase();
    const requestedTags = Array.isArray(tags)
      ? tags.map((entry) => normalizeText(entry, 50).toLowerCase()).filter(Boolean)
      : [];
    return docs
      .map((doc) => {
        const haystack = `${doc.title} ${doc.body} ${(doc.tags || []).join(" ")}`.toLowerCase();
        let score = 0;
        if (needle && haystack.includes(needle)) score += 2;
        requestedTags.forEach((tag) => {
          if ((doc.tags || []).includes(tag)) score += 1;
        });
        return { doc, score };
      })
      .filter((entry) => entry.score > 0 || (!needle && requestedTags.length === 0))
      .sort((left, right) => right.score - left.score)
      .slice(0, maxResults)
      .map((entry) => entry.doc);
  }

  return function buildKnowledgePayload(action, query, tags = []) {
    const policy = getPolicy() || {};
    const docsForResult = queryDocs(query, tags, 4).map((doc) => {
      const ageHours = Math.max(
        0,
        Math.round((Number(now()) - new Date(doc.updated_at).getTime()) / (3600 * 1000)),
      );
      const stale = ageHours > Number(policy.stale_doc_hours);
      return {
        id: doc.id,
        title: doc.title,
        version: doc.version,
        updated_at: doc.updated_at,
        stale,
        age_hours: ageHours,
        url: doc.url,
        summary: truncateWords(doc.body, 26),
        citation: `${doc.title} (${doc.version})`,
      };
    });
    const citations = docsForResult.map((doc) => doc.citation);
    const requiresCitation = action === "policy_lookup" || action === "contract_lookup";
    if (requiresCitation && citations.length === 0) {
      return {
        error: "citation_required",
        message: "No citation-backed knowledge documents found for this high-risk query.",
      };
    }
    return {
      status: "ok",
      connector_mode: "stub",
      action,
      query: normalizeText(query, 220),
      citation_required: requiresCitation,
      documents: docsForResult,
      citations,
    };
  };
}

module.exports = { createKnowledgeToolResponseBuilder };
