const test = require("node:test");
const assert = require("node:assert/strict");
const { parseGrade } = require("../lib/examGrade");

test("parses a server-generated exam grade with comma decimals", () => {
  assert.deepEqual(parseGrade("Note obtenue : 14,5/20"), { note: 14.5, percentage: 73 });
});

test("parses a server-generated integer grade", () => {
  assert.deepEqual(parseGrade("Note : 16/20"), { note: 16, percentage: 80 });
});

test("rejects missing, malformed, and out-of-range grades", () => {
  assert.equal(parseGrade("La copie est bonne."), null);
  assert.equal(parseGrade("Note : 25/20"), null);
  assert.equal(parseGrade("Note : -2/20"), null);
  assert.equal(parseGrade(null), null);
});
