// Adds made-up donations, payouts and withdrawals to the local test database, to see how they look. Run with: npm run dummy
import { randomBytes } from 'node:crypto';
import { config } from '../src/config.ts';
import { DUMMY, Ledger } from '../src/ledger.ts';
import { makeUser } from '../src/identity.ts';
import { DONORS } from './donors.ts';

const DAY = 86_400_000;
const AUDIENCES = ['top:5', 'top:10', 'top:50', 'top:100', 'top:200', 'top:25', 'pct:1', 'pct:5', 'pct:10', 'pct:33', 'pct:50'];
let clock = Date.now();
const ledger = new Ledger(config.dbPath, () => clock);
if (config.production) throw new Error('Not in production.');
ledger.bindFunds('test'); // throws if this database holds real money
const has = ledger.dummyCounts();
if (has.donations && has.withdrawals && has.waivers) throw new Error('The dummy data is already there. Remove it on the dashboard first.');

const backup = `${config.dbPath}.before-dummy-${Date.now()}`;
ledger.db.prepare('VACUUM INTO ?').run(backup);

const coordinator = ledger.coordinators('active')[0]!;
const gifts = [...DONORS, ['', '', 15_000, [33, 9, 0.2]] as const].flatMap(([name, url, sats, days]) => days.map((ago) => ({ donor: { name, url }, sats, at: Date.now() - ago * DAY }))).sort((a, b) => a.at - b.at);
if (!has.donations) gifts.forEach(({ donor, sats, at }, i) => {
  clock = at;
  const onchain = sats >= 100_000;
  const paymentHash = randomBytes(32).toString('hex');
  const id = ledger.addDonation({
    coordinatorId: coordinator.id, days: [7, 30, 1, 90, 14][i % 5]!, audience: AUDIENCES[(i * 4) % AUDIENCES.length]!,
    sats, cutSats: Math.floor((sats * config.site.cutBps) / 10_000), provider: DUMMY, donor,
  }, { invoice: `dummy-${paymentHash}`, ref: 'dummy', paymentHash, expiresAt: at + DAY, ...(onchain && { onchain: { address: `bc1qdummy${paymentHash.slice(0, 33)}`, expiresAt: at + DAY } }) });
  ledger.markDonationPaid(id, Math.floor(sats / 100), onchain);
});

// Ten days of payouts to made-up runners, so the withdrawals have balances behind them.
const runners = [
  makeUser('github', 900000001, 'dummy-ada'), makeUser('nostr', 'd1'.repeat(32), 'dummy-satoshi'), makeUser('github', 900000002, 'dummy-linus'),
  makeUser('x', 900000003, 'dummy_grace'), makeUser('github', 900000004, 'dummy-with-a-rather-long-handle'), makeUser('github', 900000005, 'dummy-hal'),
].map((user, i) => ({ ...user, score: 900_000 - i * 120_000 }));
const { db } = ledger;
const today = Math.floor(Date.now() / DAY);
if (!has.withdrawals) for (let day = today - 10; day < today; day++) {
  clock = day * DAY + 60_000;
  if (db.prepare('SELECT 1 FROM payouts WHERE coordinator_id = ? AND day = ?').get(coordinator.id, day)) continue;
  const { installments, shares } = ledger.plan(coordinator.id, runners, day, config.capBps);
  if (!shares.length) continue;
  const id = db.prepare('INSERT INTO payouts (coordinator_id, day, at, trailing_hours) VALUES (?, ?, ?, ?)').run(coordinator.id, day, clock, config.site.trailingHours).lastInsertRowid;
  for (const i of installments) db.prepare('INSERT INTO installments VALUES (?, ?, ?)').run(id, i.donation.id, i.sats);
  for (const s of shares) db.prepare('INSERT INTO shares VALUES (?, ?, ?, ?, ?)').run(id, s.identity, s.handle, s.score, s.sats);
}

// [runner, sats, days ago, how it ended]
const withdrawals: [number, number, number, 'paid' | 'failed' | 'pending'][] = [
  [0, 100_000, 9, 'paid'], [1, 42_000, 8.4, 'paid'], [2, 60_000, 7.1, 'paid'], [0, 25_000, 6.3, 'failed'], [0, 25_000, 6.2, 'paid'], [3, 1_500, 5.5, 'paid'],
  [4, 75_000, 4.8, 'paid'], [5, 100, 3.9, 'paid'], [1, 18_250, 2.6, 'paid'], [2, 5_000, 1.7, 'failed'], [5, 33_333, 0.9, 'paid'], [0, 12_345, 0.3, 'paid'], [3, 9_000, 0.01, 'pending'], [0, 2_100, 0.005, 'pending'],
];
if (!has.withdrawals) for (const [who, sats, ago, state] of withdrawals) {
  clock = Date.now() - ago * DAY;
  const paymentHash = randomBytes(32).toString('hex');
  const id = ledger.startWithdrawal(runners[who]!, { invoice: `dummy-${paymentHash}`, paymentHash, sats }, DUMMY);
  clock += 8000;
  ledger.settleWithdrawal(id, state === 'paid' ? { state, feeSats: Math.ceil(sats / 2000), ref: 'dummy' } : { state, ref: 'dummy' });
}

// [account, days ago, set by the administrator]. The last one is old enough to be undone.
// Two real leaderboard accounts are included, only here, to show the mark on the leaderboard.
const snapshot = ledger.latestSnapshot(coordinator.id);
const ranked = snapshot ? ledger.entries(snapshot.board_id).filter((e) => !config.site.excluded.has(e.identity)) : [];
const waivers = [[runners[5], 2, false], [runners[4], 20, true], [runners[1], 95, false], [ranked[3], 12, false], [ranked[8], 41, true]] as const;
let waived = 0;
if (!has.waivers) for (const [who, ago, byAdmin] of waivers) {
  if (!who || ledger.waiver(who.identity)) continue;
  clock = Date.now() - ago * DAY;
  ledger.waive(who, { byAdmin, dummy: true });
  waived++;
}
console.log(`Added ${has.donations ? 'no' : gifts.length} dummy donations, ${has.withdrawals ? 'no' : withdrawals.length} withdrawals and ${waived} waivers to ${config.dbPath}. Backup: ${backup}`);
