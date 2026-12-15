import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { fetchBoard } from './coordinators/index.ts';
import { tick } from './jobs.ts';
import { Ledger } from './ledger.ts';
import { loadPayments } from './payments/index.ts';

const ledger = new Ledger(config.dbPath);
const payments = loadPayments();
if (payments.funds) ledger.bindFunds(payments.funds);
const server = serve({ fetch: createApp(ledger, payments).fetch, port: config.port }, () => console.log(`${config.baseUrl} (donations: ${payments.receiver?.name ?? 'off'}, payouts: ${payments.payer?.name ?? 'off'})`));

let timer: NodeJS.Timeout;
const loop = () => tick(ledger, payments, config.site, config.capBps, fetchBoard)
  .catch((err) => console.error('tick:', err))
  .finally(() => { timer = setTimeout(loop, 60_000); });
loop();

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { clearTimeout(timer); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10_000).unref(); });
