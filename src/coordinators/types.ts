import type { User } from '../identity.ts';

/** `score` is in thousandths of a point, so that sums and minimums stay exact. */
export interface Entry extends User { score: number }
export interface Board { asOf: string; entries: Entry[] }

/** Turns a coordinator's leaderboard into a Board. Throw on anything unexpected: no ranking beats a wrong one. */
export type Adapter = (body: string) => Board;

export const MAX_PEOPLE = 20_000;

export function checkBoard(board: Board): Board {
  const at = Date.parse(board.asOf);
  if (Number.isNaN(at)) throw new Error('the leaderboard has no valid time');
  if (at > Date.now() + 600_000) throw new Error('the leaderboard time is in the future');
  if (!board.entries.length) throw new Error('the leaderboard is empty');
  if (board.entries.length > MAX_PEOPLE) throw new Error(`the leaderboard has more than ${MAX_PEOPLE} people`);
  const seen = new Set<string>();
  for (const e of board.entries) {
    if (seen.has(e.identity)) throw new Error(`${e.identity} is listed twice`);
    seen.add(e.identity);
    if (!Number.isSafeInteger(e.score) || Math.abs(e.score) > 1e12) throw new Error(`${e.identity} has an invalid score`);
  }
  // A fixed order, so the same ranking always has the same hash.
  const entries = [...board.entries].sort((a, b) => b.score - a.score || (a.identity < b.identity ? -1 : 1));
  return { asOf: new Date(at).toISOString(), entries };
}
