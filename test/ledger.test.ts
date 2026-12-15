import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tick } from '../src/jobs.ts';
import { Ledger } from '../src/ledger.ts';
import { parseSiteConfig } from '../src/site-config.ts';
import { pickAudience, split } from '../src/split.ts';
import { board, DAY, entry, funded, HOUR, inv, makeLedger, rules, T0, user } from './helpers.ts';

const sum = (list: { sats: number }[]) => list.reduce((n, s) => n + s.sats, 0);
const ids = (c: ReturnType<Ledger['confirmed']>) => c.ready ? c.people.map((p) => `${p.handle}=${p.score / 1000}`) : c.reason;

test('split: always hands out exactly the pot, within the cap', () => {
  const random = (n: number) => Math.floor(Math.random() * n) + 1;
  for (let i = 0; i < 3000; i++) {
    const people = Array.from({ length: random(30) }, (_, k) => entry(k + 1, random(i % 2 ? 10 : 100_000))).sort((a, b) => b.score - a.score);
    const pot = random(i % 3 ? 1_000_000 : 40);
    const shares = split(people, pot, 2000);
    const cap = Math.max(Math.floor(pot * 0.2), Math.ceil(pot / people.length));
    assert.equal(sum(shares), pot);
    assert.ok(shares.every((s) => s.sats > 0 && s.sats <= cap));
    for (let k = 1; k < shares.length; k++) assert.ok(shares[k]!.sats <= shares[k - 1]!.sats, 'a better rank never gets less');
  }
});
test('audience: top N and top percent', () => {
  const people = Array.from({ length: 30 }, (_, i) => entry(i + 1, 100 - i));
  assert.equal(pickAudience(people, 'top:5').length, 5);
  assert.equal(pickAudience(people, 'top:500').length, 30);
  assert.equal(pickAudience(people, 'pct:1').length, 1);
  assert.equal(pickAudience(people, 'pct:10').length, 3);
  assert.equal(pickAudience(people, 'pct:50')[14]!.handle, 'u15');
});

test('confirmed score: the lowest in the window, and only with a full window', () => {
  const { ledger, clock, snap } = makeLedger();
  assert.equal(ids(ledger.confirmed(1, rules)), 'none');
  snap(entry(1, 50), entry(2, 40), entry(3, 10));
  clock.at += 12 * HOUR;
  snap(entry(1, 90), entry(2, 5), entry(3, 20), entry(4, 99));
  assert.deepEqual(ledger.confirmed(1, rules), { ready: false, reason: 'history', from: T0 + DAY });
  clock.at += 12 * HOUR;
  snap(entry(1, 80), entry(2, 60), entry(3, 30), entry(4, 99));
  // u1 spiked, u2 dipped, u4 was not there when the window opened.
  assert.deepEqual(ids(ledger.confirmed(1, rules)), ['u1=50', 'u3=10', 'u2=5']);
  assert.deepEqual(ids(ledger.confirmed(1, { ...rules, excluded: new Set(['github:1']) })), ['u3=10', 'u2=5']);
  clock.at += 12 * HOUR;
  snap(entry(1, 80), entry(2, 60), entry(3, 30), entry(4, 99));
  // The window now opens with the 12-hour snapshot, so the first one no longer counts.
  assert.deepEqual(ids(ledger.confirmed(1, rules)), ['u4=99', 'u1=80', 'u3=20', 'u2=5']);
  clock.at += 7 * HOUR;
  assert.equal(ids(ledger.confirmed(1, rules)), 'stale');
});
test('confirmed score: people who drop off the board, or to zero, are out', () => {
  const { ledger, clock, snap } = makeLedger();
  snap(entry(1, 5), entry(2, 5), entry(3, 5));
  clock.at += DAY;
  snap(entry(1, 5), entry(2, -1));
  assert.deepEqual(ids(ledger.confirmed(1, rules)), ['u1=5']);
});
test('snapshots: an unchanged ranking is stored once', () => {
  const { ledger, clock, snap } = makeLedger();
  for (let i = 0; i < 5; i++) { snap(entry(1, 5)); clock.at += HOUR; }
  const count = (table: string) => (ledger.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.deepEqual([count('snapshots'), count('boards'), count('board_entries')], [5, 1, 1]);
});

test('payouts: a donation is spread over its days and ends exactly empty', () => {
  const { ledger, clock, snap, give } = makeLedger();
  give(1000, { days: 3, cut: 20 });
  const paid: number[] = [];
  for (let hour = 0; hour <= 24 * 6; hour += 6) { snap(entry(1, 2), entry(2, 1)); paid.push(ledger.runPayout(1, rules)); clock.at += 6 * HOUR; }
  assert.deepEqual(paid.filter(Boolean), [326, 327, 327]);
  assert.equal(ledger.pool(), 0);
  assert.equal(ledger.balance('github:1') + ledger.balance('github:2'), 980);
  assert.ok(ledger.balance('github:1') > ledger.balance('github:2'));
});
test('payouts: once a day, and missed days are caught up', () => {
  const { ledger, clock, snap, give } = makeLedger();
  snap(entry(1, 1));
  give(700, { days: 7 });
  assert.equal(ledger.runPayout(1, rules), 0, 'never on the day it was given');
  clock.at += 3 * DAY;
  assert.equal(ledger.runPayout(1, rules), 0, 'the leaderboard is stale');
  snap(entry(1, 1));
  assert.equal(ledger.runPayout(1, rules), 300);
  assert.equal(ledger.runPayout(1, rules), 0);
  assert.equal(ledger.balance('github:1'), 300);
});
test('payouts: each donation pays the group its donor chose', () => {
  const { ledger, clock, snap, give } = makeLedger();
  const all = Array.from({ length: 20 }, (_, i) => entry(i + 1, 20 - i));
  snap(...all);
  give(10_000, { audience: 'top:5' });
  give(10_000, { audience: 'pct:50' });
  clock.at += DAY;
  snap(...all);
  assert.equal(ledger.runPayout(1, rules), 20_000);
  const record = ledger.payoutRecord(1)!;
  assert.equal(record.shares.length, 10);
  assert.equal(record.donations.length, 2);
  assert.equal(record.snapshots.length, 2);
});
test('payouts: points taken away inside the window are not paid for', () => {
  const { ledger, clock, snap, give } = makeLedger();
  snap(entry(1, 10), entry(2, 10));
  give(1000);
  clock.at += 20 * HOUR; snap(entry(1, 1000), entry(2, 10));
  clock.at += 4 * HOUR; snap(entry(1, 1000), entry(2, 10));
  ledger.runPayout(1, rules);
  assert.equal(ledger.balance('github:1'), ledger.balance('github:2'));
});

test('cut: pays the fees, and the pool covers only what it cannot', () => {
  const { ledger, give } = makeLedger();
  give(1000, { cut: 20, fee: 10 });
  assert.deepEqual([ledger.pool(), ledger.accounts().siteBalance], [980, 10]);
  give(1000, { cut: 20, fee: 50 });
  assert.equal(ledger.pool(), 1940);
});
test('accounts: the parts always add up to what the provider should hold', () => {
  const { ledger, give, clock } = funded(5000);
  give(1000, { cut: 20, fee: 10 });
  ledger.settleWithdrawal(ledger.startWithdrawal(user(1), inv(1000), 'x'), { state: 'paid', feeSats: 3 });
  clock.at += 1;
  ledger.startWithdrawal(user(1), inv(500), 'x');
  const a = ledger.accounts();
  assert.deepEqual([a.owed, a.settling, a.siteBalance, a.pool], [3500, 500, 7, 980]);
  assert.equal(a.pool + a.owed + a.settling + a.siteBalance, a.expected);
});

test('withdrawals: reserve first, one at a time, never above balance, never the same invoice', () => {
  const { ledger, clock } = funded(5000);
  assert.throws(() => ledger.startWithdrawal(user(1), inv(5001), 'x'), /more than your balance/);
  assert.throws(() => ledger.startWithdrawal(user(2), inv(1), 'x'), /more than your balance/);
  const first = inv(3000);
  const id = ledger.startWithdrawal(user(1), first, 'x');
  assert.equal(ledger.balance('github:1'), 2000);
  assert.throws(() => ledger.startWithdrawal(user(1), inv(1000), 'x'), /still settling/);
  ledger.settleWithdrawal(id, { state: 'pending' });
  ledger.settleWithdrawal(id, { state: 'paid', feeSats: 3 });
  assert.equal(ledger.settleWithdrawal(id, { state: 'failed' }), false);
  assert.equal(ledger.balance('github:1'), 2000);
  clock.at += 1;
  assert.throws(() => ledger.startWithdrawal(user(1), { ...first, sats: 1000 }, 'x'), /already used/);
});
test('withdrawals: wait between two, except after a failure', () => {
  const { ledger, clock } = funded(5000);
  const start = () => ledger.startWithdrawal(user(1), inv(1000), 'x', 60);
  ledger.settleWithdrawal(start(), { state: 'failed' });
  assert.equal(ledger.balance('github:1'), 5000);
  ledger.settleWithdrawal(start(), { state: 'paid', feeSats: 0 });
  clock.at += 45 * 60_000;
  assert.throws(start, /again in 15 minutes/);
  clock.at += 15 * 60_000;
  start();
});

test('tick: saves hourly, records failures, retries, and stops when paused', async () => {
  const { ledger, clock } = makeLedger();
  const site = parseSiteConfig('{"trailingHours":24,"admin":{"github":"a","githubId":"1"}}');
  let calls = 0, broken = false, asOf = () => clock.at;
  const run = async (minutes: number) => { for (let i = 0; i < minutes; i++) { await tick(ledger, { byName: () => undefined }, site, 2000, async () => { calls++; if (broken) throw new Error('down'); return board([entry(1, 1)], asOf()); }); clock.at += 60_000; } };
  const realError = console.error;
  console.error = () => {};
  try {
    await run(181);
    assert.equal(calls, 4);
    broken = true; calls = 0;
    await run(70);
    assert.ok(calls >= 2 && calls <= 4, String(calls));
    assert.equal(ledger.coordinator(1)!.error, 'down');
    broken = false;
    await run(6);
    assert.equal(ledger.coordinator(1)!.error, null);
    const stuck = clock.at - 25 * HOUR; asOf = () => stuck;
    await run(61);
    assert.match(ledger.coordinator(1)!.error!, /not been updated/);
    ledger.setCoordinatorStatus(1, 'active', 'paused'); calls = 0;
    await run(120);
    assert.equal(calls, 0);
  } finally { console.error = realError; }
});

test('database: survives a reopen, and never mixes test and real money', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'fts-')), 'a.db');
  new Ledger(path).bindFunds('test');
  const again = new Ledger(path);
  again.bindFunds('test');
  assert.equal(again.coordinators('active').length, 1);
  assert.throws(() => again.bindFunds('real'), /holds test money/);
});
