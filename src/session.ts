import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from './config.ts';
import type { User } from './identity.ts';

const NAME = config.production ? '__Host-session' : 'session';
/** How long a sign-in lasts. */
const SESSION_SECONDS = 3600;
export const cookieOptions = { httpOnly: true, sameSite: 'Lax', secure: config.production, path: '/' } as const;
const sign = (body: string) => createHmac('sha256', config.sessionSecret).update(body).digest();

export function setUser(c: Context, user: User) {
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_SECONDS * 1000 })).toString('base64url');
  setCookie(c, NAME, `${body}.${sign(body).toString('base64url')}`, { ...cookieOptions, maxAge: SESSION_SECONDS });
}
export const clearUser = (c: Context) => { deleteCookie(c, NAME, cookieOptions); };

export function getUser(c: Context): User | undefined {
  const [body, mac] = (getCookie(c, NAME) ?? '').split('.');
  if (!body || !mac) return;
  const given = Buffer.from(mac, 'base64url');
  const wanted = sign(body);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  // The upper bound ends sign-ins made when they lasted longer.
  const left = data.exp - Date.now();
  return left > 0 && left <= SESSION_SECONDS * 1000 && data.identity ? { identity: data.identity, handle: data.handle } : undefined;
}
