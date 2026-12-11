// lib/aiPricing.js — Estimation indicative des coûts API en USD.
// Tarifs exprimés en USD par million de tokens. Les modèles sans tarif confirmé restent non chiffrés.
const USD_PER_MILLION_TOKENS = Object.freeze({
  "groq:openai/gpt-oss-120b": { input: 0.33, output: 0.71, version: "2026-12-audit" },
  // Tarif du palier payant Gemini : estimation prudente, même si un compte
  // peut bénéficier temporairement d'un palier gratuit soumis à conditions.
  "gemini:gemini-flash-lite-latest": { input: 0.25, output: 1.50, version: "2026-12-audit-paid-tier" },
  "gemini:gemini-3.1-flash-lite": { input: 0.25, output: 1.50, version: "2026-12-audit-paid-tier" },
});
function estimateAiCost({ provider, model, inputTokens, outputTokens }) {
  const rate = USD_PER_MILLION_TOKENS[`${provider}:${model}`];
  if (!rate || (inputTokens == null && outputTokens == null)) return { costUsd: null, pricingVersion: null };
  const input = Number.isFinite(Number(inputTokens)) ? Number(inputTokens) : 0;
  const output = Number.isFinite(Number(outputTokens)) ? Number(outputTokens) : 0;
  return { costUsd: Number(((input * rate.input + output * rate.output) / 1_000_000).toFixed(10)), pricingVersion: rate.version };
}
module.exports = { estimateAiCost, USD_PER_MILLION_TOKENS };
