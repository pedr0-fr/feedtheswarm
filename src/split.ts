import type { Entry } from './coordinators/types.ts';

export interface Share extends Entry { sats: number }

/**
 * Who a donor pays: the top N people (`top:25`) or the top N percent (`pct:10`). The limits are set on the
 * dashboard. `maxPercent` bounds both kinds, so nobody can simply pay the whole leaderboard.
 */
export interface AudienceLimits { minRunners: number; minPercent: number; maxPercent: number }

/** The most people a `top:N` donation can name on a leaderboard of this size. Zero means the size is not known yet. */
export const maxRunners = (size: number, l: AudienceLimits) => size ? Math.max(l.minRunners, Math.floor((size * l.maxPercent) / 100)) : 1_000_000;

/** Why an audience is not allowed, or undefined if it is. */
export function audienceProblem(audience: unknown, size: number, l: AudienceLimits): string | undefined {
  const [, kind, digits] = /^(top|pct):([1-9]\d{0,6})$/.exec(typeof audience === 'string' ? audience : '') ?? [];
  const n = Number(digits);
  if (kind === 'pct') return n >= l.minPercent && n <= l.maxPercent ? undefined : `Choose from ${l.minPercent}% to ${l.maxPercent}% of the leaderboard.`;
  const max = maxRunners(size, l);
  if (kind === 'top' && n >= l.minRunners && n <= max) return;
  return size ? `Choose from ${l.minRunners} to ${max.toLocaleString('en-US')} runners.` : `Choose at least ${l.minRunners} runners.`;
}

export function audienceLabel(audience: string): string {
  const [kind, n] = audience.split(':');
  return kind === 'pct' ? `top ${n}%` : `top ${n}`;
}

/** `ranked` is best first and holds only people with a positive confirmed score. */
export function pickAudience(ranked: Entry[], audience: string): Entry[] {
  const [kind, n] = audience.split(':');
  return ranked.slice(0, kind === 'pct' ? Math.ceil((ranked.length * Number(n)) / 100) : Number(n));
}

/**
 * Split all of `pot` in proportion to score, with nobody above `capBps`. What the cap trims flows
 * to the others. In a group too small for the cap, everyone gets an equal share instead.
 */
export function split(people: Entry[], pot: number, capBps: number): Share[] {
  if (!people.length || pot <= 0) return [];
  const cap = Math.max(Math.floor((pot * capBps) / 10_000), Math.ceil(pot / people.length));
  let left = pot;
  let weight = people.reduce((sum, p) => sum + p.score, 0);
  const part = (score: number) => Number((BigInt(left) * BigInt(score)) / BigInt(weight));

  const shares: Share[] = [];
  let i = 0;
  for (; i < people.length && part(people[i]!.score) >= cap && left >= cap; i++) {
    shares.push({ ...people[i]!, sats: cap });
    left -= cap;
    weight -= people[i]!.score;
  }
  const rest = people.slice(i).map((p) => ({ ...p, sats: part(p.score) }));
  // Rounding leaves less than one sat per person over. It goes to the best ranked.
  let extra = rest.length ? left - rest.reduce((sum, p) => sum + p.sats, 0) : 0;
  for (const p of rest) if (extra > 0) { p.sats++; extra--; }
  return [...shares, ...rest].filter((s) => s.sats > 0);
}

/** What a whole donation would pay each person in its audience if the ranking stayed as it is, best first. People who would get nothing stay in, with 0. */
export function distribution(ranked: Entry[], audience: string, pot: number, days: number, capBps: number): Share[] {
  const people = pickAudience(ranked, audience);
  // Daily parts differ by at most one sat, so there are only two sizes to work out.
  const parts = new Map<number, number>();
  for (let day = 1; day <= days; day++) {
    const due = Math.floor((pot * day) / days) - Math.floor((pot * (day - 1)) / days);
    parts.set(due, (parts.get(due) ?? 0) + 1);
  }
  const sums = new Map<string, number>();
  for (const [due, times] of parts) for (const s of split(people, due, capBps)) sums.set(s.identity, (sums.get(s.identity) ?? 0) + s.sats * times);
  return people.map((p) => ({ ...p, sats: sums.get(p.identity) ?? 0 }));
}
