import test from "node:test";
import assert from "node:assert/strict";
import { DEVELOPMENT_ADMIN_EMAIL, developmentIdentityAllowed, resolveSignInEmail } from "../lib/developmentAdminLogin";

test("admin username maps to the reserved identity only in development", () => {
  assert.equal(resolveSignInEmail(" admin ", "development"), DEVELOPMENT_ADMIN_EMAIL);
  assert.equal(resolveSignInEmail("ADMIN", "development"), DEVELOPMENT_ADMIN_EMAIL);
  assert.equal(resolveSignInEmail("admin", "production"), "admin");
  assert.equal(resolveSignInEmail("admin", "test"), "admin");
});

test("reserved identity is blocked outside development even if the account was copied", () => {
  assert.equal(developmentIdentityAllowed(DEVELOPMENT_ADMIN_EMAIL, "development"), true);
  for (const environment of ["production", "test", ""]) {
    assert.equal(developmentIdentityAllowed(DEVELOPMENT_ADMIN_EMAIL, environment), false);
    assert.equal(developmentIdentityAllowed(DEVELOPMENT_ADMIN_EMAIL.toUpperCase(), environment), false);
  }
});

test("regular email sign-in normalization is unchanged", () => {
  assert.equal(resolveSignInEmail(" Trader@example.test ", "production"), "trader@example.test");
  assert.equal(developmentIdentityAllowed("trader@example.test", "production"), true);
  assert.equal(resolveSignInEmail(null, "development"), "");
  assert.equal(resolveSignInEmail({}, "development"), "");
});
