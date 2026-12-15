import { makeUser } from '../identity.ts';
import type { Adapter } from './types.ts';

/** shrincs.review has no leaderboard API yet, so this reads its public page. */
export const shrincsAdapter: Adapter = (html) => {
  const asOf = html.match(/data-snapshot-time="([^"]+)"/)?.[1];
  if (!asOf) throw new Error('no snapshot time');
  const expected = Number(html.match(/All time · ([\d,]+) people ranked/)?.[1]?.replaceAll(',', ''));
  const table = html.match(/data-leaderboard="overall\/all"[\s\S]*?<\/table>/)?.[0];
  if (!table) throw new Error('all-time table not found');

  const entries = table.split('<tr data-lb-row="').slice(1).map((chunk) => {
    const id = chunk.match(/^(\d+)"/)?.[1];
    const person = chunk.match(/data-person="(\d+)">([A-Za-z0-9-]+)<\/a>/);
    const points = chunk.match(/data-lb-points>([−-]?)([\d,]+)\.(\d{2})</);
    if (!id || !person || person[1] !== id || !points) throw new Error('unreadable row');
    const score = Number(points[2]!.replaceAll(',', '')) * 1000 + Number(points[3]) * 10;
    return { ...makeUser('github', id, person[2]), score: points[1] ? -score : score };
  });
  if (entries.length !== expected) throw new Error(`read ${entries.length} rows, page says ${expected}`);
  return { asOf, entries };
};
