import assert from "node:assert/strict";
import test from "node:test";
import { authConfig } from "../src/lib/auth.config.ts";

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
