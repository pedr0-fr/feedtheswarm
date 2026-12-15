import { randomBytes } from 'node:crypto';
import type { PaymentProvider } from './types.ts';

/** Development only: donations settle by themselves after fifteen seconds and payouts always succeed. */
export function fromEnv(): PaymentProvider {
  const made = new Map<string, number>();
  return {
    name: 'mock', funds: 'test', network: 'mainnet',
    receive: {
      async createInvoice(_sats, _memo, ttlSeconds, onchainTtlSeconds) {
        const hash = randomBytes(32).toString('hex');
        made.set(hash, Date.now());
        return { invoice: `lnmock1${hash}`, paymentHash: hash, expiresAt: Date.now() + ttlSeconds * 1000, ref: hash,
          // Not a valid address, so no wallet will send to it.
          ...(onchainTtlSeconds && { onchain: { address: `bc1qmock${hash.slice(0, 34)}`, expiresAt: Date.now() + onchainTtlSeconds * 1000 } }) };
      },
      async receipt({ ref }) { return Date.now() - (made.get(ref) ?? Infinity) > 15_000 ? { state: 'paid', feeSats: 0, onchain: false } : undefined; },
    },
    payout: {
      async pay() { return { state: 'paid', feeSats: 1 }; },
      async status() { return { state: 'paid', feeSats: 1 }; },
    },
  };
}
