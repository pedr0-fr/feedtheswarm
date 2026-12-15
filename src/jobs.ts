import type { FetchBoard } from './coordinators/index.ts';
import { DUMMY, type Coordinator, type Ledger, type Rules } from './ledger.ts';
import type { Payments } from './payments/index.ts';
import { checkDonation, checkWithdrawal } from './settle.ts';
import type { SiteConfig } from './site-config.ts';

const MINUTE = 60_000;

export async function takeSnapshot(ledger: Ledger, c: Coordinator, fetchBoard: FetchBoard): Promise<void> {
  try {
    const board = await fetchBoard(c);
    // A feed that stopped updating would otherwise keep confirming old scores.
    if (ledger.now() - Date.parse(board.asOf) > 24 * 60 * MINUTE) throw new Error(`the leaderboard has not been updated since ${board.asOf}`);
    ledger.saveSnapshot(c.id, board);
    ledger.noteAttempt(c.id, null);
  } catch (err) {
    console.error(`snapshot of ${c.slug}:`, String(err));
    ledger.noteAttempt(c.id, (err as Error).message.slice(0, 300));
  }
}

/** Called every minute. Each step decides for itself whether it is due, so restarts and gaps do no harm. */
export async function tick(ledger: Ledger, payments: Payments, site: SiteConfig, capBps: number, fetchBoard: FetchBoard): Promise<void> {
  const rules: Rules = { trailingHours: site.trailingHours, excluded: site.excluded, capBps };
  for (const c of ledger.coordinators('active')) {
    const last = ledger.latestSnapshot(c.id)?.taken_at ?? 0;
    // Half a minute of slack keeps hourly snapshots from drifting later each time.
    const due = ledger.now() - last >= site.snapshotMinutes * MINUTE - MINUTE / 2;
    const retry = !c.error || ledger.now() - c.tried_at >= 5 * MINUTE;
    if (due && retry) await takeSnapshot(ledger, c, fetchBoard);
    // Paused while we were fetching? Then it must not pay out.
    if (ledger.coordinator(c.id)?.status !== 'active') continue;
    const sats = ledger.runPayout(c.id, rules);
    if (sats) console.log(`paid out ${sats} sats to ${c.slug}`);
  }
  for (const d of ledger.openDonations()) {
    // Bitcoin addresses stay open for a day. After the first hour, every ten minutes is often enough.
    if (d.address && ledger.now() - d.created_at > 60 * MINUTE && Math.floor(ledger.now() / MINUTE) % 10) continue;
    await checkDonation(ledger, payments, d);
  }
  for (const w of ledger.pendingWithdrawals()) if (w.provider !== DUMMY && ledger.now() - w.created_at > 2 * MINUTE) await checkWithdrawal(ledger, payments, w);
}
