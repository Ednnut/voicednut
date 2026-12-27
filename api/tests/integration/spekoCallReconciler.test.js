"use strict";

const assert = require("node:assert/strict");
const { describe, it, before, after, afterEach } = require("mocha");
const config = require("../../config");
const { __testables } = require("../../app");

describe("SPEKO stale call reconciler scheduling", () => {
  const priorEnabled = config.speko.enabled;

  before(() => {
    config.speko.enabled = true;
  });

  after(() => {
    config.speko.enabled = priorEnabled;
  });

  afterEach(() => {
    __testables.setDbForTests(null);
  });

  it("skips an overlapping sweep without querying or counting failures", async () => {
    let releaseQuery;
    let queryCount = 0;
    __testables.setDbForTests({
      db: {
        all(_sql, _params, callback) {
          queryCount += 1;
          releaseQuery = callback;
        },
      },
    });

    const firstSweep = __testables.reconcileStaleSpekoCalls();
    assert.equal(__testables.getSpekoCallReconcilerStatus().running, true);
    const overlappingSweep = await __testables.reconcileStaleSpekoCalls();

    assert.deepEqual(overlappingSweep, {
      scanned: 0,
      reconciled: 0,
      failed: 0,
      skipped: "already_running",
    });
    assert.equal(queryCount, 1);
    assert.equal(__testables.getSpekoCallReconcilerStatus().lastResult, null);

    releaseQuery(null, []);
    assert.deepEqual(await firstSweep, { scanned: 0, reconciled: 0, failed: 0 });
    assert.equal(__testables.getSpekoCallReconcilerStatus().running, false);
  });
});
