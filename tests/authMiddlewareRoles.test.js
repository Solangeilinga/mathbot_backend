const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "admin-middleware-test-secret";

const dbPath = require.resolve("../lib/db");
const dbMock = {
  user: { id: "user-1", email: "student@example.test", role: "student", account_status: "active" },
  queryOne: async () => dbMock.user,
};
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: dbMock,
};
const { authMiddleware } = require("../middlewares/auth");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function request(token) {
  return { headers: { authorization: token ? "Bearer " + token : "" } };
}

test("authorization role is loaded from PostgreSQL, not trusted from JWT claims", async () => {
  dbMock.user = { id: "user-1", email: "student@example.test", role: "student", account_status: "active" };
  const token = jwt.sign({ id: "user-1", role: "super_admin" }, process.env.JWT_SECRET);
  const req = request(token);
  const res = response();
  let nextCalled = false;

  await authMiddleware(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(req.user.role, "student");
  assert.equal(req.user.account_status, "active");
});

test("suspended accounts are rejected even with a valid token", async () => {
  dbMock.user = { id: "user-1", email: "student@example.test", role: "admin", account_status: "suspended" };
  const token = jwt.sign({ id: "user-1", role: "super_admin" }, process.env.JWT_SECRET);
  const res = response();
  let nextCalled = false;

  await authMiddleware(request(token), res, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /suspendu/i);
});

test("a valid token for a deleted account is rejected", async () => {
  dbMock.user = null;
  const token = jwt.sign({ id: "deleted-user" }, process.env.JWT_SECRET);
  const res = response();
  let nextCalled = false;

  await authMiddleware(request(token), res, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
});

test("missing and invalid tokens are rejected", async () => {
  const missing = response();
  await authMiddleware(request(null), missing, () => assert.fail("next must not run"));
  assert.equal(missing.statusCode, 401);

  const invalid = response();
  await authMiddleware(request("not-a-valid-token"), invalid, () => assert.fail("next must not run"));
  assert.equal(invalid.statusCode, 401);
});
