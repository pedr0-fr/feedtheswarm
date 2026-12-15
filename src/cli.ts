// Operator commands. Run with: npm run admin -- <command>
import { config } from './config.ts';
import { Ledger } from './ledger.ts';

const [command, id, outcome] = process.argv.slice(2);
const ledger = new Ledger(config.dbPath);

if (command === 'pending') {
  console.table(ledger.pendingWithdrawals().map((w) => ({ id: w.id, account: `${w.identity} (${w.handle})`, sats: w.sats, provider: w.provider, ref: w.provider_ref, hash: w.payment_hash, since: new Date(w.created_at).toISOString() })));
} else if (command === 'resolve' && id && (outcome === 'paid' || outcome === 'failed')) {
  // For payouts the provider cannot report on. Check the provider's dashboard first:
  // marking a payment that did go out as failed gives the person their balance back.
  const done = ledger.settleWithdrawal(id, outcome === 'paid' ? { state: 'paid', feeSats: 0 } : { state: 'failed' });
  console.log(done ? `Marked ${outcome}.` : 'No pending withdrawal with that id.');
} else {
  console.log('Commands:\n  pending                      list withdrawals that have not settled\n  resolve <id> paid|failed     settle one by hand, after checking the provider');
  if (command) process.exitCode = 1;
}
