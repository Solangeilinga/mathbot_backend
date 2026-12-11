// lib/aiPricing.js — Estimation indicative des coûts API en USD.
// Tarifs exprimés en USD par million de tokens. Les modèles sans tarif confirmé restent non chiffrés.
const USD_PER_MILLION_TOKENS = Object.freeze({
  "groq:openai/gpt-oss-120b": { input: 0.33, output: 0.71, version: "2026-12-audit" },
  // Tarif du palier payant Gemini : estimation prudente, même si un compte
  // peut bénéficier temporairement d'un palier gratuit soumis à conditions.
  "gemini:gemini-flash-lite-latest": { input: 0.25, output: 1.50, version: "2026-12-audit-paid-tier" },
  "gemini:gemini-3.1-flash-lite": { input: 0.25, output: 1.50, version: "2026-12-audit-paid-tier" },
});
function estimateAiCost({ provider, model, inputTokens, outputTokens, inputChars, outputChars }) {
  const rate = USD_PER_MILLION_TOKENS[`${provider}:${model}`];
  if (!rate) return { costUsd: null, pricingVersion: null };
  const estimatedInput = inputTokens == null && inputChars != null && Number.isFinite(Number(inputChars))
    ? Math.ceil(Number(inputChars) / 3.5)
    : inputTokens;
  const estimatedOutput = outputTokens == null && outputChars != null && Number.isFinite(Number(outputChars))
    ? Math.ceil(Number(outputChars) / 3.5)
    : outputTokens;
  if (estimatedInput == null && estimatedOutput == null) return { costUsd: null, pricingVersion: null };
  const input = Number.isFinite(Number(estimatedInput)) ? Number(estimatedInput) : 0;
  const output = Number.isFinite(Number(estimatedOutput)) ? Number(estimatedOutput) : 0;
  return {
    costUsd: Number(((input * rate.input + output * rate.output) / 1_000_000).toFixed(10)),
    pricingVersion: rate.version,
    usageEstimatedFromChars: (inputTokens == null && inputChars != null) || (outputTokens == null && outputChars != null),
  };
}
module.exports = { estimateAiCost, USD_PER_MILLION_TOKENS };
