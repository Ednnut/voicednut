"use strict";

const assert = require("node:assert/strict");
const { parseNamedAdminScopes, parseNamedAdminTokens } = require("../../security/namedAdminTokens");

describe("named administrator token configuration", () => {
  it("accepts distinct valid actor credentials", () => {
    const parsed = parseNamedAdminTokens(JSON.stringify({
      reviewer: "r".repeat(40), operator: "o".repeat(40),
    }), { sharedToken: "s".repeat(40) });
    assert.deepEqual(parsed, {
      tokens: { reviewer: "r".repeat(40), operator: "o".repeat(40) }, rejected: 0,
    });
  });

  it("rejects credentials aliased to the shared token or another actor", () => {
    const duplicate = "d".repeat(40);
    const shared = "s".repeat(40);
    const parsed = parseNamedAdminTokens(JSON.stringify({
      first: duplicate,
      second: duplicate,
      sharedAlias: shared,
      valid: "v".repeat(40),
    }), { sharedToken: shared });
    assert.deepEqual(parsed, { tokens: { first: duplicate, valid: "v".repeat(40) }, rejected: 2 });
  });

  it("rejects malformed maps and invalid actors without exposing values", () => {
    assert.deepEqual(parseNamedAdminTokens("not-json"), { tokens: {}, rejected: 1 });
    assert.deepEqual(parseNamedAdminTokens(JSON.stringify([
      ["reviewer", "r".repeat(40)],
    ])), { tokens: {}, rejected: 1 });
    const parsed = parseNamedAdminTokens(JSON.stringify({
      "bad actor": "b".repeat(40), short: "short",
    }));
    assert.deepEqual(parsed, { tokens: {}, rejected: 2 });
  });

  it("supports Telegram numeric identities with the same uniqueness rules", () => {
    const parsed = parseNamedAdminTokens(JSON.stringify({
      "123456": "a".repeat(40), invalid: "b".repeat(40),
    }), { actorPattern: /^\d{1,20}$/ });
    assert.deepEqual(parsed, { tokens: { "123456": "a".repeat(40) }, rejected: 1 });
  });

  it("accepts valid scopes only for configured actors", () => {
    const parsed = parseNamedAdminScopes(JSON.stringify({
      reviewer: ["speko:release:approve"],
      operator: ["speko:call-control:broker-admin", "speko:release:approve"],
      unknown: ["speko:release:approve"],
      malformed: ["not a scope"],
    }), { allowedActors: ["reviewer", "operator", "malformed"] });
    assert.deepEqual(parsed, {
      scopes: {
        reviewer: ["speko:release:approve"],
        operator: ["speko:call-control:broker-admin", "speko:release:approve"],
      },
      rejected: 2,
    });
  });

  it("supports an explicit wildcard only as a valid scope value", () => {
    assert.deepEqual(parseNamedAdminScopes(JSON.stringify({ operator: ["*"] })), {
      scopes: { operator: ["*"] }, rejected: 0,
    });
  });
});
