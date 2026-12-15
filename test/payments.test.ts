import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { loadPayments } from '../src/payments/index.ts';
import { openNode } from '../src/payments/opennode.ts';
import { checkDonation, checkWithdrawal } from '../src/settle.ts';
import { funded, inv, makeInvoice, user } from './helpers.ts';

const realFetch = globalThis.fetch;
const realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type Handler = (method: string, path: string, body: any, key: string) => [number, unknown] | 'lost';
/** Stand in for the OpenNode API and record what was asked of it. */
function fakeApi(handler: Handler) {
  const calls: { method: string; path: string; body: any; key: string }[] = [];
  console.error = () => {};
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith('https://dev-api.opennode.com/'));
    const call = { method: init.method!, path: url.slice('https://dev-api.opennode.com'.length), body: init.body ? JSON.parse(String(init.body)) : undefined, key: (init.headers as Record<string, string>).authorization! };
    calls.push(call);
    const reply = handler(call.method, call.path, call.body, call.key);
    if (reply === 'lost') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(reply[1]), { status: reply[0] });
  }) as typeof fetch;
  return calls;
}
const provider = openNode({ env: 'dev', invoiceKey: 'inv-key', withdrawalKey: 'wd-key', pollMs: 1 });
const payout = { id: 'our-id', invoice: 'lntb1x', paymentHash: 'h', sats: 2000 };
const list = (items: object[]) => [200, { data: { items, totalItems: items.length } }] as [number, unknown];
const posts = (calls: { method: string }[]) => calls.filter((c) => c.method === 'POST').length;

test('opennode: creates a charge and checks the invoice amount', async () => {
  let calls = fakeApi(() => [200, { data: { id: 'ch1', status: 'unpaid', lightning_invoice: { payreq: makeInvoice('lntb20u') } } }]);
  const made = await provider.receive!.createInvoice(2000, 'memo', 900);
  assert.equal(made.ref, 'ch1');
  assert.deepEqual(calls[0], { method: 'POST', path: '/v1/charges', key: 'inv-key', body: { amount: 2000, description: 'memo', ttl: 15 } });
  await assert.rejects(provider.receive!.createInvoice(3000, 'memo', 900), /wrong amount/);
  assert.equal(made.onchain, undefined);
  const withAddress = (address?: string) => fakeApi(() => [200, { data: { id: 'ch1', status: 'unpaid', chain_invoice: { address }, lightning_invoice: { payreq: makeInvoice('lntb20u') } } }]);
  calls = withAddress('2N4itqmbbuZvVndyf8ALtkUzQjDjc9CKydv');
  assert.equal((await provider.receive!.createInvoice(2000, 'memo', 900, 86_400)).onchain!.address, '2N4itqmbbuZvVndyf8ALtkUzQjDjc9CKydv');
  assert.equal(calls[0]!.body.ttl, 1440);
  for (const bad of [undefined, '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa']) { withAddress(bad); await assert.rejects(provider.receive!.createInvoice(2000, 'memo', 900, 86_400), /no usable Bitcoin address/); }
});
test('opennode: counts a donation only when paid in full, minus the fee', async () => {
  const receipt = (charge: object) => { fakeApi(() => [200, { data: { id: 'ch1', ...charge } }]); return provider.receive!.receipt({ ref: 'ch1', sats: 2000 }); };
  assert.deepEqual(await receipt({ status: 'paid', price: 2000, fee: 20 }), { state: 'paid', feeSats: 20, onchain: false });
  assert.deepEqual(await receipt({ status: 'paid', price: 2000, fee: 20, payment_method: 'onchain' }), { state: 'paid', feeSats: 20, onchain: true });
  assert.deepEqual(await receipt({ status: 'processing', price: 2000, fee: 20 }), { state: 'confirming' });
  for (const status of ['unpaid', 'underpaid', 'expired', 'refunded']) assert.equal(await receipt({ status, price: 2000, fee: 20 }), undefined);
  await assert.rejects(receipt({ status: 'paid', price: 1999, fee: 20 }), /unexpected/);
  await assert.rejects(receipt({ status: 'paid', price: 2000 }), /unexpected/);
});

test('opennode: a payout is sent once and followed until it settles', async () => {
  let looks = 0;
  const calls = fakeApi((method) => method === 'POST'
    ? [200, { data: { id: 'w1', status: 'pending', fee: 0 } }]
    : [200, { data: { id: 'w1', status: ++looks < 3 ? 'pending' : 'confirmed', fee: 4 } }]);
  assert.deepEqual(await provider.payout!.pay(payout), { state: 'paid', feeSats: 4, ref: 'w1' });
  assert.equal(posts(calls), 1);
  assert.equal(calls[0]!.key, 'wd-key');
  assert.equal(calls[0]!.body.custom_id, 'our-id');
  assert.equal(calls[1]!.path, '/v1/withdrawal/w1');
});
test('opennode: a lost reply is looked up, never sent again', async () => {
  let calls = fakeApi((method) => method === 'POST' ? 'lost' : list([{ id: 'other', status: 'failed', custom_id: 'z' }, { id: 'w2', status: 'confirmed', fee: 0, custom_id: 'our-id' }]));
  assert.deepEqual(await provider.payout!.pay(payout), { state: 'paid', feeSats: 0, ref: 'w2' });
  assert.equal(posts(calls), 1);
  // Not listed yet, or no answer at all: stays unknown, so the money stays reserved.
  calls = fakeApi((method) => method === 'POST' ? [502, {}] : list([]));
  assert.equal((await provider.payout!.pay(payout)).state, 'pending');
  assert.equal(posts(calls), 1);
  fakeApi(() => 'lost');
  assert.equal((await provider.payout!.pay(payout)).state, 'pending');
});
test('opennode: a refusal returns the balance only when nothing was created', async () => {
  const pay = (handler: Handler) => { fakeApi(handler); return provider.payout!.pay(payout); };
  assert.equal((await pay(() => [401, { message: 'bad key' }])).state, 'failed');
  assert.equal((await pay((m) => m === 'POST' ? [400, { message: 'no funds' }] : list([]))).state, 'failed');
  assert.equal((await pay((m) => m === 'POST' ? [400, {}] : 'lost')).state, 'pending');
  assert.deepEqual(await pay((m) => m === 'POST' ? [400, {}] : list([{ id: 'w3', status: 'pending', reference: 'LNTB1X' }])), { state: 'pending', ref: 'w3' });
  assert.equal((await pay((m) => m === 'POST' ? [200, { data: { id: 'w4', status: 'error' } }] : list([]))).state, 'failed');
});

test('switching: records settle with the provider they were made with', async () => {
  const { ledger } = funded(5000);
  const id = ledger.addDonation({ coordinatorId: 1, days: 1, audience: 'top:5', sats: 2000, cutSats: 0, provider: 'opennode-dev' }, { ...inv(2000), ref: 'ch9' });
  const wid = ledger.startWithdrawal(user(1), inv(1000), 'opennode-dev');
  ledger.settleWithdrawal(wid, { state: 'pending', ref: 'w9' });
  const calls = fakeApi((_m, path) => path === '/v2/charge/ch9' ? [200, { data: { id: 'ch9', status: 'paid', price: 2000, fee: 20 } }] : [200, { data: { id: 'w9', status: 'confirmed', fee: 0 } }]);
  const payments = { byName: (name: string) => name === 'opennode-dev' ? provider : undefined };
  await checkDonation(ledger, payments, ledger.donation(id)!);
  await checkWithdrawal(ledger, payments, ledger.pendingWithdrawals()[0]!);
  assert.deepEqual(calls.map((c) => c.path), ['/v2/charge/ch9', '/v1/withdrawal/w9']);
  assert.equal(ledger.pool(), 1980);
  assert.equal(ledger.pendingWithdrawals().length, 0);
});
test('registry: picks by name and refuses unknown names', () => {
  assert.equal(loadPayments('mock', 'off').receiver!.name, 'mock');
  assert.equal(loadPayments('mock', 'off').payer, undefined);
  assert.throws(() => loadPayments('paypal', 'off'), /Unknown payment provider "paypal"/);
  assert.throws(() => loadPayments('opennode', 'off'), /OPENNODE_INVOICE_KEY/);
});
