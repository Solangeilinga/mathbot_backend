// controllers/billingController.js
// Paiements hébergés SebPay et activation idempotente des abonnements MathBot.
const crypto = require("crypto");
const { v4: uuidv4 } = require("uuid");
const { query, queryOne, withTransaction } = require("../lib/db");
const { getCreditBalance } = require("../lib/aiCredits");

const PLANS = Object.freeze({
  monthly: { code: "monthly", label: "Mensuel", amount: 1500, durationMonths: 1 },
  quarterly: { code: "quarterly", label: "Trimestriel", amount: 3500, durationMonths: 3 },
});
const CURRENCY = "XOF";
const API_BASE = (process.env.SEBPAY_API_BASE_URL || "https://newapi.sebpay.bj/api/v1").replace(/\/$/, "");

function frontendUrl(path) {
  const base = (process.env.FRONTEND_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("FRONTEND_URL manquant.");
  return base + path;
}

function sebpayHeaders() {
  const publicKey = process.env.SEBPAY_PUBLIC_KEY;
  const secretKey = process.env.SEBPAY_SECRET_KEY;
  if (!publicKey || !secretKey) throw new Error("Les clés SebPay ne sont pas configurées.");
  return {
    "Content-Type": "application/json",
    "X-Public-Key": publicKey,
    "X-Secret-Key": secretKey,
  };
}

async function sebpayRequest(path, options = {}) {
  const response = await fetch(API_BASE + path, {
    ...options,
    headers: { ...sebpayHeaders(), ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.message || body.error || "Erreur retournée par SebPay.";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function getCurrentSubscription(userId) {
  return queryOne(
    "SELECT id, plan_code, status, starts_at, expires_at FROM subscriptions " +
      "WHERE user_id = ? AND status = 'active' AND expires_at > NOW() " +
      "ORDER BY expires_at DESC LIMIT 1",
    [userId]
  );
}

async function getPlans(req, res) {
  return res.json({
    currency: CURRENCY,
    plans: Object.values(PLANS).map((plan) => ({
      code: plan.code,
      label: plan.label,
      amount: plan.amount,
      durationMonths: plan.durationMonths,
    })),
  });
}

async function getMySubscription(req, res) {
  try {
    const [subscription, credits] = await Promise.all([
      getCurrentSubscription(req.user.id),
      getCreditBalance(req.user.id),
    ]);
    const recentOrders = await query(
      "SELECT id, plan_code, amount, currency, status, created_at, paid_at " +
        "FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 5",
      [req.user.id]
    );
    return res.json({
      subscription: subscription || null,
      isPremium: Boolean(subscription),
      credits,
      recentOrders,
    });
  } catch (err) {
    console.error("[billing/me]", err.message);
    return res.status(500).json({ error: "Impossible de récupérer l'abonnement." });
  }
}

async function createCheckout(req, res) {
  const plan = PLANS[req.body && req.body.plan];
  if (!plan) return res.status(400).json({ error: "Formule d'abonnement invalide." });

  let orderId;
  let sessionCreated = false;
  try {
    if (!process.env.SEBPAY_PUBLIC_KEY || !process.env.SEBPAY_SECRET_KEY) {
      return res.status(503).json({ error: "Le paiement n'est pas encore configuré." });
    }
    const user = await queryOne("SELECT id, nom, prenom, email FROM users WHERE id = ?", [req.user.id]);
    if (!user) return res.status(404).json({ error: "Utilisateur introuvable." });

    orderId = uuidv4();
    await query(
      "INSERT INTO payment_orders " +
        "(id, user_id, plan_code, amount, currency, provider, external_reference, status) " +
        "VALUES (?, ?, ?, ?, ?, 'sebpay', ?, 'pending')",
      [orderId, user.id, plan.code, plan.amount, CURRENCY, orderId]
    );

    const backendBase = (process.env.BACKEND_PUBLIC_URL || "").replace(/\/$/, "");
    if (!backendBase) throw new Error("BACKEND_PUBLIC_URL manquant pour recevoir les notifications SebPay.");

    const session = await sebpayRequest("/checkout/sessions", {
      method: "POST",
      body: JSON.stringify({
        amount: plan.amount,
        currency: CURRENCY,
        redirect_url: frontendUrl("/payment/return"),
        cancel_url: frontendUrl("/payment/cancelled"),
        callback_url: backendBase + "/api/billing/webhook",
        external_reference: orderId,
        description: "MathBot - abonnement " + plan.label,
        customer_name: [user.prenom, user.nom].filter(Boolean).join(" "),
        customer_email: user.email,
        metadata: { order_id: orderId, user_id: user.id, plan_code: plan.code },
      }),
    });

    // Dès que SebPay fournit un identifiant, le paiement peut déjà exister
    // chez le prestataire : ne plus marquer la commande failed en cas d’erreur DB.
    sessionCreated = Boolean(session && session.id);
    if (!session.id || !session.checkout_url) {
      throw new Error("SebPay n'a pas retourné de lien de paiement valide.");
    }

    await query(
      "UPDATE payment_orders SET checkout_session_id = ?, updated_at = NOW() WHERE id = ?",
      [session.id, orderId]
    );

    return res.status(201).json({
      orderId,
      checkoutUrl: session.checkout_url,
      expiresAt: session.expires_at || null,
    });
  } catch (err) {
    if (orderId && !sessionCreated) {
      await query(
        "UPDATE payment_orders SET status = 'failed', failure_reason = ?, updated_at = NOW() WHERE id = ? AND status = 'pending'",
        [String(err.message || "Erreur SebPay").slice(0, 500), orderId]
      ).catch(() => {});
    }
    console.error("[billing/checkout]", err.message);
    return res.status(502).json({
      error: "Impossible de créer le paiement pour le moment. Réessaie dans quelques instants.",
    });
  }
}

async function retrieveSebpaySession(sessionId) {
  return sebpayRequest("/checkout/sessions/" + encodeURIComponent(sessionId), { method: "GET" });
}

async function activatePaidOrder(order, session) {
  if (!order || !session || session.transaction_status !== "approved") {
    return { activated: false };
  }
  if (
    String(session.external_reference || "") !== String(order.external_reference) ||
    Number(session.amount) !== Number(order.amount) ||
    String(session.currency || "").toUpperCase() !== String(order.currency).toUpperCase()
  ) {
    throw new Error("Les informations du paiement ne correspondent pas à la commande.");
  }

  return withTransaction(async (client, toPgSql) => {
    const locked = await client.query(
      toPgSql("SELECT * FROM payment_orders WHERE id = ? FOR UPDATE"),
      [order.id]
    );
    const current = locked.rows[0];
    if (!current) throw new Error("Commande de paiement introuvable.");
    if (current.status === "paid") return { activated: true, alreadyProcessed: true };
    if (current.status !== "pending") throw new Error("Cette commande n'est plus payable.");
    if (current.checkout_session_id && String(current.checkout_session_id) !== String(session.id || "")) {
      throw new Error("La session SebPay ne correspond pas à la commande.");
    }

    // Verrou utilisateur : deux paiements simultanés ne peuvent pas calculer
    // leur période d'abonnement à partir de la même date d'expiration.
    const userLock = await client.query(
      toPgSql("SELECT id FROM users WHERE id = ? FOR UPDATE"),
      [current.user_id]
    );
    if (!userLock.rows[0]) throw new Error("Utilisateur associé au paiement introuvable.");

    await client.query(
      toPgSql(
        "UPDATE payment_orders SET status = 'paid', paid_at = NOW(), " +
          "checkout_session_id = COALESCE(checkout_session_id, ?), updated_at = NOW() WHERE id = ?"
      ),
      [session.id, current.id]
    );

    const plan = PLANS[current.plan_code];
    if (!plan) throw new Error("Formule associée à la commande inconnue.");

    const subscriptionId = uuidv4();
    await client.query(
      toPgSql(
        "INSERT INTO subscriptions (id, user_id, payment_order_id, plan_code, status, starts_at, expires_at) " +
          "SELECT ?, ?, ?, ?, 'active', start_at, " +
          "start_at + CASE WHEN ? = 3 THEN INTERVAL '3 months' ELSE INTERVAL '1 month' END " +
          "FROM (SELECT GREATEST(COALESCE(MAX(expires_at), NOW()), NOW()) AS start_at " +
          "FROM subscriptions WHERE user_id = ? AND status = 'active' AND expires_at > NOW()) active_period"
      ),
      [subscriptionId, current.user_id, current.id, current.plan_code, plan.durationMonths, current.user_id]
    );

    return { activated: true, alreadyProcessed: false };
  });
}

async function confirmCheckout(req, res) {
  const sessionId = typeof req.body.checkout_session_id === "string"
    ? req.body.checkout_session_id.trim()
    : "";
  if (!sessionId || sessionId.length > 255) {
    return res.status(400).json({ error: "Identifiant de paiement invalide." });
  }

  try {
    // Lire d'abord la session auprès de SebPay : le navigateur peut revenir
    // alors que l'écriture locale du checkout_session_id a échoué.
    const session = await retrieveSebpaySession(sessionId);
    if (String(session.id || "") !== sessionId) {
      return res.status(409).json({ error: "La session SebPay retournée est incohérente." });
    }

    let order = await queryOne(
      "SELECT * FROM payment_orders WHERE checkout_session_id = ? AND user_id = ?",
      [sessionId, req.user.id]
    );
    if (!order && session.external_reference) {
      order = await queryOne(
        "SELECT * FROM payment_orders WHERE external_reference = ? AND user_id = ?",
        [String(session.external_reference), req.user.id]
      );
    }
    if (!order) return res.status(404).json({ error: "Commande de paiement introuvable." });

    if (
      String(session.external_reference || "") !== String(order.external_reference) ||
      Number(session.amount) !== Number(order.amount) ||
      String(session.currency || "").toUpperCase() !== String(order.currency).toUpperCase()
    ) {
      return res.status(409).json({ error: "Les informations de la session ne correspondent pas à la commande." });
    }
    if (order.checkout_session_id && String(order.checkout_session_id) !== sessionId) {
      return res.status(409).json({ error: "Cette commande est associée à une autre session SebPay." });
    }
    if (!order.checkout_session_id) {
      await query(
        "UPDATE payment_orders SET checkout_session_id = ?, updated_at = NOW() WHERE id = ? AND user_id = ? AND status = 'pending' AND checkout_session_id IS NULL",
        [sessionId, order.id, req.user.id]
      );
      order = await queryOne("SELECT * FROM payment_orders WHERE id = ? AND user_id = ?", [order.id, req.user.id]);
    }

    if (session.transaction_status !== "approved") {
      return res.status(202).json({
        status: session.transaction_status || "pending",
        isPremium: false,
        message: "Le paiement n'est pas encore confirmé.",
      });
    }

    await activatePaidOrder(order, session);
    const subscription = await getCurrentSubscription(req.user.id);
    return res.json({ status: "approved", isPremium: Boolean(subscription), subscription });
  } catch (err) {
    console.error("[billing/confirm]", err.message);
    return res.status(502).json({ error: "La confirmation du paiement a échoué. Réessaie." });
  }
}

function verifyWebhookSignature(req) {
  const secret = process.env.SEBPAY_WEBHOOK_SECRET;
  const header = req.headers["x-sebpay-webhook-signature"];
  if (!secret || typeof header !== "string" || !req.rawBody) return false;

  const timestampMatch = header.match(/(?:^|,)\s*t=(\d+)/);
  const signatureMatches = [...header.matchAll(/(?:^|,)\s*v1=([a-f0-9]{64})(?=,|$)/gi)];
  if (!timestampMatch || signatureMatches.length === 0) return false;

  const timestamp = Number(timestampMatch[1]);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(String(timestamp) + ".")
    .update(req.rawBody)
    .digest();

  // SebPay peut envoyer plusieurs v1 pendant les 24 h suivant une rotation
  // du secret. Accepter toute signature valide, en comparaison constante.
  return signatureMatches.some((match) => {
    const received = Buffer.from(match[1], "hex");
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  });
}

async function handleWebhook(req, res) {
  if (!verifyWebhookSignature(req)) {
    return res.status(401).json({ error: "Signature webhook invalide." });
  }

  const event = req.body || {};
  if (event.status !== "approved" || !event.checkout_session_id) {
    return res.status(200).json({ received: true });
  }

  try {
    const order = await queryOne(
      "SELECT * FROM payment_orders WHERE external_reference = ?",
      [event.external_reference]
    );
    if (!order) return res.status(200).json({ received: true });
    if (order.checkout_session_id && order.checkout_session_id !== event.checkout_session_id) {
      return res.status(400).json({ error: "Session de paiement incohérente." });
    }

    const session = await retrieveSebpaySession(event.checkout_session_id);
    if (String(session.id || "") !== String(event.checkout_session_id)) {
      return res.status(400).json({ error: "La session retournée par SebPay ne correspond pas au webhook." });
    }
    if (session.transaction_status === "approved") {
      await activatePaidOrder(order, session);
    }
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error("[billing/webhook]", err.message);
    // Une réponse non-2xx permet à SebPay de retenter la notification.
    return res.status(503).json({ error: "Traitement du webhook temporairement indisponible." });
  }
}

module.exports = {
  PLANS,
  activatePaidOrder,
  verifyWebhookSignature,
  getPlans,
  getMySubscription,
  createCheckout,
  confirmCheckout,
  handleWebhook,
};
