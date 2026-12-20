// lib/aiPricing.js — Estimation indicative des coûts fournisseurs en USD.
// Tarifs API publics vérifiés le 11 décembre 2026. Les modèles inconnus restent non chiffrés.
const USD_PER_MILLION_TOKENS = Object.freeze({
  "groq:openai/gpt-oss-120b": { input: 0.33, output: 0.71, version: "2026-12-11" },
  "gemini:gemini-flash-lite-latest": { input: 0.25, output: 1.50, version: "2026-12-11-paid-tier-estimate" },
  "gemini:gemini-3.1-flash-lite": { input: 0.25, output: 1.50, version: "2026-12-11-paid-tier-estimate" },
  "gemini:gemini-embedding-001": { input: 0.15, output: 0, version: "google-gemini-api-2026-12-11" },
  "gemini:gemini-3.1-flash-tts-preview": { input: 1.00, output: 20.00, version: "google-gemini-tts-2026-12-11" },
});

const USD_PER_THOUSAND_CHARS = Object.freeze({
  "elevenlabs:eleven_flash_v2_5": { input: 0.05, version: "elevenlabs-api-2026-12-11" },
});

function estimateAiCost({ provider, model, inputTokens, outputTokens, inputChars, outputChars, imageCount = 0 }) {
  const key = `${provider}:${model}`;
  const characterRate = USD_PER_THOUSAND_CHARS[key];
  if (characterRate) {
    if (inputChars == null || !Number.isFinite(Number(inputChars))) {
      return { costUsd: null, pricingVersion: null };
    }
    return {
      costUsd: Number(((Math.max(0, Number(inputChars)) * characterRate.input) / 1000).toFixed(10)),
      pricingVersion: characterRate.version,
      usageEstimatedFromChars: true,
    };
  }

  const rate = USD_PER_MILLION_TOKENS[key];
  if (!rate) return { costUsd: null, pricingVersion: null };
  // Gemini inclut normalement les tokens image dans promptTokenCount. On ne les
  // ajoute que si cette métrique manque, afin d'éviter tout double comptage.
  const estimatedImageTokens = inputTokens == null
    ? Math.max(0, Number(imageCount) || 0) * 3000
    : 0;
  const estimatedInput = inputTokens == null && inputChars != null && Number.isFinite(Number(inputChars))
    ? Math.ceil(Number(inputChars) / 4) + estimatedImageTokens
    : inputTokens;
  const estimatedOutput = outputTokens == null && outputChars != null && Number.isFinite(Number(outputChars))
    ? Math.ceil(Number(outputChars) / 4)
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

module.exports = { estimateAiCost, USD_PER_MILLION_TOKENS, USD_PER_THOUSAND_CHARS };
