import { readFileSync } from 'node:fs';
import type { User } from './identity.ts';

export interface SiteConfig {
  /** The website's cut of each donation, in hundredths of a percent. */
  cutBps: number;
  /** Smallest donation. The dashboard can override this and the next seven. */
  minDonationSats: number;
  /** Largest donation. Above it, donors are asked to get in touch. */
  maxDonationSats: number;
  /** Donations from this size can also be paid to a Bitcoin address. */
  minOnchainSats: number;
  /** Shortest and longest time a donation can be paid out over. Waived rewards stay locked for the longest. */
  minDays: number;
  maxDays: number;
  /** Fewest runners a donor can choose to pay. */
  minRunners: number;
  /** Smallest and largest share of the leaderboard a donor can choose. The largest also bounds the number of runners. */
  minPercent: number;
  maxPercent: number;
  minWithdrawalSats: number;
  /** How long an account must wait between two withdrawals. */
  withdrawalCooldownMinutes: number;
  /** How often each leaderboard is saved. */
  snapshotMinutes: number;
  /** Payouts use each person's lowest score over this many hours. */
  trailingHours: number;
  /** Identities that can never be paid, such as `github:123`. */
  excluded: Set<string>;
  admin?: { github: string; githubId: string };
  /** Opens /dashboard?pass=... while developing with test money. Ignored otherwise. Empty turns it off. */
  dashboardPassword: string;
  /** X handle linked in the footer. Empty hides the link. */
  founderX: string;
}

const DEFAULTS = { cutPercent: 2, minDonationSats: 5000, maxDonationSats: 1_000_000, minOnchainSats: 50_000, minDays: 1, maxDays: 90, minRunners: 5, minPercent: 1, maxPercent: 90, minWithdrawalSats: 100, withdrawalCooldownMinutes: 60, snapshotMinutes: 60, trailingHours: 72, excluded: [] as unknown, founderX: '' as unknown, dashboardPassword: '' as unknown };

/** Parse site.config.json. Anything malformed stops the site rather than guessing. */
export function parseSiteConfig(text: string): SiteConfig {
  const raw = { ...DEFAULTS, ...JSON.parse(text) } as typeof DEFAULTS & { admin?: { github?: unknown; githubId?: unknown } };
  const fail = (problem: string): never => { throw new Error(`site.config.json: ${problem}`); };
  const known = new Set([...Object.keys(DEFAULTS), 'admin']);
  for (const key of Object.keys(raw)) if (!known.has(key)) fail(`unknown setting ${key}`);

  const whole = (name: 'minDonationSats' | 'maxDonationSats' | 'minOnchainSats' | 'minDays' | 'maxDays' | 'minRunners' | 'minPercent' | 'maxPercent' | 'minWithdrawalSats' | 'withdrawalCooldownMinutes' | 'snapshotMinutes' | 'trailingHours', min: number, max: number) => {
    const value = raw[name];
    return Number.isInteger(value) && value >= min && value <= max ? value : fail(`${name} must be a whole number from ${min} to ${max}`);
  };
  const cutBps = typeof raw.cutPercent === 'number' ? Math.round(raw.cutPercent * 100) : NaN;
  if (!(cutBps >= 0 && cutBps <= 5000) || Math.abs(cutBps - raw.cutPercent * 100) > 1e-6) fail('cutPercent must be a number from 0 to 50, with at most two decimals');
  if (!Array.isArray(raw.excluded) || !raw.excluded.every((e) => /^(github|x):\d+$|^nostr:[0-9a-f]{64}$/.test(e))) fail('excluded must be a list such as ["github:123"]');

  const founderX = raw.founderX;
  if (typeof founderX !== 'string' || !/^\w{0,15}$/.test(founderX)) return fail('founderX must be an X handle without the @, or empty');

  const dashboardPassword = raw.dashboardPassword;
  if (typeof dashboardPassword !== 'string') return fail('dashboardPassword must be text, or empty');

  const github = raw.admin?.github, githubId = String(raw.admin?.githubId ?? '');
  if (typeof github !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(github)) return fail('admin.github must be a GitHub handle');
  if (!/^\d+$/.test(githubId)) fail(`admin.githubId must be the numeric id from https://api.github.com/users/${github}`);
  return {
    cutBps,
    minDonationSats: whole('minDonationSats', 1, raw.maxDonationSats),
    maxDonationSats: whole('maxDonationSats', 1, 100_000_000),
    minOnchainSats: whole('minOnchainSats', 1000, 100_000_000),
    minDays: whole('minDays', 1, raw.maxDays),
    maxDays: whole('maxDays', 1, 365),
    minRunners: whole('minRunners', 1, 10_000),
    minPercent: whole('minPercent', 1, raw.maxPercent),
    maxPercent: whole('maxPercent', 1, 100),
    minWithdrawalSats: whole('minWithdrawalSats', 1, 1_000_000),
    withdrawalCooldownMinutes: whole('withdrawalCooldownMinutes', 0, 10_080),
    snapshotMinutes: whole('snapshotMinutes', 5, 180),
    trailingHours: whole('trailingHours', 1, 2160),
    excluded: new Set(raw.excluded as string[]),
    admin: { github, githubId },
    founderX,
    dashboardPassword,
  };
}

export function loadSiteConfig(path: string, required: boolean): SiteConfig {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (err) {
    if (required || (err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${path}. Copy site.config.example.json to it and fill it in.`, { cause: err });
    // A fresh checkout: the defaults, and nobody is admin.
    return { ...parseSiteConfig('{"admin":{"github":"nobody","githubId":"0"}}'), admin: undefined };
  }
  return parseSiteConfig(text);
}

/** Both must match: a handle can be given up and registered again by someone else, an id cannot. */
export function isAdmin(site: SiteConfig, user?: User): boolean {
  return !!user && !!site.admin && user.identity === `github:${site.admin.githubId}` && user.handle.toLowerCase() === site.admin.github.toLowerCase();
}
