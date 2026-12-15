import { fetchPublic } from './fetch.ts';
import { jsonAdapter } from './json.ts';
import { shrincsAdapter } from './shrincs.ts';
import { checkBoard, type Adapter, type Board } from './types.ts';

/** Coordinators that predate the standard format get an adapter of their own. Everyone else uses `json`. */
const adapters: Record<string, Adapter> = { json: jsonAdapter, shrincs: shrincsAdapter };

export type FetchBoard = (source: { adapter: string; endpoint: string }) => Promise<Board>;

export const fetchBoard: FetchBoard = async ({ adapter, endpoint }) => {
  const parse = adapters[adapter];
  if (!parse) throw new Error(`no adapter called ${adapter}`);
  return checkBoard(parse(await fetchPublic(endpoint)));
};
