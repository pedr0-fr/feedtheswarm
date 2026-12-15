// Fills data/demo.db with two weeks of made-up donations over today's real leaderboard. Run with: npm run demo
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { config } from '../src/config.ts';
import { fetchBoard } from '../src/coordinators/index.ts';
import { DUMMY, Ledger, type Rules } from '../src/ledger.ts';
import { DONORS } from './donors.ts';

const HOUR = 3_600_000;
const path = 'data/demo.db';
for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });

let clock = Date.now() - 14 * 24 * HOUR;
const ledger = new Ledger(path, () => clock);
ledger.bindFunds('test');
const { site } = config;
const rules: Rules = { trailingHours: site.trailingHours, excluded: site.excluded, capBps: config.capBps };
const invoice = (sats: number) => ({ invoice: `demo-${randomBytes(8).toString('hex')}`, ref: 'demo', paymentHash: randomBytes(32).toString('hex'), sats, expiresAt: clock + HOUR });

const c = ledger.coordinator('shrincs')!;
const today = await fetchBoard(c);
const gifts: Record<number, [number, number, string]> = { 30: [250_000, 30, 'top:50'], 75: [50_000, 7, 'top:10'], 160: [100_000, 14, 'pct:20'], 250: [21_000, 1, 'top:5'], 300: [500_000, 90, 'pct:50'] };

const start = clock;
const visits = DONORS.flatMap(([name, url, sats, days]) => days.map((ago) => ({ donor: { name, url }, sats, at: Date.now() - ago * 24 * HOUR }))).sort((a, b) => a.at - b.at);
const visit = ({ donor, sats }: typeof visits[number]) => ledger.markDonationPaid(ledger.addDonation({ coordinatorId: c.id, days: 30, audience: 'top:50', sats, cutSats: Math.floor((sats * site.cutBps) / 10_000), provider: DUMMY, donor }, invoice(sats)), Math.floor(sats / 100));
while (visits[0] && visits[0].at < start) { clock = visits[0].at; visit(visits.shift()!); }
clock = start;

for (let hour = 0; clock < Date.now() - HOUR; hour++, clock += HOUR) {
  // Scores grow to today's values. One runner loses points halfway, as happens when a finding is refuted.
  const entries = today.entries.map((e, i) => ({ ...e, score: Math.round(e.score * (0.4 + 0.6 * (hour / 336))) - (i === 2 && hour > 150 && hour < 310 ? 200_000 : 0) }));
  ledger.saveSnapshot(c.id, { asOf: new Date(clock).toISOString(), entries });
  ledger.noteAttempt(c.id, null);
  const gift = gifts[hour];
  if (gift) {
    const [sats, days, audience] = gift;
    ledger.markDonationPaid(ledger.addDonation({ coordinatorId: c.id, days, audience, sats, cutSats: Math.floor((sats * site.cutBps) / 10_000), provider: DUMMY }, invoice(sats)), Math.floor(sats / 100));
  }
  while (visits[0] && visits[0].at <= clock) visit(visits.shift()!);
  ledger.runPayout(c.id, rules);
  if (hour === 250 || hour === 320) ledger.settleWithdrawal(ledger.startWithdrawal(today.entries[hour === 250 ? 0 : 1]!, invoice(5000), DUMMY), { state: 'paid', feeSats: 2 });
}
// One of these is old enough to be undone.
for (const [place, ago, byAdmin] of [[3, 2, false], [8, 41, true], [14, 95, false]] as const) { clock = Date.now() - ago * 24 * HOUR; ledger.waive(today.entries[place]!, { byAdmin, dummy: true }); }
clock = Date.now();
ledger.saveSnapshot(c.id, today);
ledger.submitCoordinator({ name: 'Example Swarm', url: 'https://example.com/', description: 'A made-up coordinator, here to show the review step.', endpoint: 'https://example.com/leaderboard.json', contact: 'demo@example.com' });
console.log(`Demo data written to ${path}`);
