"use strict";

const assert = require("node:assert/strict");
const { hasSensitiveCardData } = require("../../functions/sensitivePaymentData");

describe("sensitive payment data detection", () => {
  it("detects forbidden payment keys at any object or array depth", () => {
    assert.equal(hasSensitiveCardData({ card_number: "token" }), true);
    assert.equal(hasSensitiveCardData({ payment: { card_number: "token" } }), true);
    assert.equal(hasSensitiveCardData({ items: [{ billing: { cvv: "123" } }] }), true);
  });

  it("detects card-length digit sequences with spaces or hyphens", () => {
    assert.equal(hasSensitiveCardData({ value: "4111 1111-1111 1111" }), true);
    assert.equal(hasSensitiveCardData({ value: "4111111111111" }), true);
    assert.equal(hasSensitiveCardData({ value: "411111111111" }), false);
    assert.equal(hasSensitiveCardData({ value: "41111111111111111111" }), false);
  });

  it("handles arrays and cyclic objects without recurring indefinitely", () => {
    assert.equal(hasSensitiveCardData(["safe", { nested: "4111111111111111" }]), true);
    const cyclic = { safe: true };
    cyclic.self = cyclic;
    assert.equal(hasSensitiveCardData(cyclic), false);
  });
});
