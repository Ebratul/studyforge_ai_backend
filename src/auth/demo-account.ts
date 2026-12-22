import { hashPassword, verifyPassword } from "better-auth/crypto";
import { getEnv } from "../config/env.js";
import { db } from "../lib/db.js";
import { logger } from "../lib/logger.js";

/**
 * Public demo account (docs/DEMO_ACCOUNT.md). Its e-mail and password are shown pre-filled on the sign-in page, so they are public by
 * design: it is always a plain USER, and the actions that would let one visitor lock the others out (changing the password or e-mail,
 * deleting the account) are refused for it in the auth hooks.
 */
export type DemoAccount = { email: string; password: string };

export function demoAccount(): DemoAccount | null {
  const e = getEnv();
  return e.DEMO_ACCOUNT_ENABLED ? { email: e.DEMO_ACCOUNT_EMAIL, password: e.DEMO_ACCOUNT_PASSWORD } : null;
}

export const isDemoEmail = (email: unknown): boolean => {
  const d = demoAccount();
  return Boolean(d && typeof email === "string" && email.trim().toLowerCase() === d.email);
};

export async function isDemoUser(userId: string | undefined | null): Promise<boolean> {
  if (!userId || !demoAccount()) return false;
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return isDemoEmail(u?.email);
}

let pending: Promise<void> | null = null;

/** Creates the demo user if missing and puts its configured password back if it ever drifted. Safe to call often (memoised per process). */
export function ensureDemoAccount(signUp: (body: { name: string; email: string; password: string }) => Promise<unknown>): Promise<void> {
  const d = demoAccount();
  if (!d) return Promise.resolve();
  pending ??= (async () => {
    const existing = await db.user.findUnique({ where: { email: d.email }, select: { id: true, role: true } });
    if (!existing) {
      await signUp({ name: getEnv().DEMO_ACCOUNT_NAME, email: d.email, password: d.password });
      await db.user.update({ where: { email: d.email }, data: { emailVerified: true } });
      logger.info("demo_account.created");
      return;
    }
    const updates: Promise<unknown>[] = [];
    if (existing.role !== "USER") updates.push(db.user.update({ where: { id: existing.id }, data: { role: "USER" } }));
    const cred = await db.account.findFirst({ where: { userId: existing.id, providerId: "credential" }, select: { id: true, password: true } });
    if (!cred) {
      updates.push(db.account.create({ data: { userId: existing.id, providerId: "credential", accountId: existing.id, password: await hashPassword(d.password) } }));
    } else if (!cred.password || !(await verifyPassword({ hash: cred.password, password: d.password }))) {
      updates.push(db.account.update({ where: { id: cred.id }, data: { password: await hashPassword(d.password) } }));
    }
    await Promise.all(updates);
  })().catch((err) => {
    pending = null; // try again on the next request
    logger.error("demo_account.ensure_failed", { err });
  });
  return pending;
}

/** Tests only. */
export function resetDemoAccountCache() {
  pending = null;
}
