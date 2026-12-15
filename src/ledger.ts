import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Board, Entry } from './coordinators/types.ts';
import { donorKey, type Donor } from './donor.ts';
import type { User } from './identity.ts';
import type { Invoice, PayResult } from './payments/types.ts';
import { pickAudience, split, type Share } from './split.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Applied in order, once each. Append new ones; never edit one that has been deployed.
const MIGRATIONS = [`
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE TABLE coordinators (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, url TEXT NOT NULL, description TEXT NOT NULL,
  adapter TEXT NOT NULL, endpoint TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','active','paused','rejected')),
  created_at INTEGER NOT NULL, tried_at INTEGER NOT NULL DEFAULT 0, error TEXT
) STRICT;

-- A ranking is stored once, however many hourly snapshots saw it unchanged.
CREATE TABLE boards (id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE) STRICT;
CREATE TABLE board_entries (
  board_id INTEGER NOT NULL REFERENCES boards(id), identity TEXT NOT NULL, handle TEXT NOT NULL, score INTEGER NOT NULL,
  PRIMARY KEY (board_id, identity)
) STRICT, WITHOUT ROWID;
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY, coordinator_id INTEGER NOT NULL REFERENCES coordinators(id), board_id INTEGER NOT NULL REFERENCES boards(id),
  as_of TEXT NOT NULL, taken_at INTEGER NOT NULL
) STRICT;
CREATE INDEX snapshots_by_time ON snapshots(coordinator_id, taken_at);

CREATE TABLE donations (
  id TEXT PRIMARY KEY, coordinator_id INTEGER NOT NULL REFERENCES coordinators(id),
  days INTEGER NOT NULL CHECK (days > 0), audience TEXT NOT NULL,
  sats INTEGER NOT NULL CHECK (sats > 0), cut_sats INTEGER NOT NULL, fee_sats INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL, provider_ref TEXT NOT NULL, payment_hash TEXT NOT NULL UNIQUE, invoice TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER
) STRICT;

CREATE TABLE payouts (
  id INTEGER PRIMARY KEY, coordinator_id INTEGER NOT NULL REFERENCES coordinators(id),
  day INTEGER NOT NULL, at INTEGER NOT NULL, trailing_hours INTEGER NOT NULL, UNIQUE (coordinator_id, day)
) STRICT;
CREATE TABLE installments (
  payout_id INTEGER NOT NULL REFERENCES payouts(id), donation_id TEXT NOT NULL REFERENCES donations(id),
  sats INTEGER NOT NULL CHECK (sats > 0), PRIMARY KEY (payout_id, donation_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX installments_by_donation ON installments(donation_id);
CREATE TABLE shares (
  payout_id INTEGER NOT NULL REFERENCES payouts(id), identity TEXT NOT NULL, handle TEXT NOT NULL,
  score INTEGER NOT NULL, sats INTEGER NOT NULL CHECK (sats > 0), PRIMARY KEY (payout_id, identity)
) STRICT, WITHOUT ROWID;
CREATE INDEX shares_by_person ON shares(identity);

CREATE TABLE withdrawals (
  id TEXT PRIMARY KEY, identity TEXT NOT NULL, handle TEXT NOT NULL, sats INTEGER NOT NULL CHECK (sats > 0), fee_sats INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','paid','failed')),
  provider TEXT NOT NULL, provider_ref TEXT, payment_hash TEXT NOT NULL UNIQUE, invoice TEXT NOT NULL,
  created_at INTEGER NOT NULL, settled_at INTEGER
) STRICT;
CREATE UNIQUE INDEX one_pending_withdrawal ON withdrawals(identity) WHERE status = 'pending';

INSERT INTO coordinators (slug, name, url, description, adapter, endpoint, status, created_at) VALUES (
  'shrincs', 'shrincs.review', 'https://shrincs.review',
  'An open security review of SHRINCS, a proposed hash-based signature scheme for Bitcoin.',
  'shrincs', 'https://shrincs.review/leaderboards/', 'active', unixepoch() * 1000);
`, `
ALTER TABLE donations ADD COLUMN address TEXT;
ALTER TABLE donations ADD COLUMN seen_at INTEGER;
ALTER TABLE donations ADD COLUMN onchain INTEGER NOT NULL DEFAULT 0;
ALTER TABLE donations ADD COLUMN donor TEXT NOT NULL DEFAULT '';
ALTER TABLE donations ADD COLUMN donor_name TEXT NOT NULL DEFAULT '';
ALTER TABLE donations ADD COLUMN donor_url TEXT NOT NULL DEFAULT '';
CREATE INDEX donations_by_donor ON donations(donor, paid_at);
CREATE TABLE hidden_donors (donor TEXT PRIMARY KEY) STRICT;
`, `
CREATE TABLE waivers (
  id INTEGER PRIMARY KEY, identity TEXT NOT NULL, handle TEXT NOT NULL, created_at INTEGER NOT NULL, locked_until INTEGER NOT NULL,
  ended_at INTEGER, by_admin INTEGER NOT NULL, dummy INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX one_active_waiver ON waivers(identity) WHERE ended_at IS NULL;
`];

export interface Coordinator { id: number; slug: string; name: string; url: string; description: string; adapter: string; endpoint: string; contact: string; status: 'pending' | 'active' | 'paused' | 'rejected'; created_at: number; tried_at: number; error: string | null }
export interface Donation { id: string; coordinator_id: number; days: number; audience: string; sats: number; cut_sats: number; fee_sats: number; provider: string; provider_ref: string; payment_hash: string; invoice: string; created_at: number; expires_at: number; paid_at: number | null; address: string | null; seen_at: number | null; onchain: 0 | 1; donor: string; donor_name: string; donor_url: string }
export interface TopDonor { id: string; name: string; url: string; given: number; lifetime: number; donations: number }
export interface Withdrawal extends User { id: string; sats: number; fee_sats: number; status: 'pending' | 'paid' | 'failed'; provider: string; provider_ref: string | null; payment_hash: string; invoice: string; created_at: number; settled_at: number | null }
/** Someone who gives up their rewards. It can be undone from `locked_until`, and lasts until it is. */
export interface Waiver extends User { id: number; created_at: number; locked_until: number; ended_at: number | null; by_admin: 0 | 1; dummy: 0 | 1 }
export interface Payout { id: number; coordinator_id: number; day: number; at: number; trailing_hours: number; sats: number; people: number }
/** People ranked by their lowest score over the window. `ready: false` says why there is no ranking yet. */
export type Confirmed = { ready: true; people: Entry[] } | { ready: false; reason: 'history'; from: number } | { ready: false; reason: 'none' | 'stale' };
export interface Plan { installments: { donation: Donation; sats: number }[]; shares: Share[] }
export interface Rules { trailingHours: number; capBps: number; excluded: Set<string> }

/** Marks made-up records added for testing. No payment provider may use this name. */
export const DUMMY = 'dummy';

/** A refusal whose message is safe to show to the person who caused it. */
export class LedgerError extends Error {}

type Arg = string | number | null;

/** Everything that must survive a restart. Balances are summed from records, never stored, so they cannot drift. */
export class Ledger {
  db: DatabaseSync;
  now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.now = now;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.tx(() => {
      const { user_version: done } = this.one<{ user_version: number }>('PRAGMA user_version')!;
      if (!done && this.one("SELECT 1 FROM sqlite_master WHERE name = 'donations'")) throw new Error(`${path} was made by an early prototype. Set DB_PATH to a new file.`);
      for (const sql of MIGRATIONS.slice(done)) this.db.exec(sql);
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
  }

  private all<T>(sql: string, ...args: Arg[]): T[] { return this.db.prepare(sql).all(...args) as T[]; }
  private one<T>(sql: string, ...args: Arg[]): T | undefined { return this.db.prepare(sql).get(...args) as T | undefined; }
  private run(sql: string, ...args: Arg[]): number { return Number(this.db.prepare(sql).run(...args).changes); }
  private insert(table: string, row: Record<string, Arg>): number {
    const keys = Object.keys(row);
    return Number(this.db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row)).lastInsertRowid);
  }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }

  /** Tie this database to test or real money for good, so play balances can never be withdrawn for real. */
  bindFunds(funds: 'test' | 'real'): void {
    this.run("INSERT OR IGNORE INTO meta VALUES ('funds', ?)", funds);
    const bound = this.one<{ value: string }>("SELECT value FROM meta WHERE key = 'funds'")!.value;
    if (bound !== funds) throw new Error(`This database holds ${bound} money, but the payment provider uses ${funds} money. Set DB_PATH to a different file.`);
  }

  // Coordinators

  coordinators(...statuses: Coordinator['status'][]) {
    return this.all<Coordinator>(`SELECT * FROM coordinators WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`, ...statuses);
  }
  coordinator(key: string | number) { return this.one<Coordinator>(`SELECT * FROM coordinators WHERE ${typeof key === 'number' ? 'id' : 'slug'} = ?`, key); }

  submitCoordinator(c: { name: string; url: string; description: string; endpoint: string; contact: string }): void {
    const slug = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    if (!slug) throw new LedgerError('The name needs at least one letter or number.');
    this.tx(() => {
      if (this.one("SELECT 1 FROM coordinators WHERE status != 'rejected' AND (slug = ? OR endpoint = ?)", slug, c.endpoint)) throw new LedgerError('A coordinator with that name or endpoint was already submitted.');
      if (this.coordinators('pending').length >= 100) throw new LedgerError('There are too many submissions waiting for review. Try again in a few days.');
      // A rejected submission keeps its record but gives up its name.
      this.run("UPDATE coordinators SET slug = slug || '~' || id WHERE slug = ?", slug);
      this.insert('coordinators', { ...c, slug, adapter: 'json', status: 'pending', created_at: this.now() });
    });
  }
  setCoordinatorStatus(id: number, from: Coordinator['status'], to: Coordinator['status']): boolean {
    return this.run('UPDATE coordinators SET status = ?, tried_at = 0 WHERE id = ? AND status = ?', to, id, from) > 0;
  }

  // Leaderboard history

  noteAttempt(coordinatorId: number, error: string | null) { this.run('UPDATE coordinators SET tried_at = ?, error = ? WHERE id = ?', this.now(), error, coordinatorId); }

  saveSnapshot(coordinatorId: number, board: Board): void {
    const sha256 = createHash('sha256').update(JSON.stringify(board.entries.map((e) => [e.identity, e.handle, e.score]))).digest('hex');
    this.tx(() => {
      let boardId = this.one<{ id: number }>('SELECT id FROM boards WHERE sha256 = ?', sha256)?.id;
      if (!boardId) {
        boardId = this.insert('boards', { sha256 });
        const add = this.db.prepare('INSERT INTO board_entries (board_id, identity, handle, score) VALUES (?,?,?,?)');
        for (const e of board.entries) add.run(boardId, e.identity, e.handle, e.score);
      }
      this.insert('snapshots', { coordinator_id: coordinatorId, board_id: boardId, as_of: board.asOf, taken_at: this.now() });
    });
  }
  latestSnapshot(coordinatorId: number) {
    return this.one<{ id: number; board_id: number; as_of: string; taken_at: number }>('SELECT * FROM snapshots WHERE coordinator_id = ? ORDER BY taken_at DESC LIMIT 1', coordinatorId);
  }
  entries(boardId: number) { return this.all<Entry>('SELECT identity, handle, score FROM board_entries WHERE board_id = ? ORDER BY score DESC, identity', boardId); }
  snapshot(id: number) {
    const s = this.one<{ id: number; coordinator_id: number; board_id: number; as_of: string; taken_at: number; sha256: string }>('SELECT s.*, b.sha256 FROM snapshots s JOIN boards b ON b.id = s.board_id WHERE s.id = ?', id);
    return s && { ...s, entries: this.entries(s.board_id) };
  }

  /**
   * Rank people by their lowest score in every snapshot of the last `trailingHours`, up to `at`.
   * Points that are later taken away, and people who only just appeared, therefore never get paid.
   */
  confirmed(coordinatorId: number, rules: Rules, at = this.now()): Confirmed {
    const latest = this.one<{ board_id: number; taken_at: number }>('SELECT board_id, taken_at FROM snapshots WHERE coordinator_id = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1', coordinatorId, at);
    if (!latest) return { ready: false, reason: 'none' };
    const start = at - rules.trailingHours * HOUR;
    // The last snapshot from before the window shows what scores were when it opened.
    const first = this.one<{ taken_at: number }>('SELECT taken_at FROM snapshots WHERE coordinator_id = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1', coordinatorId, start);
    if (!first) {
      const { t } = this.one<{ t: number }>('SELECT MIN(taken_at) AS t FROM snapshots WHERE coordinator_id = ?', coordinatorId)!;
      return { ready: false, reason: 'history', from: t + rules.trailingHours * HOUR };
    }
    if (at - latest.taken_at > 6 * HOUR) return { ready: false, reason: 'stale' };
    const people = this.all<Entry>(`
      WITH used AS (SELECT DISTINCT board_id FROM snapshots WHERE coordinator_id = ? AND taken_at BETWEEN ? AND ?),
      low AS (SELECT identity, MIN(score) AS score FROM board_entries WHERE board_id IN used
              GROUP BY identity HAVING COUNT(*) = (SELECT COUNT(*) FROM used) AND MIN(score) > 0)
      SELECT low.identity, e.handle, low.score FROM low JOIN board_entries e ON e.board_id = ? AND e.identity = low.identity
      ORDER BY low.score DESC, low.identity`, coordinatorId, first.taken_at, at, latest.board_id);
    return { ready: true, people: people.filter((p) => !rules.excluded.has(p.identity)) };
  }

  // Donations

  /** The cut and the donor's choices are fixed here, whatever the settings become later. */
  addDonation(d: { coordinatorId: number; days: number; audience: string; sats: number; cutSats: number; provider: string; donor?: Donor }, inv: Invoice): string {
    const id = randomUUID();
    this.insert('donations', {
      id, coordinator_id: d.coordinatorId, days: d.days, audience: d.audience, sats: d.sats, cut_sats: d.cutSats,
      provider: d.provider, provider_ref: inv.ref, payment_hash: inv.paymentHash, invoice: inv.invoice, created_at: this.now(),
      expires_at: Math.max(inv.expiresAt, inv.onchain?.expiresAt ?? 0), address: inv.onchain?.address ?? null,
      donor: d.donor ? donorKey(d.donor) : '', donor_name: d.donor?.name ?? '', donor_url: d.donor?.url ?? '',
    });
    return id;
  }
  donation(id: string) { return this.one<Donation>('SELECT * FROM donations WHERE id = ?', id); }
  /**
   * Unpaid invoices that could still settle. The extra hour catches payments that land at the deadline,
   * and a payment already seen on the Bitcoin network gets two weeks to confirm.
   */
  openDonations() { return this.all<Donation>('SELECT * FROM donations WHERE paid_at IS NULL AND (expires_at > ? OR seen_at > ?)', this.now() - HOUR, this.now() - 14 * DAY); }
  markDonationSeen(id: string) { this.run('UPDATE donations SET seen_at = ? WHERE id = ? AND seen_at IS NULL', this.now(), id); }
  markDonationPaid(id: string, feeSats: number, onchain = false) { this.run('UPDATE donations SET paid_at = ?, fee_sats = ?, onchain = ? WHERE id = ? AND paid_at IS NULL', this.now(), feeSats, Number(onchain), id); }
  paidDonations(limit = 200, coordinatorId: number | null = null) {
    return this.all<Donation & { released: number; coordinator: string; slug: string }>(`SELECT d.*, c.name AS coordinator, c.slug,
      (SELECT COALESCE(SUM(sats),0) FROM installments WHERE donation_id = d.id) AS released
      FROM donations d JOIN coordinators c ON c.id = d.coordinator_id WHERE paid_at IS NOT NULL AND (?1 IS NULL OR c.id = ?1) ORDER BY paid_at DESC LIMIT ?2`, coordinatorId, limit);
  }

  // Hall of fame

  /** Named donors ranked by what they gave since a moment, with their lifetime figures. `id` is one of their donations. */
  topDonors(since = 0, limit = 100) {
    return this.all<TopDonor & { last: number }>(`SELECT id, donor_name AS name, donor_url AS url, MAX(paid_at) AS last,
      SUM(CASE WHEN paid_at >= ?1 THEN sats ELSE 0 END) AS given, SUM(sats) AS lifetime, COUNT(*) AS donations
      FROM donations WHERE paid_at IS NOT NULL AND donor != '' AND donor NOT IN (SELECT donor FROM hidden_donors)
      GROUP BY donor HAVING given > 0 ORDER BY given DESC, last LIMIT ?2`, since, limit);
  }
  donorTotals() {
    return this.one<{ sats: number; donations: number; donors: number; unnamed: number }>(`SELECT COALESCE(SUM(sats),0) AS sats, COUNT(*) AS donations,
      COUNT(DISTINCT NULLIF(donor, '')) AS donors, COALESCE(SUM(CASE WHEN donor = '' THEN sats END),0) AS unnamed FROM donations WHERE paid_at IS NOT NULL`)!;
  }
  hiddenDonors() {
    return this.all<{ id: string; name: string; url: string; last: number }>(`SELECT id, donor_name AS name, donor_url AS url, MAX(paid_at) AS last
      FROM donations JOIN hidden_donors USING (donor) WHERE paid_at IS NOT NULL GROUP BY donor`);
  }
  /** Take a donor off the public list, or put them back. Their donations are untouched. */
  hideDonor(donationId: string, hide: boolean): void {
    this.run(hide ? "INSERT OR IGNORE INTO hidden_donors SELECT donor FROM donations WHERE id = ? AND donor != ''"
      : 'DELETE FROM hidden_donors WHERE donor = (SELECT donor FROM donations WHERE id = ?)', donationId);
  }

  // Settings changed on the dashboard. They win over site.config.json.

  setting(key: string): number | undefined {
    const row = this.one<{ value: string }>('SELECT value FROM meta WHERE key = ?', `setting:${key}`);
    return row && Number(row.value);
  }
  saveSetting(key: string, value: number): void { this.run('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', `setting:${key}`, String(value)); }

  // Pool and balances

  totals() {
    return this.one<{ donated: number; cut: number; allocated: number; fees: number; paidOut: number }>(`SELECT
      (SELECT COALESCE(SUM(sats),0) FROM donations WHERE paid_at IS NOT NULL) AS donated,
      (SELECT COALESCE(SUM(cut_sats),0) FROM donations WHERE paid_at IS NOT NULL) AS cut,
      (SELECT COALESCE(SUM(sats),0) FROM shares) AS allocated,
      (SELECT COALESCE(SUM(fee_sats),0) FROM donations WHERE paid_at IS NOT NULL)
        + (SELECT COALESCE(SUM(fee_sats),0) FROM withdrawals WHERE status = 'paid') AS fees,
      (SELECT COALESCE(SUM(sats),0) FROM withdrawals WHERE status = 'paid') AS paidOut`)!;
  }
  coordinatorTotals(id: number) {
    return this.one<{ donated: number; allocated: number }>(`SELECT
      (SELECT COALESCE(SUM(sats),0) FROM donations WHERE paid_at IS NOT NULL AND coordinator_id = ?1) AS donated,
      (SELECT COALESCE(SUM(s.sats),0) FROM shares s JOIN payouts p ON p.id = s.payout_id WHERE p.coordinator_id = ?1) AS allocated`, id)!;
  }
  /**
   * Sats not yet given to anyone. Fees are paid from the website's cut; if they ever outgrow it,
   * the rest comes out of the pool, so the site never promises money it does not have.
   */
  pool(): number { const t = this.totals(); return Math.max(0, t.donated - Math.max(t.cut, t.fees) - t.allocated); }

  /** Where the money is, for the operator. The parts add up to what the provider account should hold. */
  accounts() {
    const t = this.totals();
    const settling = this.one<{ n: number }>("SELECT COALESCE(SUM(sats),0) AS n FROM withdrawals WHERE status = 'pending'")!.n;
    return { ...t, settling, pool: this.pool(), siteBalance: t.cut - t.fees, owed: t.allocated - t.paidOut - settling, expected: t.donated - t.fees - t.paidOut };
  }
  balance(identity: string): number {
    return this.one<{ sats: number }>(`SELECT (SELECT COALESCE(SUM(sats),0) FROM shares WHERE identity = ?1)
      - (SELECT COALESCE(SUM(sats),0) FROM withdrawals WHERE status != 'failed' AND identity = ?1) AS sats`, identity)!.sats;
  }

  // Waived rewards

  waivers() { return this.all<Waiver>('SELECT * FROM waivers WHERE ended_at IS NULL ORDER BY created_at DESC, id DESC'); }
  waiver(identity: string) { return this.one<Waiver>('SELECT * FROM waivers WHERE identity = ? AND ended_at IS NULL', identity); }
  /** Leave someone out of every payout from now on. What they already earned stays theirs. It is locked for `lockDays`, the longest a donation can run. */
  waive(user: User, { lockDays = 90, byAdmin = false, dummy = false } = {}): void {
    if (this.waiver(user.identity)) throw new LedgerError(`${user.handle} already waived all rewards.`);
    this.insert('waivers', { identity: user.identity, handle: user.handle, created_at: this.now(), locked_until: this.now() + lockDays * DAY, by_admin: Number(byAdmin), dummy: Number(dummy) });
  }
  endWaiver(identity: string): void {
    const waiver = this.waiver(identity);
    if (!waiver) throw new LedgerError('There is no waiver to undo.');
    if (waiver.locked_until > this.now()) throw new LedgerError(`This cannot be undone until ${new Date(waiver.locked_until).toISOString().slice(0, 10)}.`);
    this.run('UPDATE waivers SET ended_at = ? WHERE id = ?', this.now(), waiver.id);
  }

  // Daily payouts

  /** What every donation owes on `day` (days since 1970, UTC), and who gets it. Missed days are caught up. */
  plan(coordinatorId: number, ranked: Entry[], day: number, capBps: number): Plan {
    const waived = new Set(this.waivers().map((w) => w.identity));
    const people = ranked.filter((p) => !waived.has(p.identity));
    const donations = this.all<Donation & { released: number }>(`SELECT d.*, (SELECT COALESCE(SUM(sats),0) FROM installments WHERE donation_id = d.id) AS released
      FROM donations d WHERE coordinator_id = ? AND paid_at < ? AND released < sats - MAX(cut_sats, fee_sats) ORDER BY paid_at, id`, coordinatorId, day * DAY);
    const installments: Plan['installments'] = [];
    const byPerson = new Map<string, Share>();
    let pool = this.pool();
    for (const d of donations) {
      const pot = d.sats - Math.max(d.cut_sats, d.fee_sats);
      const elapsed = Math.min(d.days, day - Math.floor(d.paid_at! / DAY));
      const due = Math.min(pool, Math.floor((pot * elapsed) / d.days) - d.released);
      const shares = split(pickAudience(people, d.audience), due, capBps);
      if (!shares.length) continue;
      pool -= due;
      installments.push({ donation: d, sats: due });
      for (const s of shares) {
        const total = byPerson.get(s.identity);
        if (total) total.sats += s.sats; else byPerson.set(s.identity, { ...s });
      }
    }
    return { installments, shares: [...byPerson.values()].sort((a, b) => b.sats - a.sats || b.score - a.score) };
  }

  /** Credit today's shares, at most once a day per coordinator. Returns the sats paid out. */
  runPayout(coordinatorId: number, rules: Rules): number {
    const at = this.now();
    const day = Math.floor(at / DAY);
    if (this.one('SELECT 1 FROM payouts WHERE coordinator_id = ? AND day = ?', coordinatorId, day)) return 0;
    // Cheap check first: this is called every minute.
    if (!this.one('SELECT 1 FROM donations WHERE coordinator_id = ? AND paid_at < ?', coordinatorId, day * DAY)) return 0;
    const ranking = this.confirmed(coordinatorId, rules, at);
    if (!ranking.ready) return 0;
    return this.tx(() => {
      const { installments, shares } = this.plan(coordinatorId, ranking.people, day, rules.capBps);
      if (!shares.length) return 0;
      const id = this.insert('payouts', { coordinator_id: coordinatorId, day, at, trailing_hours: rules.trailingHours });
      for (const i of installments) this.insert('installments', { payout_id: id, donation_id: i.donation.id, sats: i.sats });
      for (const s of shares) this.insert('shares', { payout_id: id, identity: s.identity, handle: s.handle, score: s.score, sats: s.sats });
      return shares.reduce((sum, s) => sum + s.sats, 0);
    });
  }
  /** What the next daily payout would give each person if it ran on today's ranking. */
  preview(coordinatorId: number, people: Entry[], capBps: number): Plan {
    return this.plan(coordinatorId, people, Math.floor(this.now() / DAY) + 1, capBps);
  }
  payouts(limit = 100, coordinatorId: number | null = null) {
    return this.all<Payout & { coordinator: string; slug: string }>(`SELECT p.*, c.name AS coordinator, c.slug, SUM(s.sats) AS sats, COUNT(*) AS people
      FROM payouts p JOIN shares s ON s.payout_id = p.id JOIN coordinators c ON c.id = p.coordinator_id WHERE (?1 IS NULL OR c.id = ?1) GROUP BY p.id ORDER BY p.at DESC LIMIT ?2`, coordinatorId, limit);
  }
  /** Everything needed to recompute a payout and check it. */
  payoutRecord(id: number) {
    const payout = this.one<Omit<Payout, 'sats' | 'people'>>('SELECT * FROM payouts WHERE id = ?', id);
    if (!payout) return;
    const start = payout.at - payout.trailing_hours * HOUR;
    return {
      ...payout,
      donations: this.all('SELECT i.donation_id AS id, i.sats AS installment, d.sats, d.days, d.audience FROM installments i JOIN donations d ON d.id = i.donation_id WHERE payout_id = ?', id),
      shares: this.all('SELECT identity, handle, score, sats FROM shares WHERE payout_id = ? ORDER BY sats DESC, score DESC', id),
      // Left out of this payout at their own or the administrator's request.
      waived: this.all('SELECT identity, handle FROM waivers WHERE created_at <= ?1 AND (ended_at IS NULL OR ended_at > ?1)', payout.at),
      snapshots: this.all<{ id: number }>(`SELECT id, taken_at FROM snapshots WHERE coordinator_id = ?1 AND taken_at <= ?3 AND taken_at >=
        (SELECT MAX(taken_at) FROM snapshots WHERE coordinator_id = ?1 AND taken_at <= ?2) ORDER BY taken_at`, payout.coordinator_id, start, payout.at),
    };
  }

  // Withdrawals

  /** Reserve the money before paying, so a crash or a second request can never pay it twice. */
  startWithdrawal(user: User, inv: { invoice: string; paymentHash: string; sats: number }, provider: string, cooldownMinutes = 0): string {
    return this.tx(() => {
      const last = this.one<Withdrawal>("SELECT * FROM withdrawals WHERE identity = ? AND status != 'failed' ORDER BY created_at DESC LIMIT 1", user.identity);
      if (last?.status === 'pending') throw new LedgerError('Your last withdrawal is still settling. Try again once it finishes.');
      const wait = last ? Math.ceil((last.created_at + cooldownMinutes * 60_000 - this.now()) / 60_000) : 0;
      if (wait > 0) throw new LedgerError(`You can withdraw again in ${wait} ${wait === 1 ? 'minute' : 'minutes'}.`);
      if (this.one('SELECT 1 FROM withdrawals WHERE payment_hash = ?1 UNION SELECT 1 FROM donations WHERE payment_hash = ?1', inv.paymentHash)) throw new LedgerError('That invoice was already used. Create a new one.');
      if (inv.sats > this.balance(user.identity)) throw new LedgerError('That invoice is for more than your balance.');
      const id = randomUUID();
      this.insert('withdrawals', { id, identity: user.identity, handle: user.handle, sats: inv.sats, status: 'pending', provider, payment_hash: inv.paymentHash, invoice: inv.invoice, created_at: this.now() });
      return id;
    });
  }
  settleWithdrawal(id: string, result: PayResult): boolean {
    if (result.ref) this.run('UPDATE withdrawals SET provider_ref = ? WHERE id = ?', result.ref, id);
    if (result.state === 'pending') return false;
    return this.run("UPDATE withdrawals SET status = ?, fee_sats = ?, settled_at = ? WHERE id = ? AND status = 'pending'",
      result.state, result.state === 'paid' ? result.feeSats : 0, this.now(), id) > 0;
  }
  withdrawals(identity?: string, limit = 200) {
    return identity
      ? this.all<Withdrawal>('SELECT * FROM withdrawals WHERE identity = ? ORDER BY created_at DESC LIMIT ?', identity, limit)
      : this.all<Withdrawal>('SELECT * FROM withdrawals ORDER BY created_at DESC LIMIT ?', limit);
  }
  pendingWithdrawals() { return this.all<Withdrawal>("SELECT * FROM withdrawals WHERE status = 'pending'"); }

  // Dummy data

  dummyCounts() {
    return this.one<{ donations: number; withdrawals: number; waivers: number }>('SELECT (SELECT COUNT(*) FROM donations WHERE provider = ?1) AS donations, (SELECT COUNT(*) FROM withdrawals WHERE provider = ?1) AS withdrawals, (SELECT COUNT(*) FROM waivers WHERE dummy = 1) AS waivers', DUMMY)!;
  }
  /**
   * Delete everything made up for testing, and whatever was built on it: payouts that shared out dummy
   * donations, and test withdrawals those payouts covered. Other donations in them are paid out again.
   */
  clearDummy(): void {
    if (this.one<{ value: string }>("SELECT value FROM meta WHERE key = 'funds'")?.value !== 'test') throw new LedgerError('Only a database with test money can be cleaned.');
    this.tx(() => {
      const payouts = this.all<{ id: number }>('SELECT DISTINCT payout_id AS id FROM installments JOIN donations d ON d.id = donation_id WHERE d.provider = ?', DUMMY);
      for (const { id } of payouts) {
        this.run('DELETE FROM shares WHERE payout_id = ?', id);
        this.run('DELETE FROM installments WHERE payout_id = ?', id);
        this.run('DELETE FROM payouts WHERE id = ?', id);
      }
      this.run('DELETE FROM donations WHERE provider = ?', DUMMY);
      this.run('DELETE FROM withdrawals WHERE provider = ?', DUMMY);
      this.run('DELETE FROM waivers WHERE dummy = 1');
      this.run('DELETE FROM hidden_donors WHERE donor NOT IN (SELECT donor FROM donations)');
      for (const { identity } of this.all<{ identity: string }>('SELECT DISTINCT identity FROM withdrawals')) {
        if (this.balance(identity) < 0) this.run('DELETE FROM withdrawals WHERE identity = ?', identity);
      }
    });
  }
}
