import type { Donation, Ledger, Withdrawal } from './ledger.ts';
import type { Payments } from './payments/index.ts';

/** Ask the provider that issued an invoice whether it has been paid. */
export async function checkDonation(ledger: Ledger, payments: Payments, d: Donation): Promise<void> {
  try {
    const receipt = await payments.byName(d.provider)?.receive?.receipt({ ref: d.provider_ref, sats: d.sats });
    if (receipt?.state === 'paid') ledger.markDonationPaid(d.id, receipt.feeSats, receipt.onchain);
    else if (receipt) ledger.markDonationSeen(d.id);
  } catch (err) { console.error(`donation ${d.id}:`, String(err)); }
}

/** Ask the provider that sent a payout how it ended. */
export async function checkWithdrawal(ledger: Ledger, payments: Payments, w: Withdrawal): Promise<void> {
  const payer = payments.byName(w.provider)?.payout;
  if (!payer) return console.error(`withdrawal ${w.id}: provider ${w.provider} is not configured`);
  ledger.settleWithdrawal(w.id, await payer.status({ id: w.id, invoice: w.invoice, paymentHash: w.payment_hash, sats: w.sats, ref: w.provider_ref ?? undefined }));
}
