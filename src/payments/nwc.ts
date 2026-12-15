import { createHash } from 'node:crypto';
import { NWCClient, Nip47WalletError } from '@getalby/sdk';
import { decodeInvoice } from './invoice.ts';
import type { PaymentProvider, PayResult, Payout } from './types.ts';

// Refusals the wallet issues before it tries to send anything.
const REFUSED = new Set(['INSUFFICIENT_BALANCE', 'QUOTA_EXCEEDED', 'RESTRICTED', 'UNAUTHORIZED', 'RATE_LIMITED', 'NOT_IMPLEMENTED']);
const toSats = (msats: number) => Math.ceil((msats || 0) / 1000);

/** Any wallet that speaks Nostr Wallet Connect, such as Alby Hub. */
export function fromEnv(env = process.env): PaymentProvider {
  if (!env.NWC_RECEIVE_URL || !env.NWC_PAY_URL) throw new Error('NWC needs NWC_RECEIVE_URL and NWC_PAY_URL');
  const receiver = new NWCClient({ nostrWalletConnectUrl: env.NWC_RECEIVE_URL });
  const payer = new NWCClient({ nostrWalletConnectUrl: env.NWC_PAY_URL });

  async function status({ paymentHash }: Payout): Promise<PayResult> {
    try {
      const tx = await payer.lookupInvoice({ payment_hash: paymentHash });
      if (tx.type !== 'outgoing') return { state: 'pending' };
      if (tx.state === 'settled') return { state: 'paid', feeSats: toSats(tx.fees_paid) };
      if (tx.state === 'failed') return { state: 'failed' };
    } catch (err) { console.error('payout lookup:', String(err)); }
    return { state: 'pending' };
  }

  return {
    name: 'nwc', funds: 'real', network: 'mainnet',
    receive: {
      async createInvoice(sats, memo, ttlSeconds) {
        const tx = await receiver.makeInvoice({ amount: sats * 1000, description: memo, expiry: ttlSeconds });
        const decoded = decodeInvoice(tx.invoice);
        if (decoded.sats !== sats) throw new Error('wallet returned an invoice for the wrong amount');
        return { invoice: decoded.invoice, paymentHash: decoded.paymentHash, expiresAt: decoded.expiresAt, ref: decoded.paymentHash };
      },
      async receipt({ ref, sats }) {
        const tx = await receiver.lookupInvoice({ payment_hash: ref });
        const settled = tx.type === 'incoming' && (tx.state === 'settled' || (!tx.state && tx.settled_at > 0)) && tx.amount >= sats * 1000;
        return settled ? { state: 'paid', feeSats: 0, onchain: false } : undefined;
      },
    },
    payout: {
      async pay(payout) {
        try {
          const res = await payer.payInvoice({ invoice: payout.invoice });
          const proof = createHash('sha256').update(Buffer.from(res.preimage, 'hex')).digest('hex');
          if (proof === payout.paymentHash) return { state: 'paid', feeSats: toSats(res.fees_paid) };
        } catch (err) {
          console.error('payout:', String(err));
          if (err instanceof Nip47WalletError && REFUSED.has(err.code)) return { state: 'failed' };
        }
        return status(payout);
      },
      status,
    },
  };
}
