// One-time bootstrap of the first super administrator.
// Run with BOOTSTRAP_ADMIN_EMAIL set in the server environment.
require("dotenv").config();
const { withTransaction } = require("../lib/db");

async function bootstrap() {
  const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Définis BOOTSTRAP_ADMIN_EMAIL avec l'adresse du compte à promouvoir.");
  }

  const result = await withTransaction(async (client) => {
    // Serialize simultaneous bootstrap attempts, including when no admin row exists yet.
    await client.query("SELECT pg_advisory_xact_lock(716204, 1)");
    const found = await client.query(
      "SELECT id, email, role FROM users WHERE LOWER(email) = LOWER($1) FOR UPDATE",
      [email]
    );
    const user = found.rows[0];
    if (!user) throw new Error("Aucun compte MathBot ne correspond à cette adresse. Crée d'abord le compte normalement.");
    if (user.role === "super_admin") return { alreadyConfigured: true, email: user.email };

    const existing = await client.query("SELECT id FROM users WHERE role = 'super_admin' LIMIT 1 FOR UPDATE");
    if (existing.rows.length) throw new Error("Un super administrateur existe déjà. Aucun changement effectué.");

    await client.query("UPDATE users SET role = 'super_admin', account_status = 'active' WHERE id = $1", [user.id]);
    await client.query(
      "INSERT INTO admin_audit_logs (actor_user_id, action, target_user_id, details) VALUES ($1, $2, $3, $4::jsonb)",
      [user.id, "admin.bootstrap_super_admin", user.id, JSON.stringify({ email: user.email })]
    );
    return { alreadyConfigured: false, email: user.email };
  });

  console.log(result.alreadyConfigured
    ? "Le compte est déjà super administrateur."
    : "Premier super administrateur configuré.");
  console.log("Adresse :", result.email);
  return result;
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error("[bootstrap-super-admin]", err.message);
    process.exitCode = 1;
  });
}

module.exports = { bootstrap };
