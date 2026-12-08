// lib/subscription.js — Vérification centralisée de l'accès Premium.
const { queryOne } = require("./db");

async function hasActiveSubscription(userId) {
  if (!userId) return false;
  const row = await queryOne(
    `SELECT id FROM subscriptions
     WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
     ORDER BY expires_at DESC LIMIT 1`,
    [userId]
  );
  return Boolean(row);
}

module.exports = { hasActiveSubscription };
