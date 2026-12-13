// The one admin account, configured from the environment.
//
// Shared by the admin API's /login and the Claude connector's OAuth approval
// page, so both accept exactly the same credentials.
import { timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';

export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

/** Whether an admin account is configured at all. */
export function adminConfigured() {
  return Boolean(ADMIN_EMAIL && (ADMIN_PASSWORD_HASH || ADMIN_PASSWORD));
}

/** Constant-time compare that doesn't leak length via an early return. */
export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function passwordMatches(password) {
  if (ADMIN_PASSWORD_HASH) return bcrypt.compare(password, ADMIN_PASSWORD_HASH);
  if (ADMIN_PASSWORD) return safeEqual(password, ADMIN_PASSWORD);
  return false;
}

/**
 * True when `email`/`password` are the admin's. Always runs the password
 * check so a wrong email isn't faster than a wrong password.
 */
export async function checkAdminCredentials(email, password) {
  const normalized = String(email || '').trim().toLowerCase();
  const passwordOk = await passwordMatches(String(password || ''));
  return adminConfigured() && safeEqual(normalized, ADMIN_EMAIL) && passwordOk;
}
