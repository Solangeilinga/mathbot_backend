// lib/aiUsage.js — Enregistre les métriques et estime le coût sans stocker les contenus.
const { run } = require("./db");
const { randomUUID } = require("crypto");
const { estimateAiCost } = require("./aiPricing");
const { addActualAiCost, addActualAiCredits } = require("./aiCredits");

async function recordAiUsage({
  userId = null, feature, provider, model,
  inputTokens = null, outputTokens = null, totalTokens = null,
  inputChars = null, outputChars = null, imageCount = 0,
  durationMs = null, status = "success", errorCode = null, metadata = {}, reservationId = null,
  usageEventId = randomUUID(),
}) {
  if (!feature || !provider || !model) return;
  const billable = status === "success" || status === "partial";
  const estimate = billable
    ? estimateAiCost({ provider, model, inputTokens, outputTokens, inputChars, outputChars, imageCount })
    : { costUsd: null, pricingVersion: null };
  if (billable && reservationId) {
    if (estimate.costUsd !== null) {
      await addActualAiCost(reservationId, estimate.costUsd, usageEventId).catch((err) => console.warn("[ai-credits] règlement impossible :", err.message));
    } else {
      const minimumCredits = feature === "text_to_speech" ? 100 : feature === "rag_embedding" ? 10 : 1;
      await addActualAiCredits(reservationId, minimumCredits, usageEventId).catch((err) => console.warn("[ai-credits] règlement minimal impossible :", err.message));
    }
  }
  const enrichedMetadata = {
    ...(metadata || {}),
    ...(estimate.pricingVersion ? { pricingVersion: estimate.pricingVersion } : {}),
    ...(estimate.usageEstimatedFromChars ? { usageEstimateSource: "character_estimate" } : {}),
    costEstimate: estimate.costUsd === null ? "unavailable" : "paid-tier-estimate",
    ...(status === "partial" ? { usageStatus: "partial", usageEstimateSource: metadata?.usageSource || "unknown" } : {}),
  };
  try {
    await run(
      `INSERT INTO ai_usage_logs
       (event_id, user_id, feature, provider, model, input_tokens, output_tokens, total_tokens,
        input_chars, output_chars, image_count, duration_ms, status, error_code, metadata, estimated_cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)
       ON CONFLICT (event_id) DO NOTHING`,
      [usageEventId, userId, feature, provider, model, inputTokens, outputTokens, totalTokens,
        inputChars, outputChars, imageCount, durationMs, status, errorCode,
        JSON.stringify(enrichedMetadata), estimate.costUsd]
    );
  } catch (err) {
    // La télémétrie ne doit jamais faire échouer une réponse pédagogique.
    console.warn("[ai-usage] enregistrement impossible :", err.message);
  }
}
function usageRecorder(context) {
  return (usage) => recordAiUsage({ ...context, ...usage });
}
module.exports = { recordAiUsage, usageRecorder };
