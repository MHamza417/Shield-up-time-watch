import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import { query, queryOne } from '../db/pool';

export interface User { id: number; email: string; password_hash: string; role: string }

/** Creates the admin from ADMIN_EMAIL / ADMIN_PASSWORD, or updates the password if it changed. */
export async function seedAdmin(): Promise<void> {
  const email = env.ADMIN_EMAIL.toLowerCase();
  const existing = await queryOne<User>('SELECT * FROM users WHERE email = $1', [email]);
  if (!existing) {
    await query('INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)', [email, await bcrypt.hash(env.ADMIN_PASSWORD, 12), 'admin']);
    console.log(`[auth] admin user created: ${email}`);
  } else if (!(await bcrypt.compare(env.ADMIN_PASSWORD, existing.password_hash))) {
    await query('UPDATE users SET password_hash = $2 WHERE id = $1', [existing.id, await bcrypt.hash(env.ADMIN_PASSWORD, 12)]);
    console.log('[auth] admin password updated from environment');
  }
}

// Constant-time-ish login: always run bcrypt so response time doesn't reveal whether the email exists.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export async function verifyLogin(email: string, password: string): Promise<User | null> {
  const normalizedEmail = email.toLowerCase() === 'admin' ? env.ADMIN_EMAIL.toLowerCase() : email.toLowerCase();
  const user = await queryOne<User>('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  return user && ok ? user : null;
}
