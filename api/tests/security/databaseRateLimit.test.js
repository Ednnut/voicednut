const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createDatabaseRateLimiter } = require("../../middleware/databaseRateLimit");

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

describe("database-backed customer rate limiter", () => {
  const secret = "0123456789abcdef0123456789abcdef";

  it("uses a stable keyed IP digest with the shared database counter", async () => {
    const consumed = [];
    const limiter = createDatabaseRateLimiter({
      scope: "customer_auth",
      limit: 10,
      windowMs: 60000,
      keySecret: secret,
      now: () => 120000,
      getDatabase: () => ({
        checkAndConsumeOutboundRateLimit: async (input) => {
          consumed.push(input);
          return { allowed: true, count: 1, retryAfterMs: 0 };
        },
      }),
    });
    const req = { ip: "203.0.113.42" };
    const res = makeResponse();
    let nextCalls = 0;

    await limiter(req, res, () => { nextCalls += 1; });

    assert.equal(nextCalls, 1);
    assert.deepEqual(consumed, [{
      scope: "customer_auth",
      key: crypto.createHmac("sha256", secret).update(req.ip).digest("hex"),
      limit: 10,
      windowMs: 60000,
      nowMs: 120000,
    }]);
    assert.equal(res.headers["RateLimit-Policy"], "10;w=60");
    assert.equal(res.headers.RateLimit, "limit=10, remaining=9, reset=60");
    assert.doesNotMatch(consumed[0].key, /203\.0\.113\.42/);
  });

  it("returns a bounded retry response when the database limit is exceeded", async () => {
    const limiter = createDatabaseRateLimiter({
      scope: "customer_staging_call",
      limit: 5,
      windowMs: 900000,
      keySecret: secret,
      getDatabase: () => ({
        checkAndConsumeOutboundRateLimit: async () => ({
          allowed: false,
          count: 6,
          retryAfterMs: 1201,
        }),
      }),
    });
    const res = makeResponse();
    let nextCalls = 0;

    await limiter({ ip: "203.0.113.43", requestId: "req-1" }, res, () => { nextCalls += 1; });

    assert.equal(nextCalls, 0);
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["Retry-After"], "2");
    assert.equal(res.body.error, "rate_limit_exceeded");
    assert.equal(res.body.request_id, "req-1");
  });

  it("fails closed if the database limiter is unavailable or errors", async () => {
    for (const getDatabase of [
      () => null,
      () => ({ checkAndConsumeOutboundRateLimit: async () => { throw new Error("db unavailable"); } }),
    ]) {
      const limiter = createDatabaseRateLimiter({
        scope: "customer_auth",
        limit: 10,
        windowMs: 60000,
        keySecret: secret,
        getDatabase,
      });
      const res = makeResponse();
      let nextCalls = 0;

      await limiter({ ip: "203.0.113.44" }, res, () => { nextCalls += 1; });

      assert.equal(nextCalls, 0);
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.error, "customer_rate_limit_unavailable");
    }
  });
});
