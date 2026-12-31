const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const apiRoot = path.join(__dirname, "../..");
const budgetPath = path.join(apiRoot, "contracts/module-size-budgets.json");

describe("Phase 10 module size budgets", () => {
  const budget = JSON.parse(fs.readFileSync(budgetPath, "utf8"));

  it("defines explicit ceilings for the roadmap's large decomposition targets", () => {
    assert.deepEqual(Object.keys(budget.modules).sort(), [
      "app.js",
      "db/db.js",
      "functions/ConnectorPacks.js",
      "functions/Digit.js",
      "functions/profileRegistry.js",
    ]);
    Object.entries(budget.modules).forEach(([relativePath, entry]) => {
      assert.ok(Number.isInteger(entry.max_lines) && entry.max_lines > 0, `${relativePath} needs a positive line ceiling`);
    });
  });

  it("keeps each target module below its ceiling", () => {
    Object.entries(budget.modules).forEach(([relativePath, entry]) => {
      const filePath = path.join(apiRoot, relativePath);
      const source = fs.readFileSync(filePath, "utf8");
      const lineCount = source.split(/\r?\n/).length - Number(source.endsWith("\n"));
      assert.ok(
        lineCount <= entry.max_lines,
        `${relativePath} has ${lineCount} lines, above its ${entry.max_lines}-line budget; extract a responsibility or revise the decomposition plan`,
      );
    });
  });
});
