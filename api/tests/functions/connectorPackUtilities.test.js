"use strict";

const assert = require("node:assert/strict");
const {
  normalizeText,
  normalizeEmailAddress,
  isLikelyEmailAddress,
  getEmailDomain,
  normalizeObject,
  parseCsvDomains,
  sanitizeDomain,
  extractDomainFromUrl,
  clampNumber,
  isTruthyFlag,
  truncateWords,
} = require("../../functions/connectorPackUtilities");

describe("connector pack normalization utilities", () => {
  it("preserves text, email, domain, and object normalization behavior", () => {
    assert.equal(normalizeText("  hello  ", 4), "hell");
    assert.equal(normalizeText(null), "");
    assert.equal(normalizeEmailAddress(" Person@Example.COM "), "person@example.com");
    assert.equal(isLikelyEmailAddress("Person@Example.com"), true);
    assert.equal(isLikelyEmailAddress("person@@example.com"), false);
    assert.equal(getEmailDomain("Person@Example.com"), "example.com");
    assert.deepEqual(normalizeObject(["not", "a", "record"]), {});
    const record = { ok: true };
    assert.equal(normalizeObject(record), record);
    assert.deepEqual(parseCsvDomains(" A.EXAMPLE.com, ,B.example.com "), ["a.example.com", "b.example.com"]);
    assert.equal(sanitizeDomain(" HTTPS://Example.COM/path?q=1 "), "example.com");
    assert.equal(extractDomainFromUrl("https://docs.example.com:8443/path"), "docs.example.com");
    assert.equal(extractDomainFromUrl("not a URL/Path"), "not a url");
  });

  it("keeps numeric, flag, and word-boundary normalization behavior", () => {
    assert.equal(clampNumber("9", 1, 5, 3), 5);
    assert.equal(clampNumber("nope", 1, 5, 3), 3);
    assert.equal(isTruthyFlag(true), true);
    assert.equal(isTruthyFlag(" TRUE "), true);
    assert.equal(isTruthyFlag("yes"), false);
    assert.equal(truncateWords("  one   two three four  ", 3), "one two three");
    assert.equal(truncateWords("one two", 0), "one");
  });
});
