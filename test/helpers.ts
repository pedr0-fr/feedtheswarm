import { randomBytes } from 'node:crypto';
import { bech32 } from '@scure/base';
import type { Board, Entry } from '../src/coordinators/types.ts';
import { Ledger, type Rules } from '../src/ledger.ts';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Midnight UTC. */
export const T0 = Date.UTC(2026, 11, 14);
export const rules: Rules = { trailingHours: 24, capBps: 10_000, excluded: new Set() };

export const user = (id: number) => ({ identity: `github:${id}`, handle: `u${id}` });
export const entry = (id: number, score: number): Entry => ({ ...user(id), score: score * 1000 });
export const board = (entries: Entry[], at = T0): Board => ({ asOf: new Date(at).toISOString(), entries });
export const inv = (sats: number) => ({ invoice: 'x', ref: 'r', paymentHash: randomBytes(32).toString('hex'), sats, expiresAt: Date.now() + 1e6 });

/** A ledger with a clock the test controls. Its first coordinator has id 1. */
export function makeLedger(at = T0) {
  const clock = { at };
  const ledger = new Ledger(':memory:', () => clock.at);
  const snap = (...entries: Entry[]) => ledger.saveSnapshot(1, board(entries, clock.at));
  const give = (sats: number, { days = 1, audience = 'top:10', cut = 0, fee = 0 } = {}) => {
    const id = ledger.addDonation({ coordinatorId: 1, days, audience, sats, cutSats: cut, provider: 'x' }, inv(sats));
    ledger.markDonationPaid(id, fee);
    return id;
  };
  return { ledger, clock, snap, give };
}
/** A ledger where github:1 holds `sats`. */
export function funded(sats: number, start = T0) {
  const made = makeLedger(start);
  made.snap(entry(1, 10));
  made.give(sats);
  made.clock.at += DAY;
  made.snap(entry(1, 10));
  made.ledger.runPayout(1, rules);
  return made;
}

/** A well-formed invoice with a dummy signature. */
export function makeInvoice(hrp: string, opts: { timestamp?: number; hash?: Buffer } = {}) {
  const words = (n: number, len: number) => Array.from({ length: len }, (_, i) => Math.floor(n / 32 ** (len - 1 - i)) % 32);
  const tag = (type: number, data: number[]) => [type, ...words(data.length, 2), ...data];
  const hash = bech32.toWords(opts.hash ?? randomBytes(32));
  return bech32.encode(hrp, [...words(opts.timestamp ?? Math.floor(Date.now() / 1000), 7), ...tag(1, hash), ...tag(6, words(3600, 3)), ...Array(104).fill(0)], false);
}
