const test = require("node:test");
const assert = require("node:assert/strict");

// Isolate the controller from a real database while exercising its transaction
// flow, validation, target-account protections and audit-log writes.
const dbPath = require.resolve("../lib/db");
const dbMock = {
  query: async () => { throw new Error("Unexpected top-level query in controller test"); },
  queryOne: async () => { throw new Error("Unexpected top-level queryOne in controller test"); },
  withTransaction: async (callback) => callback({
    query: async (sql, params = []) => {
      if (sql.includes("SELECT id, role, account_status FROM users")) {
        return { rows: dbMock.target ? [dbMock.target] : [] };
      }
      if (sql.includes("SELECT id, role FROM users")) {
        return { rows: dbMock.target ? [dbMock.target] : [] };
      }
      if (sql.includes("INSERT INTO admin_audit_logs")) {
        dbMock.auditWrites.push({ sql, params });
        return { rows: [] };
      }
      if (sql.includes("UPDATE users SET account_status")) {
        dbMock.statusWrites.push(params);
        return { rows: [] };
      }
      if (sql.includes("UPDATE users SET role")) {
        dbMock.roleWrites.push(params);
        return { rows: [] };
      }
      throw new Error("Unexpected SQL in controller test: " + sql);
    },
  }, (sql) => sql.replace(/\?/g, () => "$1")),
};
dbMock.reset = () => {
  dbMock.target = { id: "target-1", role: "student", account_status: "active" };
  dbMock.auditWrites = [];
  dbMock.statusWrites = [];
  dbMock.roleWrites = [];
};
dbMock.reset();

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: dbMock,
};
const controller = require("../controllers/adminController");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("admin can suspend a student and the change is audited", async () => {
  dbMock.reset();
  const res = response();
  await controller.updateUserStatus(
    { params: { id: "target-1" }, body: { status: "suspended" }, user: { id: "admin-1", role: "admin" } },
    res
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.user, { id: "target-1", status: "suspended" });
  assert.equal(dbMock.statusWrites.length, 1);
  assert.deepEqual(dbMock.statusWrites[0], ["suspended", "target-1"]);
  assert.equal(dbMock.auditWrites.length, 1);
  assert.equal(dbMock.auditWrites[0].params[1], "user.status_changed");
  assert.deepEqual(JSON.parse(dbMock.auditWrites[0].params[3]), { from: "active", to: "suspended" });
});

test("admin cannot suspend another admin or super administrator", async () => {
  for (const role of ["admin", "super_admin"]) {
    dbMock.reset();
    dbMock.target.role = role;
    const res = response();
    await controller.updateUserStatus(
      { params: { id: "target-1" }, body: { status: "suspended" }, user: { id: "admin-1", role: "admin" } },
      res
    );
    assert.equal(res.statusCode, 403, role);
    assert.equal(dbMock.statusWrites.length, 0, role);
    assert.equal(dbMock.auditWrites.length, 0, role);
  }
});

test("an administrator cannot change their own status", async () => {
  dbMock.reset();
  const res = response();
  await controller.updateUserStatus(
    { params: { id: "admin-1" }, body: { status: "suspended" }, user: { id: "admin-1", role: "admin" } },
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(dbMock.statusWrites.length, 0);
});

test("invalid status and unknown target are rejected", async () => {
  dbMock.reset();
  const invalid = response();
  await controller.updateUserStatus(
    { params: { id: "target-1" }, body: { status: "deleted" }, user: { id: "admin-1", role: "admin" } },
    invalid
  );
  assert.equal(invalid.statusCode, 400);

  dbMock.reset();
  dbMock.target = null;
  const missing = response();
  await controller.updateUserStatus(
    { params: { id: "missing" }, body: { status: "active" }, user: { id: "admin-1", role: "admin" } },
    missing
  );
  assert.equal(missing.statusCode, 404);
});

test("super administrator can change another user's role and the change is audited", async () => {
  dbMock.reset();
  const res = response();
  await controller.updateUserRole(
    { params: { id: "target-1" }, body: { role: "support" }, user: { id: "root-1", role: "super_admin" } },
    res
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.user, { id: "target-1", role: "support" });
  assert.equal(dbMock.roleWrites.length, 1);
  assert.deepEqual(dbMock.roleWrites[0], ["support", "target-1"]);
  assert.equal(dbMock.auditWrites.length, 1);
  assert.equal(dbMock.auditWrites[0].params[1], "user.role_changed");
  assert.deepEqual(JSON.parse(dbMock.auditWrites[0].params[3]), { from: "student", to: "support" });
});

test("role changes reject self-modification, invalid roles and unknown users", async () => {
  dbMock.reset();
  const self = response();
  await controller.updateUserRole(
    { params: { id: "root-1" }, body: { role: "admin" }, user: { id: "root-1", role: "super_admin" } },
    self
  );
  assert.equal(self.statusCode, 400);

  const invalid = response();
  await controller.updateUserRole(
    { params: { id: "target-1" }, body: { role: "super_admin" }, user: { id: "root-1", role: "super_admin" } },
    invalid
  );
  assert.equal(invalid.statusCode, 400);

  dbMock.reset();
  dbMock.target = null;
  const missing = response();
  await controller.updateUserRole(
    { params: { id: "missing" }, body: { role: "admin" }, user: { id: "root-1", role: "super_admin" } },
    missing
  );
  assert.equal(missing.statusCode, 404);
  assert.equal(dbMock.roleWrites.length, 0);
});
