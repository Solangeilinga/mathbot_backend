const test = require("node:test");
const assert = require("node:assert/strict");
const { requireRole } = require("../middlewares/auth");

function invoke(role, allowed) {
  const req = { user: role ? { id: "user-1", role } : null };
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let nextCalled = false;
  requireRole(...allowed)(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

test("super_admin, admin and support can enter the read-only admin area", () => {
  for (const role of ["super_admin", "admin", "support"]) {
    const result = invoke(role, ["super_admin", "admin", "support"]);
    assert.equal(result.nextCalled, true, role);
    assert.equal(result.res.statusCode, 200, role);
  }
});

test("students and unauthenticated requests are denied admin access", () => {
  for (const role of ["student", null]) {
    const result = invoke(role, ["super_admin", "admin", "support"]);
    assert.equal(result.nextCalled, false, String(role));
    assert.equal(result.res.statusCode, 403, String(role));
  }
});

test("support cannot enter a mutating admin route", () => {
  const result = invoke("support", ["super_admin", "admin"]);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
});

test("only super_admin can change other users' roles", () => {
  assert.equal(invoke("admin", ["super_admin"]).nextCalled, false);
  assert.equal(invoke("support", ["super_admin"]).nextCalled, false);
  assert.equal(invoke("super_admin", ["super_admin"]).nextCalled, true);
});
