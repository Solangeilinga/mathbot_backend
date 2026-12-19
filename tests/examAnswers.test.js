const test = require("node:test");
const assert = require("node:assert/strict");
const { hasSubstantiveExamAnswers } = require("../lib/examAnswers");

test("rejects an empty exam copy", () => {
  assert.equal(hasSubstantiveExamAnswers(""), false);
  assert.equal(hasSubstantiveExamAnswers("   "), false);
  assert.equal(hasSubstantiveExamAnswers("Aucune réponse fournie."), false);
  assert.equal(hasSubstantiveExamAnswers("Question 1 : Non répondue.\nQuestion 2 : Non répondue."), false);
});

test("accepts at least one actual answer among unanswered questions", () => {
  assert.equal(hasSubstantiveExamAnswers("Question 1 : Non répondue.\nQuestion 2 : réponse B. 12"), true);
  assert.equal(hasSubstantiveExamAnswers("Je pense que la réponse est 42."), true);
});
