import { config } from '../config.ts';
import * as mock from './mock.ts';
import * as nwc from './nwc.ts';
import * as opennode from './opennode.ts';
import type { PaymentProvider } from './types.ts';

/** PAYMENTS and PAYOUTS pick from this list by name. */
const providers: Record<string, () => PaymentProvider> = {
  opennode: opennode.fromEnv,
  nwc: nwc.fromEnv,
  mock: mock.fromEnv,
};

export interface Payments {
  funds?: 'test' | 'real';
  receiver?: PaymentProvider & Required<Pick<PaymentProvider, 'receive'>>;
  payer?: PaymentProvider & Required<Pick<PaymentProvider, 'payout'>>;
  /** The provider an older record was made with, so it still settles after a switch. */
  byName(name: string): PaymentProvider | undefined;
}

export function loadPayments(receiveWith = config.payments, payWith = config.payouts): Payments {
  const built = new Map<string, PaymentProvider>();
  const build = (key: string) => {
    if (key === 'off') return;
    if (!Object.hasOwn(providers, key)) throw new Error(`Unknown payment provider "${key}". Choose off, ${Object.keys(providers).join(', ')}.`);
    if (key === 'mock' && config.production) throw new Error('The mock provider is not allowed in production');
    if (!built.has(key)) built.set(key, providers[key]!());
    return built.get(key);
  };
  const receiver = build(receiveWith);
  const payer = build(payWith);
  if (receiver && !receiver.receive) throw new Error(`${receiver.name} cannot receive payments`);
  if (payer && !payer.payout) throw new Error(`${payer.name} cannot send payouts`);
  if (receiver && payer && receiver.funds !== payer.funds) throw new Error('PAYMENTS and PAYOUTS mix test money with real money');

  return {
    funds: receiver?.funds ?? payer?.funds,
    receiver: receiver as Payments['receiver'],
    payer: payer as Payments['payer'],
    byName(name) {
      const ready = [...built.values()].find((p) => p.name === name);
      if (ready) return ready;
      for (const key of Object.keys(providers)) {
        // A provider that is no longer configured cannot be built, and is skipped.
        if (key !== 'mock' || !config.production) try { build(key); } catch { /* not configured */ }
      }
      return [...built.values()].find((p) => p.name === name);
    },
  };
}
