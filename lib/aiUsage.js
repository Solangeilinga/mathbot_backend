// lib/aiUsage.js — Enregistre les métriques et estime le coût sans stocker les contenus.
const { run } = require("./db");
const { estimateAiCost } = require("./aiPricing");

async function recordAiUsage({
  userId = null, feature, provider, model,
  inputTokens = null, outputTokens = null, totalTokens = null,
  inputChars = null, outputChars = null, imageCount = 0,
  durationMs = null, status = "success", errorCode = null, metadata = {},
}) {
  if (!feature || !provider || !model) return;
  const estimate = status === "success"
    ? estimateAiCost({ provider, model, inputTokens, outputTokens })
    : { costUsd: null, pricingVersion: null };
  const enrichedMetadata = {
    ...(metadata || {}),
    ...(estimate.pricingVersion ? { pricingVersion: estimate.pricingVersion } : {}),
    costEstimate: estimate.costUsd === null ? "unavailable" : "paid-tier-estimate",
  };
  try {
    await run(
      `INSERT INTO ai_usage_logs
       (user_id, feature, provider, model, input_tokens, output_tokens, total_tokens,
        input_chars, output_chars, image_count, duration_ms, status, error_code, metadata, estimated_cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)`,
      [userId, feature, provider, model, inputTokens, outputTokens, totalTokens,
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
