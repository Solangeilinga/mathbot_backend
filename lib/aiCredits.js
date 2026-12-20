// lib/aiCredits.js — Budget IA mensuel, réservations atomiques et règlement réel.
const { queryOne, withTransaction } = require("./db");
const { hasActiveSubscription } = require("./subscription");
const { estimateAiCost } = require("./aiPricing");

function positiveConfigNumber(value, fallback, { integer = false } = {}) {
  if (value == null || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || (integer && !Number.isSafeInteger(parsed))) {
    return fallback;
  }
  return parsed;
}

// Invalid environment values must never disable metering or create an unlimited budget.
const CREDIT_USD = positiveConfigNumber(process.env.AI_CREDIT_USD, 0.00001);
const FREE_MONTHLY_CREDITS = positiveConfigNumber(process.env.AI_FREE_MONTHLY_CREDITS, 3000, { integer: true });
const PREMIUM_MONTHLY_CREDITS = positiveConfigNumber(process.env.AI_PREMIUM_MONTHLY_CREDITS, 25000, { integer: true });

function currentPeriodStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString().slice(0, 10);
}

function usdToCredits(costUsd) {
  if (!Number.isFinite(Number(costUsd)) || Number(costUsd) < 0) return null;
  return Math.ceil(Number(costUsd) / CREDIT_USD);
}

function getMonthlyAllowance(isPremium) {
  return isPremium ? PREMIUM_MONTHLY_CREDITS : FREE_MONTHLY_CREDITS;
}

async function getCreditBalance(userId) {
  const periodStart = currentPeriodStart();
  const premium = await hasActiveSubscription(userId);
  const allowance = getMonthlyAllowance(premium);
  const row = await queryOne(
    `SELECT spent_credits, reserved_credits
     FROM ai_credit_accounts WHERE user_id = ? AND period_start = ?`,
    [userId, periodStart]
  );
  const spent = Number(row?.spent_credits || 0);
  const reserved = Number(row?.reserved_credits || 0);
  return {
    periodStart,
    allowance,
    spent,
    reserved,
    remaining: Math.max(0, allowance - spent - reserved),
    isPremium: premium,
    refreshAt: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString(),
  };
}

const RESERVATION_LEASE_MINUTES = 5;
const RESERVATION_SWEEP_BATCH_SIZE = 100;

async function sweepExpiredAiReservations({ limit = RESERVATION_SWEEP_BATCH_SIZE } = {}) {
  const batchSize = Number.isSafeInteger(limit) ? Math.min(500, Math.max(1, limit)) : RESERVATION_SWEEP_BATCH_SIZE;
  return withTransaction(async (client, toPgSql) => {
    const expired = await client.query(
      toPgSql(`SELECT id, user_id, period_start, reserved_credits, actual_credits
        FROM ai_credit_reservations
        WHERE status = 'pending' AND lease_expires_at <= NOW()
        ORDER BY lease_expires_at ASC
        LIMIT ?
        FOR UPDATE SKIP LOCKED`),
      [batchSize]
    );
    for (const reservation of expired.rows) {
      await client.query(
        toPgSql(`UPDATE ai_credit_accounts
          SET reserved_credits = GREATEST(0, reserved_credits - ?),
              spent_credits = spent_credits + ?,
              updated_at = NOW()
          WHERE user_id = ? AND period_start = ?`),
        [reservation.reserved_credits, calculateAbandonedReservationCharge({ actualCredits: reservation.actual_credits, reservedCredits: reservation.reserved_credits }), reservation.user_id, reservation.period_start]
      );
      await client.query(
        toPgSql(`UPDATE ai_credit_reservations
          SET status = 'settled', settled_with_reserved = TRUE, settled_at = NOW()
          WHERE id = ? AND status = 'pending'`),
        [reservation.id]
      );
    }
    return expired.rowCount;
  });
}

function calculateAbandonedReservationCharge({ actualCredits, reservedCredits }) {
  return Math.max(Number(actualCredits || 0), Number(reservedCredits || 0));
}

async function renewAiReservationLease(reservationId) {
  if (!reservationId) return false;
  const { run } = require("./db");
  const result = await run(
    "UPDATE ai_credit_reservations SET lease_expires_at = NOW() + INTERVAL '5 minutes' WHERE id = ? AND status = 'pending'",
    [reservationId]
  );
  return result.changes === 1;
}

async function reserveAiCredits({ userId, feature, credits }) {
  if (!userId || !feature || !Number.isSafeInteger(credits) || credits <= 0) {
    throw new Error("Réservation de crédits invalide.");
  }
  await sweepExpiredAiReservations();
  const premium = await hasActiveSubscription(userId);
  const allowance = getMonthlyAllowance(premium);
  const periodStart = currentPeriodStart();
  const reservationId = require("crypto").randomUUID();

  const reserved = await withTransaction(async (client, toPgSql) => {
    await client.query(
      toPgSql(`INSERT INTO ai_credit_accounts
        (user_id, period_start, allowance_credits, spent_credits, reserved_credits)
        VALUES (?, ?, ?, 0, 0) ON CONFLICT (user_id, period_start) DO NOTHING`),
      [userId, periodStart, allowance]
    );
    const update = await client.query(
      toPgSql(`UPDATE ai_credit_accounts
        SET allowance_credits = ?, reserved_credits = reserved_credits + ?, updated_at = NOW()
        WHERE user_id = ? AND period_start = ?
          AND spent_credits + reserved_credits + ? <= ?
        RETURNING reserved_credits`),
      [allowance, credits, userId, periodStart, credits, allowance]
    );
    if (update.rowCount !== 1) return false;
    await client.query(
      toPgSql(`INSERT INTO ai_credit_reservations
        (id, user_id, period_start, feature, reserved_credits, actual_credits, status, lease_expires_at)
        VALUES (?, ?, ?, ?, ?, 0, 'pending', NOW() + INTERVAL '5 minutes')`),
      [reservationId, userId, periodStart, feature, credits]
    );
    return true;
  });

  if (!reserved) {
    const balance = await getCreditBalance(userId);
    const error = new Error("Budget IA mensuel épuisé ou insuffisant.");
    error.code = "AI_CREDITS_EXHAUSTED";
    error.balance = balance;
    throw error;
  }
  return { id: reservationId, userId, periodStart, reservedCredits: credits };
}

function calculateLateSettlementAdjustment({ oldActualCredits, addedCredits, reservedCredits, settledWithReserved }) {
  if (!settledWithReserved) return addedCredits;
  const previousCharge = Math.max(oldActualCredits, reservedCredits);
  const updatedCharge = Math.max(oldActualCredits + addedCredits, reservedCredits);
  return Math.max(0, updatedCharge - previousCharge);
}

async function addActualAiCredits(reservationId, credits, usageEventId = null) {
  if (!reservationId || !Number.isSafeInteger(credits) || credits <= 0) return;
  await withTransaction(async (client, toPgSql) => {
    const locked = await client.query(
      toPgSql("SELECT status, user_id, period_start, actual_credits, reserved_credits, settled_with_reserved FROM ai_credit_reservations WHERE id = ? FOR UPDATE"),
      [reservationId]
    );
    const reservation = locked.rows[0];
    if (!reservation || !["pending", "settled"].includes(reservation.status)) return;
    if (usageEventId) {
      const event = await client.query(
        toPgSql("INSERT INTO ai_credit_usage_events (event_id, reservation_id, credits) VALUES (?, ?, ?) ON CONFLICT (event_id) DO NOTHING RETURNING event_id"),
        [usageEventId, reservationId, credits]
      );
      if (event.rowCount !== 1) return;
    }

    if (reservation.status === "pending") {
      await client.query(
        toPgSql("UPDATE ai_credit_reservations SET actual_credits = actual_credits + ? WHERE id = ? AND status = 'pending'"),
        [credits, reservationId]
      );
      return;
    }

    // A stream may report usage after the HTTP response has already closed.
    const adjustment = calculateLateSettlementAdjustment({
      oldActualCredits: Number(reservation.actual_credits || 0),
      addedCredits: credits,
      reservedCredits: Number(reservation.reserved_credits || 0),
      settledWithReserved: Boolean(reservation.settled_with_reserved),
    });
    await client.query(
      toPgSql("UPDATE ai_credit_reservations SET actual_credits = actual_credits + ? WHERE id = ? AND status = 'settled'"),
      [credits, reservationId]
    );
    if (adjustment > 0) {
      await client.query(
        toPgSql("UPDATE ai_credit_accounts SET spent_credits = spent_credits + ?, updated_at = NOW() WHERE user_id = ? AND period_start = ?"),
        [adjustment, reservation.user_id, reservation.period_start]
      );
    }
  });
}

async function addActualAiCost(reservationId, costUsd, usageEventId = null) {
  if (costUsd == null || !Number.isFinite(Number(costUsd))) return;
  const credits = usdToCredits(costUsd);
  if (credits != null) await addActualAiCredits(reservationId, credits, usageEventId);
}
async function finalizeAiReservation(reservationId, { chargeReservedOnAbort = false } = {}) {
  if (!reservationId) return;
  await withTransaction(async (client, toPgSql) => {
    const result = await client.query(
      toPgSql("SELECT * FROM ai_credit_reservations WHERE id = ? FOR UPDATE"),
      [reservationId]
    );
    const reservation = result.rows[0];
    if (!reservation || reservation.status !== "pending") return;
    await client.query(
      toPgSql(`UPDATE ai_credit_accounts
        SET reserved_credits = GREATEST(0, reserved_credits - ?),
            spent_credits = spent_credits + ?
        WHERE user_id = ? AND period_start = ?`),
      [reservation.reserved_credits, (chargeReservedOnAbort ? Math.max(Number(reservation.actual_credits || 0), Number(reservation.reserved_credits || 0)) : reservation.actual_credits), reservation.user_id, reservation.period_start]
    );
    await client.query(
      toPgSql("UPDATE ai_credit_reservations SET status = 'settled', settled_with_reserved = ?, settled_at = NOW() WHERE id = ?"),
      [chargeReservedOnAbort, reservationId]
    );
  });
}

function estimateReservationCredits({ feature, inputChars = 0, maxOutputTokens = 1200, imageCount = 0, additionalCredits = 0 }) {
  if (feature === "text_to_speech") {
    const chars = Math.max(0, Number(inputChars) || 0);
    const providerCosts = [];
    if (process.env.ELEVENLABS_API_KEY) {
      const elevenLabs = estimateAiCost({
        provider: "elevenlabs",
        model: "eleven_flash_v2_5",
        inputChars: chars,
      });
      if (elevenLabs.costUsd != null) providerCosts.push(elevenLabs.costUsd);
    }
    if (process.env.GEMINI_API_KEY) {
      // Hypothèse de réservation : 150 mots/minute et environ 6 caractères/mot.
      // Le règlement final utilise la durée PCM réellement produite (25 tokens audio/seconde).
      const promptTokens = Math.ceil((chars + 90) / 4);
      const estimatedAudioTokens = Math.ceil(chars * (25 * 60) / (150 * 6));
      const geminiTts = estimateAiCost({
        provider: "gemini",
        model: "gemini-3.1-flash-tts-preview",
        inputTokens: promptTokens,
        outputTokens: estimatedAudioTokens,
      });
      if (geminiTts.costUsd != null) providerCosts.push(geminiTts.costUsd);
    }
    const additional = Number.isSafeInteger(additionalCredits) ? Math.max(0, additionalCredits) : 0;
    return Math.max(100, usdToCredits(providerCosts.length ? Math.max(...providerCosts) : 0) || 0) + additional;
  }

  // Estimation prudente : on retient le tarif le plus élevé entre le modèle principal et le fallback.
  const inputTokens = Math.ceil(Math.max(0, inputChars) / 3.5) + imageCount * 3000;
  const outputTokens = Math.max(0, maxOutputTokens);
  const geminiEstimate = estimateAiCost({
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    inputTokens,
    outputTokens,
  });
  const groqEstimate = estimateAiCost({
    provider: "groq",
    model: "openai/gpt-oss-120b",
    inputTokens,
    outputTokens,
  });
  // Réserve le coût le plus élevé pour couvrir le fournisseur principal ou le fallback.
  const costs = [geminiEstimate.costUsd, groqEstimate.costUsd].filter(Number.isFinite);
  const cost = costs.length ? Math.max(...costs) : 0;
  // Les opérations non encore tarifées (embeddings/TTS) reçoivent une réserve minimale.
  const minimum = feature === "text_to_speech" ? 100 : feature === "rag_embedding" ? 10 : 1;
  const additional = Number.isSafeInteger(additionalCredits) ? Math.max(0, additionalCredits) : 0;
  return Math.max(minimum, usdToCredits(cost) || 0) + additional;
}

module.exports = {
  CREDIT_USD,
  positiveConfigNumber,
  FREE_MONTHLY_CREDITS,
  PREMIUM_MONTHLY_CREDITS,
  currentPeriodStart,
  usdToCredits,
  getMonthlyAllowance,
  getCreditBalance,
  reserveAiCredits,
  renewAiReservationLease,
  sweepExpiredAiReservations,
  calculateAbandonedReservationCharge,
  addActualAiCost,
  addActualAiCredits,
  calculateLateSettlementAdjustment,
  finalizeAiReservation,
  estimateReservationCredits,
};
