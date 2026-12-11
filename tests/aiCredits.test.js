const test = require("node:test");
const assert = require("node:assert/strict");
const {
  currentPeriodStart,
  usdToCredits,
  getMonthlyAllowance,
  estimateReservationCredits,
} = require("../lib/aiCredits");

test("monthly period is anchored to the first day in UTC", () => {
  assert.equal(currentPeriodStart(new Date("2026-12-11T23:59:59.000Z")), "2026-12-01");
  assert.equal(currentPeriodStart(new Date("2027-01-01T00:00:00.000Z")), "2027-01-01");
});

test("USD estimates convert to integer credits", () => {
  assert.equal(usdToCredits(0.001), 100);
  assert.equal(usdToCredits(0), 0);
  assert.equal(usdToCredits(-1), null);
});

test("Free and Premium have distinct configurable monthly budgets", () => {
  assert.equal(getMonthlyAllowance(false), 3000);
  assert.equal(getMonthlyAllowance(true), 25000);
});

test("AI operations reserve a positive amount before execution", () => {
  assert.ok(estimateReservationCredits({ feature: "chat_message", inputChars: 500, maxOutputTokens: 1600 }) > 0);
  assert.ok(estimateReservationCredits({ feature: "text_to_speech", inputChars: 100, maxOutputTokens: 0 }) > 0);
  assert.ok(estimateReservationCredits({ feature: "exercise_analysis", inputChars: 0, maxOutputTokens: 2600, imageCount: 1 }) > 0);
});
