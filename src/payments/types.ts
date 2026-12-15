/**
 * What the site needs from a payment processor. To add one, write a file next to this that
 * returns a PaymentProvider, then list it in index.ts. Nothing outside this folder knows
 * which processor is in use.
 */
export interface PaymentProvider {
  name: string;
  /** Test money and real money are never allowed into the same database. */
  funds: 'test' | 'real';
  /** Which invoices runners may paste when this provider pays them. */
  network: 'mainnet' | 'testnet';
  /** Leave out for a provider that can only pay. */
  receive?: Receiver;
  /** Leave out for a provider that can only receive, such as OpenReceive. */
  payout?: Payer;
}

export interface Invoice {
  invoice: string;
  paymentHash: string;
  expiresAt: number;
  /** The provider's own id for this invoice, handed back to `receipt` later. */
  ref: string;
  /** A Bitcoin address for the same payment, if one was asked for and the provider has them. */
  onchain?: { address: string; expiresAt: number };
}

export type Receipt =
  | { state: 'paid'; feeSats: number; onchain: boolean }
  | { state: 'confirming' }; // seen on the Bitcoin network, not final yet

export interface Receiver {
  /** `onchainTtlSeconds` asks for a Bitcoin address too. Lightning-only providers ignore it. */
  createInvoice(sats: number, memo: string, ttlSeconds: number, onchainTtlSeconds?: number): Promise<Invoice>;
  /** Paid only once paid in full and final. Undefined while unpaid. Throw if unsure. */
  receipt(donation: { ref: string; sats: number }): Promise<Receipt | undefined>;
}

export interface Payout {
  /** Our id. Pass it along if the provider accepts one, so a lost reply can be looked up. */
  id: string;
  invoice: string;
  paymentHash: string;
  sats: number;
  /** The provider's id, if it has told us one. */
  ref?: string;
}

export type PayResult = { ref?: string } & (
  | { state: 'paid'; feeSats: number }
  | { state: 'failed' } // certain that no money left: the runner gets the balance back
  | { state: 'pending' } // anything else, including errors: the money stays reserved
);

export interface Payer {
  /** Called exactly once per payout. Never retry inside it, and never throw. */
  pay(payout: Payout): Promise<PayResult>;
  status(payout: Payout): Promise<PayResult>;
}
