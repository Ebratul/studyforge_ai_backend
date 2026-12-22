import { beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { resetDemoAccountCache } from "../../src/auth/demo-account.js";
import { db } from "../../src/lib/db.js";
import { client, makeApp, type TestApp } from "../helpers/http.js";
import { TEST_ORIGIN } from "../helpers/users.js";
import { withEnv } from "../helpers/with-env.js";

/** docs/DEMO_ACCOUNT.md: a shared, pre-filled demo login that visitors cannot lock each other out of. */
const EMAIL = "demo@example.com";
const PASSWORD = "demo1234";
let t: TestApp;
beforeEach(async () => {
  t = makeApp();
  resetDemoAccountCache();
  await db.user.deleteMany({ where: { email: EMAIL } });
});

async function signIn(email = EMAIL, password = PASSWORD) {
  const res = await t.app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { origin: TEST_ORIGIN, "content-type": "application/json", "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200)}` },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { res, headers: new Headers({ cookie }) };
}

describe("demo account", () => {
  it("is advertised with its credentials and created on its first sign-in as a verified, plain USER", async () => {
    expect(await (await t.app.request("/api/auth-providers")).json()).toMatchObject({ demo: { email: EMAIL, password: PASSWORD } });
    expect(await db.user.findUnique({ where: { email: EMAIL } })).toBeNull();
    const { res } = await signIn();
    expect(res.status).toBe(200);
    const user = await db.user.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user).toMatchObject({ role: "USER", status: "ACTIVE", emailVerified: true, name: "Demo Student" });
    expect(await db.userProfile.count({ where: { userId: user.id } })).toBe(1);
  });

  it("refuses password change, account deletion and linking for the demo user", async () => {
    await signIn();
    const { headers } = await signIn();
    const c = client(t, { headers });
    const change = await c.post("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "hijacked" });
    expect(change.status).toBe(403);
    expect((await change.json()).code).toBe("DEMO_ACCOUNT_LOCKED");
    expect((await c.post("/api/auth/delete-user", { password: PASSWORD })).status).toBe(403);
    expect((await c.post("/api/auth/change-email", { newEmail: "mine@example.com" })).status).toBe(403);
    expect((await signIn()).res.status).toBe(200); // still the public password
  });

  it("repairs a drifted password and an elevated role on the next sign-in", async () => {
    await signIn();
    const user = await db.user.findUniqueOrThrow({ where: { email: EMAIL } });
    await db.account.updateMany({ where: { userId: user.id, providerId: "credential" }, data: { password: await hashPassword("something-else") } });
    await db.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    resetDemoAccountCache(); // a new server process
    expect((await signIn()).res.status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("USER");
  });

  it("does not affect other users and can be switched off", async () => {
    await withEnv({ DEMO_ACCOUNT_ENABLED: "false" }, async () => {
      expect(await (await t.app.request("/api/auth-providers")).json()).toMatchObject({ demo: null });
      expect((await signIn()).res.status).toBe(401);
      expect(await db.user.findUnique({ where: { email: EMAIL } })).toBeNull();
    });
  });
});
