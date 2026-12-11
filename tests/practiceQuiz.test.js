const test = require("node:test");
const assert = require("node:assert/strict");
const { parseQuiz } = require("../controllers/practiceController");

const valid = {
  question: "Combien vaut 2 + 3 ?",
  options: [
    { letter: "A", text: "4" },
    { letter: "B", text: "5" },
    { letter: "C", text: "6" },
    { letter: "D", text: "7" },
  ],
  correctOption: "B",
  explanation: "2 + 3 = 5.",
};

test("accepts a valid structured BEPC quiz", () => {
  assert.deepEqual(parseQuiz(JSON.stringify(valid)), {
    ...valid,
    correctOption: "B",
  });
});

test("accepts JSON wrapped in a markdown code fence", () => {
  assert.equal(parseQuiz("```json\n" + JSON.stringify(valid) + "\n```").correctOption, "B");
});

test("rejects missing or malformed quiz fields", () => {
  assert.equal(parseQuiz("not json"), null);
  assert.equal(parseQuiz(JSON.stringify({ ...valid, options: valid.options.slice(0, 3) })), null);
  assert.equal(parseQuiz(JSON.stringify({ ...valid, correctOption: "E" })), null);
  assert.equal(parseQuiz(JSON.stringify({ ...valid, options: [{ letter: "A", text: "" }, ...valid.options.slice(1)] })), null);
});
