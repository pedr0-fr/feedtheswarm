import { makeUser } from '../identity.ts';
import type { Adapter } from './types.ts';

/** The standard format every new coordinator uses. Documented on /coordinators/new. */
export const jsonAdapter: Adapter = (body) => {
  let data: { as_of?: unknown; entries?: unknown };
  try { data = JSON.parse(body); } catch { throw new Error('the endpoint did not return JSON'); }
  if (!Array.isArray(data?.entries)) throw new Error('"entries" must be a list');
  return {
    asOf: String(data.as_of ?? ''),
    entries: data.entries.map((raw: unknown, i) => {
      const e = (raw ?? {}) as Record<string, unknown>;
      try {
        if (typeof e.score !== 'number' || !Number.isFinite(e.score)) throw new Error('"score" must be a number');
        return { ...makeUser(e.platform, e.id, e.handle), score: Math.round(e.score * 1000) };
      } catch (err) { throw new Error(`entry ${i + 1}: ${(err as Error).message}`); }
    }),
  };
};
