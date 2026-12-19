const test = require("node:test");
const assert = require("node:assert/strict");

const dbPath = require.resolve("../lib/db");
const originalDb = require.cache[dbPath];
const originalEmail = process.env.BOOTSTRAP_ADMIN_EMAIL;

let user = { id: "user-1", email: "solangeilinga@gmail.com", role: "student" };
let existingSuperAdmin = null;
let calls = [];
let transactionCount = 0;

const dbMock = {
  withTransaction: async (callback) => {
    transactionCount += 1;
    return callback({
      query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes("SELECT pg_advisory_xact_lock")) return { rows: [] };
        if (sql.includes("SELECT id, email, role FROM users")) {
          return { rows: user ? [user] : [] };
        }
        if (sql.includes("SELECT id FROM users WHERE role = 'super_admin'")) {
          return { rows: existingSuperAdmin ? [existingSuperAdmin] : [] };
        }
        if (sql.includes("UPDATE users SET role = 'super_admin'")) return { rows: [] };
        if (sql.includes("INSERT INTO admin_audit_logs")) return { rows: [] };
        throw new Error("Unexpected SQL in bootstrap test: " + sql);
      },
    });
  },
};

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: dbMock,
};
const { bootstrap } = require("../scripts/bootstrapSuperAdmin");

function reset() {
  user = { id: "user-1", email: "solangeilinga@gmail.com", role: "student" };
  existingSuperAdmin = null;
  calls = [];
  transactionCount = 0;
  process.env.BOOTSTRAP_ADMIN_EMAIL = "solangeilinga@gmail.com";
}

test("bootstrap rejects a missing or invalid email before opening a transaction", async () => {
  reset();
  delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  await assert.rejects(bootstrap(), /BOOTSTRAP_ADMIN_EMAIL/);
  assert.equal(transactionCount, 0);

  process.env.BOOTSTRAP_ADMIN_EMAIL = "not-an-email";
  await assert.rejects(bootstrap(), /BOOTSTRAP_ADMIN_EMAIL/);
  assert.equal(transactionCount, 0);
});

test("bootstrap refuses to create an administrator when the account does not exist", async () => {
  reset();
  user = null;
  await assert.rejects(bootstrap(), /Aucun compte MathBot/);
  assert.equal(calls.filter((c) => c.sql.includes("UPDATE users")).length, 0);
  assert.equal(calls.filter((c) => c.sql.includes("INSERT INTO admin_audit_logs")).length, 0);
});

test("bootstrap is idempotent when the target is already super administrator", async () => {
  reset();
  user.role = "super_admin";
  const result = await bootstrap();
  assert.deepEqual(result, { alreadyConfigured: true, email: user.email });
  assert.equal(calls.filter((c) => c.sql.includes("UPDATE users")).length, 0);
  assert.equal(calls.filter((c) => c.sql.includes("INSERT INTO admin_audit_logs")).length, 0);
});

test("bootstrap refuses to replace an existing super administrator", async () => {
  reset();
  existingSuperAdmin = { id: "other-root" };
  await assert.rejects(bootstrap(), /Un super administrateur existe déjà/);
  assert.equal(calls.filter((c) => c.sql.includes("UPDATE users")).length, 0);
  assert.equal(calls.filter((c) => c.sql.includes("INSERT INTO admin_audit_logs")).length, 0);
});

test("bootstrap promotes the existing account, activates it and records an audit event", async () => {
  reset();
  const result = await bootstrap();
  assert.deepEqual(result, { alreadyConfigured: false, email: user.email });
  assert.equal(calls[0].sql, "SELECT pg_advisory_xact_lock(716204, 1)");
  const update = calls.find((c) => c.sql.includes("UPDATE users SET role = 'super_admin'"));
  assert.deepEqual(update.params, ["user-1"]);
  const audit = calls.find((c) => c.sql.includes("INSERT INTO admin_audit_logs"));
  assert.deepEqual(audit.params.slice(0, 3), ["user-1", "admin.bootstrap_super_admin", "user-1"]);
  assert.deepEqual(JSON.parse(audit.params[3]), { email: user.email });
});

test.after(() => {
  if (originalDb) require.cache[dbPath] = originalDb;
  else delete require.cache[dbPath];
  if (originalEmail === undefined) delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  else process.env.BOOTSTRAP_ADMIN_EMAIL = originalEmail;
});
