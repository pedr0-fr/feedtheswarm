import { randomBytes } from 'node:crypto';
import { loadSiteConfig } from './site-config.ts';

const env = process.env;
const production = env.NODE_ENV === 'production';

function need(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

function int(name: string, fallback: number): number {
  const value = env[name] ? Number(env[name]) : fallback;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return value;
}

const payments = env.PAYMENTS || (production ? 'off' : 'mock');
const port = int('PORT', 3000);

export const config = {
  production,
  port,
  /** Provider names, see src/payments/index.ts. Payouts use the same provider unless PAYOUTS says otherwise. */
  payments,
  payouts: env.PAYOUTS || payments,
  baseUrl: new URL(production ? need('BASE_URL') : env.BASE_URL || `http://localhost:${port}`).origin,
  dbPath: env.DB_PATH || 'data/swarm.db',
  site: loadSiteConfig(env.SITE_CONFIG || 'site.config.json', production),
  // In production this must be stable, or every restart signs everyone out.
  sessionSecret: production ? need('SESSION_SECRET') : env.SESSION_SECRET || randomBytes(32).toString('hex'),
  // Only set this behind a reverse proxy that overwrites X-Forwarded-For.
  trustProxy: env.TRUST_PROXY === 'true',
  github: { id: env.GITHUB_CLIENT_ID || '', secret: env.GITHUB_CLIENT_SECRET || '' },
  x: { id: env.X_CLIENT_ID || '', secret: env.X_CLIENT_SECRET || '' },
  /** The most one person can take of a day's payout, in hundredths of a percent. */
  capBps: int('MAX_SHARE_BPS', 2000),
};

if (production && !config.dbPath.startsWith('/')) throw new Error('DB_PATH must be an absolute path in production');
if (production && config.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
