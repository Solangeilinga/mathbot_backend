const { query, queryOne, withTransaction } = require("../lib/db");

function clampInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

async function overview(req, res) {
  try {
    const [users, payments, ai] = await Promise.all([
      queryOne(`
        SELECT COUNT(*)::int AS total_users,
          COUNT(*) FILTER (WHERE account_status = 'active')::int AS active_users,
          COUNT(*) FILTER (WHERE account_status = 'suspended')::int AS suspended_users,
          COUNT(*) FILTER (WHERE role = 'student')::int AS students,
          COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS new_this_month
        FROM users
      `),
      queryOne(`
        SELECT COUNT(*) FILTER (WHERE status = 'paid')::int AS paid_orders,
          COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_orders,
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0)::bigint AS revenue_xof
        FROM payment_orders
      `),
      queryOne(`
        SELECT COUNT(*)::int AS requests,
          COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
          COALESCE(SUM(estimated_cost_usd), 0)::numeric(18,6) AS estimated_cost_usd
        FROM ai_usage_logs WHERE created_at >= date_trunc('month', NOW())
      `),
    ]);
    const premium = await queryOne(
      "SELECT COUNT(DISTINCT user_id)::int AS premium_users FROM subscriptions WHERE status = 'active' AND expires_at > NOW()"
    );
    return res.json({ users, payments, ai, premium_users: premium?.premium_users || 0 });
  } catch (err) {
    console.error("[admin/overview]", err.message);
    return res.status(500).json({ error: "Impossible de charger les indicateurs." });
  }
}

async function listUsers(req, res) {
  const page = clampInt(req.query.page, 1, 1, 100000);
  const limit = clampInt(req.query.limit, 20, 1, 100);
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : "";
  const offset = (page - 1) * limit;
  try {
    const params = [];
    let where = "";
    if (search) {
      params.push("%" + search.replace(/[\\%_]/g, "\\$&") + "%");
      where = "WHERE email ILIKE ? OR nom ILIKE ? OR prenom ILIKE ?";
      params.push(params[0], params[0]);
    }
    const totalRow = await queryOne("SELECT COUNT(*)::int AS total FROM users " + where, params);
    const rows = await query(
      "SELECT u.id, u.nom, u.prenom, u.email, u.role, u.account_status, u.xp, u.niveau, u.created_at, " +
      "EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW()) AS is_premium " +
      "FROM users u " + (search ? "WHERE u.email ILIKE ? OR u.nom ILIKE ? OR u.prenom ILIKE ? " : "") +
      "ORDER BY u.created_at DESC LIMIT ? OFFSET ?",
      search ? [params[0], params[0], params[0], limit, offset] : [limit, offset]
    );
    return res.json({ users: rows, pagination: { page, limit, total: totalRow?.total || 0 } });
  } catch (err) {
    console.error("[admin/users]", err.message);
    return res.status(500).json({ error: "Impossible de charger les utilisateurs." });
  }
}

async function updateUserStatus(req, res) {
  const targetId = String(req.params.id || "");
  const status = req.body?.status;
  if (!targetId || !["active", "suspended"].includes(status)) {
    return res.status(400).json({ error: "Statut utilisateur invalide." });
  }
  if (targetId === req.user.id) return res.status(400).json({ error: "Tu ne peux pas modifier ton propre statut." });
  try {
    const result = await withTransaction(async (client, toPgSql) => {
      const found = await client.query(toPgSql("SELECT id, role, account_status FROM users WHERE id = ? FOR UPDATE"), [targetId]);
      const target = found.rows[0];
      if (!target) return null;
      if (["super_admin", "admin"].includes(target.role) && req.user.role !== "super_admin") {
        const error = new Error("Seul un super administrateur peut modifier ce compte.");
        error.status = 403; throw error;
      }
      await client.query(toPgSql("UPDATE users SET account_status = ? WHERE id = ?"), [status, targetId]);
      await client.query(toPgSql(
        "INSERT INTO admin_audit_logs (actor_user_id, action, target_user_id, details) VALUES (?, ?, ?, ?::jsonb)"
      ), [req.user.id, "user.status_changed", targetId, JSON.stringify({ from: target.account_status, to: status })]);
      return { id: targetId, status };
    });
    if (!result) return res.status(404).json({ error: "Utilisateur introuvable." });
    return res.json({ user: result });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error("[admin/user-status]", err.message);
    return res.status(500).json({ error: "Impossible de modifier ce compte." });
  }
}

async function updateUserRole(req, res) {
  const targetId = String(req.params.id || "");
  const role = req.body?.role;
  const allowed = ["admin", "support", "student"];
  if (!targetId || !allowed.includes(role)) return res.status(400).json({ error: "Rôle invalide." });
  if (targetId === req.user.id) return res.status(400).json({ error: "Tu ne peux pas modifier ton propre rôle." });
  try {
    const result = await withTransaction(async (client, toPgSql) => {
      const found = await client.query(toPgSql("SELECT id, role FROM users WHERE id = ? FOR UPDATE"), [targetId]);
      const target = found.rows[0];
      if (!target) return null;
      await client.query(toPgSql("UPDATE users SET role = ? WHERE id = ?"), [role, targetId]);
      await client.query(toPgSql(
        "INSERT INTO admin_audit_logs (actor_user_id, action, target_user_id, details) VALUES (?, ?, ?, ?::jsonb)"
      ), [req.user.id, "user.role_changed", targetId, JSON.stringify({ from: target.role, to: role })]);
      return { id: targetId, role };
    });
    if (!result) return res.status(404).json({ error: "Utilisateur introuvable." });
    return res.json({ user: result });
  } catch (err) {
    console.error("[admin/user-role]", err.message);
    return res.status(500).json({ error: "Impossible de modifier le rôle." });
  }
}

async function listPayments(req, res) {
  const limit = clampInt(req.query.limit, 50, 1, 100);
  try {
    const rows = await query(
      "SELECT p.id, p.plan_code, p.amount, p.currency, p.status, p.provider, p.created_at, p.paid_at, " +
      "u.id AS user_id, u.email, u.nom, u.prenom " +
      "FROM payment_orders p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT ?",
      [limit]
    );
    return res.json({ payments: rows });
  } catch (err) {
    console.error("[admin/payments]", err.message);
    return res.status(500).json({ error: "Impossible de charger les paiements." });
  }
}

async function listAiUsage(req, res) {
  const limit = clampInt(req.query.limit, 50, 1, 100);
  try {
    const [rows, totals] = await Promise.all([
      query(
        "SELECT l.id, l.feature, l.provider, l.model, l.input_tokens, l.output_tokens, l.total_tokens, " +
        "l.estimated_cost_usd, l.status, l.created_at, u.email " +
        "FROM ai_usage_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT ?",
        [limit]
      ),
      queryOne(
        "SELECT COUNT(*)::int AS requests, COALESCE(SUM(total_tokens),0)::bigint AS total_tokens, " +
        "COALESCE(SUM(estimated_cost_usd),0)::numeric(18,6) AS estimated_cost_usd FROM ai_usage_logs"
      ),
    ]);
    return res.json({ usage: rows, totals });
  } catch (err) {
    console.error("[admin/ai-usage]", err.message);
    return res.status(500).json({ error: "Impossible de charger la consommation IA." });
  }
}

async function listAuditLogs(req, res) {
  const limit = clampInt(req.query.limit, 50, 1, 100);
  try {
    const logs = await query(
      "SELECT a.id, a.action, a.target_user_id, a.details, a.created_at, u.email AS actor_email " +
      "FROM admin_audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.created_at DESC LIMIT ?",
      [limit]
    );
    return res.json({ logs });
  } catch (err) {
    console.error("[admin/audit]", err.message);
    return res.status(500).json({ error: "Impossible de charger le journal d'administration." });
  }
}


async function learning(req, res) {
  try {
    const [content, attempts, progress] = await Promise.all([
      queryOne(
        "SELECT (SELECT COUNT(*)::int FROM exam_subjects) AS exam_subjects, " +
        "(SELECT COUNT(*)::int FROM exercise_quizzes) AS quizzes, " +
        "(SELECT COUNT(*)::int FROM progression) AS progression_records"
      ),
      query(
        "SELECT status, COUNT(*)::int AS total FROM exam_attempts GROUP BY status ORDER BY status"
      ),
      queryOne(
        "SELECT COALESCE(SUM(sessions),0)::bigint AS sessions, " +
        "COALESCE(SUM(exercices),0)::bigint AS exercises, " +
        "COALESCE(SUM(reussites),0)::bigint AS successes FROM progression"
      ),
    ]);
    return res.json({ content, attempts, progress });
  } catch (err) {
    console.error("[admin/learning]", err.message);
    return res.status(500).json({ error: "Impossible de charger les indicateurs pédagogiques." });
  }
}
\nmodule.exports = { overview, listUsers, updateUserStatus, updateUserRole, listPayments, listAiUsage, listAuditLogs, learning };
