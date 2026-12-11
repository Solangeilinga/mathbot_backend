const test = require("node:test");
const assert = require("node:assert/strict");
const { extractSessionYear, sortSessionsNewestFirst } = require("../lib/sessionUtils");

test("extracts a four-digit year from common session labels", () => {
  assert.equal(extractSessionYear("2025"), 2025);
  assert.equal(extractSessionYear("Session BEPC 2024"), 2024);
  assert.equal(extractSessionYear("session 2023-2024"), 2024);
  assert.equal(extractSessionYear("Session inconnue"), 0);
});

test("sorts annales sessions by year, not lexicographic order", () => {
  assert.deepEqual(
    sortSessionsNewestFirst(["2022", "2025", "2023", "2021"]),
    ["2025", "2023", "2022", "2021"]
  );
});
