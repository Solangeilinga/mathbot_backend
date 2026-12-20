const test = require("node:test");
const assert = require("node:assert/strict");
const {
  currentPeriodStart,
  positiveConfigNumber,
  usdToCredits,
  getMonthlyAllowance,
  estimateReservationCredits,
  calculateLateSettlementAdjustment,
  calculateAbandonedReservationCharge,
} = require("../lib/aiCredits");
const { estimateAiCost } = require("../lib/aiPricing");


test("AI budget configuration falls back safely for invalid values", () => {
  assert.equal(positiveConfigNumber(undefined, 0.00001), 0.00001);
  assert.equal(positiveConfigNumber("0", 0.00001), 0.00001);
  assert.equal(positiveConfigNumber("-1", 3000, { integer: true }), 3000);
  assert.equal(positiveConfigNumber("NaN", 25000, { integer: true }), 25000);
  assert.equal(positiveConfigNumber("12.5", 3000, { integer: true }), 3000);
  assert.equal(positiveConfigNumber("4200", 3000, { integer: true }), 4200);
  assert.equal(positiveConfigNumber("0.00002", 0.00001), 0.00002);
});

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

test("provider costs fall back to character-based token estimates when usage metrics are missing", () => {
  const estimate = estimateAiCost({
    provider: "groq",
    model: "openai/gpt-oss-120b",
    inputChars: 400,
    outputChars: 400,
  });
  assert.equal(estimate.costUsd, 0.000104);
  assert.equal(estimate.usageEstimatedFromChars, true);
});

test("image tokens are estimated when Gemini omits prompt token metrics", () => {
  const estimate = estimateAiCost({
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    inputChars: 400,
    outputTokens: 100,
    imageCount: 1,
  });
  // 100 text tokens + 3,000 conservative image tokens, then 100 output tokens.
  assert.equal(estimate.costUsd, 0.000925);
  assert.equal(estimate.usageEstimatedFromChars, true);
});

test("provider prompt token metrics already include image tokens and are not double-counted", () => {
  const estimate = estimateAiCost({
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    inputTokens: 3100,
    outputTokens: 100,
    inputChars: 400,
    imageCount: 1,
  });
  assert.equal(estimate.costUsd, 0.000925);
  assert.equal(estimate.usageEstimatedFromChars, false);
});

test("provider token metrics take precedence over character estimates", () => {
  const estimate = estimateAiCost({
    provider: "groq",
    model: "openai/gpt-oss-120b",
    inputTokens: 1000,
    outputTokens: 200,
    inputChars: 350,
    outputChars: 350,
  });
  assert.equal(estimate.costUsd, 0.000472);
  assert.equal(estimate.usageEstimatedFromChars, false);
});

test("reservations include explicitly declared secondary AI calls", () => {
  const base = estimateReservationCredits({
    feature: "chat_message",
    inputChars: 1000,
    maxOutputTokens: 1600,
  });
  const withEmbedding = estimateReservationCredits({
    feature: "chat_message",
    inputChars: 1000,
    maxOutputTokens: 1600,
    additionalCredits: 10,
  });
  assert.equal(withEmbedding, base + 10);
});

test("Gemini Embedding 001 uses its published input-token rate", () => {
  const estimate = estimateAiCost({
    provider: "gemini",
    model: "gemini-embedding-001",
    inputTokens: 1000,
    outputTokens: 0,
  });
  assert.equal(estimate.costUsd, 0.00015);
  assert.equal(estimate.pricingVersion, "google-gemini-api-2026-12-11");
});

test("ElevenLabs Flash is priced per thousand input characters", () => {
  const estimate = estimateAiCost({
    provider: "elevenlabs",
    model: "eleven_flash_v2_5",
    inputChars: 1000,
  });
  assert.equal(estimate.costUsd, 0.05);
  assert.equal(estimate.pricingVersion, "elevenlabs-api-2026-12-11");
});

test("Gemini 3.1 Flash TTS includes measured audio output tokens", () => {
  const estimate = estimateAiCost({
    provider: "gemini",
    model: "gemini-3.1-flash-tts-preview",
    inputTokens: 1000,
    outputTokens: 2500,
  });
  assert.equal(estimate.costUsd, 0.051);
  assert.equal(estimate.pricingVersion, "google-gemini-tts-2026-12-11");
});

test("unknown provider models remain unpriced instead of using a fabricated rate", () => {
  const estimate = estimateAiCost({
    provider: "gemini",
    model: "unknown-tts-model",
    inputChars: 1000,
  });
  assert.equal(estimate.costUsd, null);
  assert.equal(estimate.pricingVersion, null);
});

test("TTS reservation covers the more expensive configured provider", () => {
  const previousElevenLabs = process.env.ELEVENLABS_API_KEY;
  const previousGemini = process.env.GEMINI_API_KEY;
  process.env.ELEVENLABS_API_KEY = "test-key";
  process.env.GEMINI_API_KEY = "test-key";
  try {
    assert.equal(
      estimateReservationCredits({
        feature: "text_to_speech",
        inputChars: 1000,
        maxOutputTokens: 0,
      }),
      5000
    );
  } finally {
    if (previousElevenLabs === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = previousElevenLabs;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
  }
});

test("TTS without a configured provider keeps only the minimum reservation", () => {
  const previousElevenLabs = process.env.ELEVENLABS_API_KEY;
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.equal(
      estimateReservationCredits({
        feature: "text_to_speech",
        inputChars: 800,
        maxOutputTokens: 0,
      }),
      100
    );
  } finally {
    if (previousElevenLabs !== undefined) process.env.ELEVENLABS_API_KEY = previousElevenLabs;
    if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
  }
});

test("late usage after an aborted settlement charges only the amount above the reservation", () => {
  assert.equal(calculateLateSettlementAdjustment({
    oldActualCredits: 40,
    addedCredits: 30,
    reservedCredits: 100,
    settledWithReserved: true,
  }), 0);
  assert.equal(calculateLateSettlementAdjustment({
    oldActualCredits: 80,
    addedCredits: 50,
    reservedCredits: 100,
    settledWithReserved: true,
  }), 30);
});

test("late usage after a normal settlement is fully added", () => {
  assert.equal(calculateLateSettlementAdjustment({
    oldActualCredits: 40,
    addedCredits: 30,
    reservedCredits: 100,
    settledWithReserved: false,
  }), 30);
});

test("expired reservations settle at the greater of measured usage and reserved credits", () => {
  assert.equal(calculateAbandonedReservationCharge({ actualCredits: 30, reservedCredits: 100 }), 100);
  assert.equal(calculateAbandonedReservationCharge({ actualCredits: 140, reservedCredits: 100 }), 140);
  assert.equal(calculateAbandonedReservationCharge({ actualCredits: 0, reservedCredits: 100 }), 100);
});
