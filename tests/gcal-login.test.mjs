import assert from "node:assert/strict";
import test from "node:test";
import { authConfig } from "../src/lib/auth.config.ts";

test("login carries the account version checked with the password and preserves it across JWT rotations", async () => {
  const { jwt } = authConfig.callbacks;
  const first = await jwt({ token: {}, user: { id: "owner", sessionVersion: 1 } });
  assert.equal(first.sessionVersion, 1);
  assert.equal((await jwt({ token: { ...first } })).sessionVersion, 1);
  const legacy = await jwt({ token: { id: "owner", jti: "pre-upgrade-login" } });
  assert.equal(legacy.sessionVersion, 0);
});

test("the calendar binding follows the login through JWT rotations and changes on sign-in", async () => {
  const { jwt, session } = authConfig.callbacks;
  const user = { id: "staff", organizationId: "clinic" };
  const first = await jwt({ token: {}, user });
  const nextLogin = await jwt({ token: {}, user });
  assert.ok(first.loginId);
  assert.notEqual(nextLogin.loginId, first.loginId);
  const rotated = await jwt({ token: { ...first, jti: "new-jwt" } });
  const activeSession = await session({ token: rotated, session: { user: {} } });
  assert.equal(activeSession.loginId, first.loginId);

  const legacy = await jwt({ token: { id: user.id, jti: "previously-issued-jwt" } });
  assert.equal(legacy.loginId, "previously-issued-jwt");
  assert.equal((await jwt({ token: { ...legacy, jti: "rotated-jwt" } })).loginId, legacy.loginId);
});
