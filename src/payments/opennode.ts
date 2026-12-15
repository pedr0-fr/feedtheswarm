import { decodeInvoice } from './invoice.ts';
import type { PaymentProvider, PayResult, Payout } from './types.ts';

// API reference: https://developers.opennode.com

interface Options { env: 'dev' | 'live'; invoiceKey: string; withdrawalKey: string; pollMs?: number }
interface Charge { id: string; status: string; price?: number; fee?: number; lightning_invoice?: { payreq: string }; chain_invoice?: { address?: string }; payment_method?: string | null }
interface Withdrawal { id: string; status: string; fee?: number; reference?: string; custom_id?: string | null }

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(`OpenNode HTTP ${status}: ${message}`); this.status = status; }
}

export function fromEnv(env = process.env): PaymentProvider {
  const mode = env.OPENNODE_ENV || 'dev';
  if (mode !== 'dev' && mode !== 'live') throw new Error('OPENNODE_ENV must be dev or live');
  const { OPENNODE_INVOICE_KEY: invoiceKey, OPENNODE_WITHDRAWAL_KEY: withdrawalKey } = env;
  if (!invoiceKey || !withdrawalKey) throw new Error('OpenNode needs OPENNODE_INVOICE_KEY and OPENNODE_WITHDRAWAL_KEY');
  return openNode({ env: mode, invoiceKey, withdrawalKey });
}

export function openNode({ env, invoiceKey, withdrawalKey, pollMs = 2000 }: Options): PaymentProvider {
  const base = env === 'live' ? 'https://api.opennode.com' : 'https://dev-api.opennode.com';
  const network = env === 'live' ? 'mainnet' : 'testnet';

  async function call<T>(key: string, path: string, body?: object): Promise<T> {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20_000),
      headers: { authorization: key, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    const json = await res.json().catch(() => undefined) as { data?: T; message?: string } | undefined;
    if (!res.ok) throw new HttpError(res.status, String(json?.message ?? 'no message').slice(0, 200));
    if (!json?.data) throw new Error('OpenNode sent an unreadable reply');
    return json.data;
  }

  const toResult = (w: Withdrawal): PayResult =>
    w.status === 'confirmed' ? { state: 'paid', feeSats: w.fee ?? 0, ref: w.id }
    : w.status === 'failed' || w.status === 'error' ? { state: 'failed', ref: w.id }
    : { state: 'pending', ref: w.id };

  /** Find a payout we have no OpenNode id for, by our id or by its invoice. */
  async function find(payout: Payout): Promise<Withdrawal | undefined> {
    for (let page = 1; page <= 20; page++) {
      const { items, totalItems } = await call<{ items: Withdrawal[]; totalItems: number }>(withdrawalKey, `/v2/withdrawals?type=ln&pageSize=50&page=${page}`);
      const hit = items.find((w) => w.custom_id === payout.id || w.reference?.toLowerCase() === payout.invoice);
      if (hit) return hit;
      if (!items.length || page * 50 >= totalItems) return;
    }
    throw new Error('too many withdrawals to search');
  }

  async function status(payout: Payout): Promise<PayResult> {
    try {
      const w = payout.ref ? await call<Withdrawal>(withdrawalKey, `/v1/withdrawal/${encodeURIComponent(payout.ref)}`) : await find(payout);
      if (w) return toResult({ ...w, id: payout.ref ?? w.id });
    } catch (err) { console.error('payout lookup:', String(err)); }
    return { state: 'pending', ref: payout.ref };
  }

  return {
    name: env === 'live' ? 'opennode' : 'opennode-dev',
    funds: env === 'live' ? 'real' : 'test',
    network,
    receive: {
      async createInvoice(sats, memo, ttlSeconds, onchainTtlSeconds) {
        const charge = await call<Charge>(invoiceKey, '/v1/charges', { amount: sats, description: memo, ttl: Math.max(10, Math.ceil((onchainTtlSeconds ?? ttlSeconds) / 60)) });
        const decoded = decodeInvoice(charge.lightning_invoice?.payreq ?? '', network);
        if (decoded.sats !== sats) throw new Error('OpenNode returned an invoice for the wrong amount');
        // Every OpenNode charge has an address. It is only passed on when asked for.
        const address = charge.chain_invoice?.address ?? '';
        if (onchainTtlSeconds && !(env === 'live' ? /^(bc1[a-z0-9]{25,90}|[13][a-zA-Z0-9]{25,39})$/ : /^((tb|bcrt)1[a-z0-9]{25,90}|[mn2][a-zA-Z0-9]{25,39})$/).test(address)) throw new Error('OpenNode returned no usable Bitcoin address');
        return { invoice: decoded.invoice, paymentHash: decoded.paymentHash, expiresAt: decoded.expiresAt, ref: charge.id, ...(onchainTtlSeconds && { onchain: { address, expiresAt: Date.now() + onchainTtlSeconds * 1000 } }) };
      },
      async receipt({ ref, sats }) {
        const charge = await call<Charge>(invoiceKey, `/v2/charge/${encodeURIComponent(ref)}`);
        if (charge.status === 'processing') return { state: 'confirming' };
        if (charge.status !== 'paid') return;
        // OpenNode takes its fee out of the payment, so only the rest can be shared out.
        if (!Number.isSafeInteger(charge.fee) || charge.fee! < 0 || (charge.price ?? 0) < sats) throw new Error(`unexpected amounts on charge ${ref}`);
        return { state: 'paid', feeSats: charge.fee!, onchain: charge.payment_method === 'onchain' };
      },
    },
    payout: {
      async pay(payout) {
        let result: PayResult;
        try {
          // The API reference names the invoice field `address`; OpenNode's own SDK names it `payreq`.
          result = toResult(await call<Withdrawal>(withdrawalKey, '/v2/withdrawals', {
            type: 'ln', amount: payout.sats, address: payout.invoice, payreq: payout.invoice, custom_id: payout.id,
          }));
        } catch (err) {
          console.error('payout:', String(err));
          const code = err instanceof HttpError ? err.status : 0;
          if (code === 401 || code === 403 || code === 429) return { state: 'failed' };
          if (code >= 400 && code < 500 && code !== 408) {
            // Refused, for example for lack of funds. Make sure nothing was created before saying so.
            try { const w = await find(payout); return w ? toResult(w) : { state: 'failed' }; }
            catch { return { state: 'pending' }; }
          }
          return status(payout);
        }
        // Withdrawals start out pending. Most Lightning ones finish within seconds.
        for (let i = 0; i < 10 && result.state === 'pending'; i++) {
          await new Promise((done) => setTimeout(done, pollMs));
          result = await status({ ...payout, ref: result.ref });
        }
        return result;
      },
      status,
    },
  };
}
