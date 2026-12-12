const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

const enabled = Boolean(process.env.DATABASE_URL);
test("PostgreSQL credit settlement is idempotent and safe under concurrency", { skip: !enabled }, async (t) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = `ai-credit-test-${require("crypto").randomUUID()}`;
  const reservationId = require("crypto").randomUUID();
  const periodStart = "2026-12-01";
  const { addActualAiCredits, finalizeAiReservation, sweepExpiredAiReservations } = require("../lib/aiCredits");

  try {
    await pool.query(
      "INSERT INTO users (id, nom, prenom, email, password) VALUES ($1, 'Test', 'AI', $2, 'test')",
      [userId, `${userId}@example.test`]
    );
    await pool.query(
      "INSERT INTO ai_credit_accounts (user_id, period_start, allowance_credits, spent_credits, reserved_credits) VALUES ($1, $2, 1000, 0, 100)",
      [userId, periodStart]
    );
    await pool.query(
      `INSERT INTO ai_credit_reservations
       (id, user_id, period_start, feature, reserved_credits, actual_credits, status, lease_expires_at)
       VALUES ($1, $2, $3, 'chat_message', 100, 0, 'pending', NOW() + INTERVAL '5 minutes')`,
      [reservationId, userId, periodStart]
    );

    await t.test("recordAiUsage is idempotent for a repeated provider event", async () => {
      const logReservationId = require("crypto").randomUUID();
      await pool.query(
        "UPDATE ai_credit_accounts SET reserved_credits = reserved_credits + 100 WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      await pool.query(
        `INSERT INTO ai_credit_reservations
         (id, user_id, period_start, feature, reserved_credits, actual_credits, status, lease_expires_at)
         VALUES ($1, $2, $3, 'chat_message', 100, 0, 'pending', NOW() + INTERVAL '5 minutes')`,
        [logReservationId, userId, periodStart]
      );
      const { recordAiUsage } = require("../lib/aiUsage");
      const usageEventId = require("crypto").randomUUID();
      const payload = {
        userId, feature: "chat_message", provider: "groq", model: "openai/gpt-oss-120b",
        inputTokens: 1000, outputTokens: 100, reservationId: logReservationId, usageEventId,
      };
      await Promise.all([recordAiUsage(payload), recordAiUsage(payload)]);
      const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS count FROM ai_usage_logs WHERE event_id = $1",
        [usageEventId]
      );
      const { rows: reservationRows } = await pool.query(
        "SELECT actual_credits FROM ai_credit_reservations WHERE id = $1",
        [logReservationId]
      );
      assert.equal(rows[0].count, 1);
      assert.ok(Number(reservationRows[0].actual_credits) > 0);
      await finalizeAiReservation(logReservationId);
    });

    await t.test("duplicate provider event charges exactly once, even concurrently", async () => {
      const eventId = require("crypto").randomUUID();
      await Promise.all([
        addActualAiCredits(reservationId, 40, eventId),
        addActualAiCredits(reservationId, 40, eventId),
        addActualAiCredits(reservationId, 40, eventId),
      ]);
      const { rows } = await pool.query(
        "SELECT actual_credits FROM ai_credit_reservations WHERE id = $1",
        [reservationId]
      );
      assert.equal(Number(rows[0].actual_credits), 40);
    });

    await t.test("distinct provider events accumulate without lost updates", async () => {
      await Promise.all([
        addActualAiCredits(reservationId, 15, require("crypto").randomUUID()),
        addActualAiCredits(reservationId, 25, require("crypto").randomUUID()),
      ]);
      const { rows } = await pool.query(
        "SELECT actual_credits FROM ai_credit_reservations WHERE id = $1",
        [reservationId]
      );
      assert.equal(Number(rows[0].actual_credits), 80);
    });

    await t.test("concurrent finalization releases the reservation once", async () => {
      await Promise.all([
        finalizeAiReservation(reservationId),
        finalizeAiReservation(reservationId),
      ]);
      const { rows } = await pool.query(
        "SELECT status FROM ai_credit_reservations WHERE id = $1",
        [reservationId]
      );
      const { rows: accounts } = await pool.query(
        "SELECT spent_credits, reserved_credits FROM ai_credit_accounts WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      assert.equal(rows[0].status, "settled");
      assert.equal(Number(accounts[0].spent_credits), 80);
      assert.equal(Number(accounts[0].reserved_credits), 0);
    });

    await t.test("late usage after a reserved settlement charges only the excess once", async () => {
      const lateReservationId = require("crypto").randomUUID();
      await pool.query(
        "UPDATE ai_credit_accounts SET reserved_credits = 100 WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      await pool.query(
        `INSERT INTO ai_credit_reservations
         (id, user_id, period_start, feature, reserved_credits, actual_credits, status, settled_with_reserved, settled_at, lease_expires_at)
         VALUES ($1, $2, $3, 'chat_message', 100, 0, 'pending', TRUE, NOW(), NOW() - INTERVAL '1 minute')`,
        [lateReservationId, userId, periodStart]
      );
      await sweepExpiredAiReservations();
      const eventId = require("crypto").randomUUID();
      await Promise.all([
        addActualAiCredits(lateReservationId, 140, eventId),
        addActualAiCredits(lateReservationId, 140, eventId),
      ]);
      const { rows: accounts } = await pool.query(
        "SELECT spent_credits, reserved_credits FROM ai_credit_accounts WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      const { rows: late } = await pool.query(
        "SELECT actual_credits, status FROM ai_credit_reservations WHERE id = $1",
        [lateReservationId]
      );
      assert.equal(Number(late[0].actual_credits), 140);
      assert.equal(late[0].status, "settled");
      assert.equal(Number(accounts[0].spent_credits), 220);
      assert.equal(Number(accounts[0].reserved_credits), 0);
    });

    await t.test("parallel sweepers cannot settle the same expired reservation twice", async () => {
      const expiredId = require("crypto").randomUUID();
      await pool.query(
        "UPDATE ai_credit_accounts SET reserved_credits = 50 WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      await pool.query(
        `INSERT INTO ai_credit_reservations
         (id, user_id, period_start, feature, reserved_credits, actual_credits, status, lease_expires_at)
         VALUES ($1, $2, $3, 'chat_message', 50, 10, 'pending', NOW() - INTERVAL '1 minute')`,
        [expiredId, userId, periodStart]
      );
      const counts = await Promise.all([
        sweepExpiredAiReservations({ limit: 10 }),
        sweepExpiredAiReservations({ limit: 10 }),
      ]);
      assert.equal(counts.reduce((sum, count) => sum + count, 0), 1);
      const { rows } = await pool.query(
        "SELECT spent_credits, reserved_credits FROM ai_credit_accounts WHERE user_id = $1 AND period_start = $2",
        [userId, periodStart]
      );
      assert.equal(Number(rows[0].spent_credits), 270);
      assert.equal(Number(rows[0].reserved_credits), 0);
    });
  } finally {
    await pool.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
    await pool.end();
  }
});
