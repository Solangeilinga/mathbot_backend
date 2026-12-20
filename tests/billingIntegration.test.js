const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { Pool } = require("pg");
const {
  activatePaidOrder,
  confirmCheckout,
  verifyWebhookSignature,
} = require("../controllers/billingController");

const enabled = Boolean(process.env.DATABASE_URL);

test("SEBPAY webhook signature rejects invalid, altered and stale payloads", () => {
  const previousSecret = process.env.SEBPAY_WEBHOOK_SECRET;
  process.env.SEBPAY_WEBHOOK_SECRET = "integration-test-secret";
  const rawBody = Buffer.from(JSON.stringify({ status: "approved", external_reference: "order-1" }));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac("sha256", process.env.SEBPAY_WEBHOOK_SECRET)
    .update(String(timestamp) + ".")
    .update(rawBody)
    .digest("hex");

  try {
    assert.equal(verifyWebhookSignature({
      headers: { "x-sebpay-webhook-signature": `t=${timestamp},v1=${signature}` },
      rawBody,
    }), true);
    // SebPay peut joindre deux signatures pendant la rotation du secret.
    assert.equal(verifyWebhookSignature({
      headers: { "x-sebpay-webhook-signature": `t=${timestamp},v1=${"0".repeat(64)},v1=${signature}` },
      rawBody,
    }), true);
    assert.equal(verifyWebhookSignature({
      headers: { "x-sebpay-webhook-signature": `t=${timestamp},v1=${"0".repeat(64)}` },
      rawBody,
    }), false);
    assert.equal(verifyWebhookSignature({
      headers: { "x-sebpay-webhook-signature": `t=${timestamp - 600},v1=${signature}` },
      rawBody,
    }), false);
    assert.equal(verifyWebhookSignature({
      headers: { "x-sebpay-webhook-signature": `t=${timestamp},v1=${signature}` },
      rawBody: Buffer.from(rawBody.toString() + " "),
    }), false);
  } finally {
    if (previousSecret === undefined) delete process.env.SEBPAY_WEBHOOK_SECRET;
    else process.env.SEBPAY_WEBHOOK_SECRET = previousSecret;
  }
});

test("SEBPAY payment activation is idempotent under concurrent webhook and confirmation", { skip: !enabled }, async (t) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = `billing-test-${crypto.randomUUID()}`;
  const orderId = crypto.randomUUID();
  const externalReference = `mathbot-${orderId}`;

  try {
    await pool.query(
      "INSERT INTO users (id, nom, prenom, email, password) VALUES ($1, 'Test', 'Billing', $2, 'test')",
      [userId, `${userId}@example.test`]
    );
    await pool.query(
      `INSERT INTO payment_orders
       (id, user_id, plan_code, amount, currency, provider, external_reference, status)
       VALUES ($1, $2, 'monthly', 1500, 'XOF', 'sebpay', $3, 'pending')`,
      [orderId, userId, externalReference]
    );
    const { rows } = await pool.query("SELECT * FROM payment_orders WHERE id = $1", [orderId]);
    const order = rows[0];
    const session = {
      id: `session-${orderId}`,
      transaction_status: "approved",
      external_reference: externalReference,
      amount: 1500,
      currency: "XOF",
    };

    await t.test("two concurrent activations create exactly one subscription", async () => {
      const results = await Promise.all([
        activatePaidOrder(order, session),
        activatePaidOrder(order, session),
      ]);
      assert.equal(results.filter((result) => result.activated).length, 2);
      assert.equal(results.filter((result) => result.alreadyProcessed).length, 1);

      const { rows: orders } = await pool.query(
        "SELECT status, checkout_session_id FROM payment_orders WHERE id = $1",
        [orderId]
      );
      const { rows: subscriptions } = await pool.query(
        "SELECT plan_code, status FROM subscriptions WHERE payment_order_id = $1",
        [orderId]
      );
      assert.equal(orders[0].status, "paid");
      assert.equal(orders[0].checkout_session_id, session.id);
      assert.equal(subscriptions.length, 1);
      assert.equal(subscriptions[0].plan_code, "monthly");
      assert.equal(subscriptions[0].status, "active");
    });

    await t.test("a payment with a mismatched amount cannot activate the order", async () => {
      const invalidOrderId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO payment_orders
         (id, user_id, plan_code, amount, currency, provider, external_reference, status)
         VALUES ($1, $2, 'quarterly', 3500, 'XOF', 'sebpay', $3, 'pending')`,
        [invalidOrderId, userId, `mathbot-${invalidOrderId}`]
      );
      const { rows: invalidRows } = await pool.query(
        "SELECT * FROM payment_orders WHERE id = $1",
        [invalidOrderId]
      );
      await assert.rejects(
        activatePaidOrder(invalidRows[0], {
          ...session,
          id: `session-${invalidOrderId}`,
          external_reference: `mathbot-${invalidOrderId}`,
          amount: 1500,
        }),
        /ne correspondent pas/
      );
      const { rows: unchanged } = await pool.query(
        "SELECT status FROM payment_orders WHERE id = $1",
        [invalidOrderId]
      );
      assert.equal(unchanged[0].status, "pending");
    });
  } finally {
    await pool.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
    await pool.end();
  }
});


test("SEBPAY return reconciles a pending local order when the session id was not saved", { skip: !enabled }, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = `billing-return-${crypto.randomUUID()}`;
  const orderId = crypto.randomUUID();
  const externalReference = `mathbot-return-${orderId}`;
  const sessionId = `session-return-${orderId}`;
  const previousFetch = global.fetch;
  const envKeys = ["SEBPAY_PUBLIC_KEY", "SEBPAY_SECRET_KEY", "SEBPAY_API_BASE_URL"];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  let transactionStatus = "pending";

  try {
    await pool.query(
      "INSERT INTO users (id, nom, prenom, email, password) VALUES ($1, 'Test', 'Return', $2, 'test')",
      [userId, `${userId}@example.test`]
    );
    await pool.query(
      `INSERT INTO payment_orders
       (id, user_id, plan_code, amount, currency, provider, external_reference, status)
       VALUES ($1, $2, 'monthly', 1500, 'XOF', 'sebpay', $3, 'pending')`,
      [orderId, userId, externalReference]
    );

    process.env.SEBPAY_PUBLIC_KEY = "pk_test_integration";
    process.env.SEBPAY_SECRET_KEY = "sk_test_integration";
    process.env.SEBPAY_API_BASE_URL = "https://sebpay.integration.test/api/v1";
    global.fetch = async () => ({
      ok: true,
      json: async () => ({
        id: sessionId,
        transaction_status: transactionStatus,
        external_reference: externalReference,
        amount: 1500,
        currency: "XOF",
      }),
    });

    const invoke = async () => {
      const response = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
      };
      await confirmCheckout({
        body: { checkout_session_id: sessionId },
        user: { id: userId },
      }, response);
      return response;
    };

    const pending = await invoke();
    assert.equal(pending.statusCode, 202);
    assert.equal(pending.body.status, "pending");

    const { rows: reconciled } = await pool.query(
      "SELECT checkout_session_id, status FROM payment_orders WHERE id = $1",
      [orderId]
    );
    assert.equal(reconciled[0].checkout_session_id, sessionId);
    assert.equal(reconciled[0].status, "pending");

    transactionStatus = "approved";
    const approved = await invoke();
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.body.status, "approved");
    assert.equal(approved.body.isPremium, true);

    const { rows: subscriptions } = await pool.query(
      "SELECT id FROM subscriptions WHERE payment_order_id = $1",
      [orderId]
    );
    assert.equal(subscriptions.length, 1);
  } finally {
    global.fetch = previousFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    await pool.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
    await pool.end();
  }
});
