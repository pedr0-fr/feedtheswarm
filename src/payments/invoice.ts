import { decode } from 'light-bolt11-decoder';

export interface DecodedInvoice { invoice: string; sats: number; paymentHash: string; expiresAt: number }

const PREFIX = { mainnet: /^lnbc(?!rt)[0-9a-z]+$/, testnet: /^ln(tb|tbs|bcrt)[0-9a-z]+$/ };

/** Read an invoice with a fixed, whole-sat amount. Throws a message fit to show the user. */
export function decodeInvoice(input: string, network: 'mainnet' | 'testnet' = 'mainnet'): DecodedInvoice {
  const invoice = input.trim().toLowerCase().replace(/^lightning:/, '');
  if (!PREFIX[network].test(invoice) || invoice.length > 4000) throw new Error(`That is not a ${network} Lightning invoice.`);
  let sections;
  try { sections = decode(invoice).sections as { name: string; value?: unknown }[]; }
  catch { throw new Error('That invoice could not be read. Copy it again in full.'); }
  const get = (name: string) => sections.find((s) => s.name === name)?.value;
  const msats = Number(get('amount') ?? 0);
  if (!msats) throw new Error('Create the invoice with a fixed amount.');
  if (!Number.isSafeInteger(msats) || msats % 1000) throw new Error('The amount must be a whole number of sats.');
  const paymentHash = String(get('payment_hash') ?? '');
  if (!/^[0-9a-f]{64}$/.test(paymentHash)) throw new Error('That invoice has no payment hash.');
  const expiresAt = (Number(get('timestamp')) + Number(get('expiry') ?? 3600)) * 1000;
  return { invoice, sats: msats / 1000, paymentHash, expiresAt };
}
