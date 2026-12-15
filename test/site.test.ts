import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';
import { createApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { checkUrl, fetchPublic, isPublicAddress } from '../src/coordinators/fetch.ts';
import { jsonAdapter } from '../src/coordinators/json.ts';
import { shrincsAdapter } from '../src/coordinators/shrincs.ts';
import { checkBoard } from '../src/coordinators/types.ts';
import { parseDonor } from '../src/donor.ts';
import { makeUser } from '../src/identity.ts';
import { decodeInvoice } from '../src/payments/invoice.ts';
import type { PaymentProvider, PayResult, Receipt } from '../src/payments/types.ts';
import { isAdmin, loadSiteConfig, parseSiteConfig } from '../src/site-config.ts';
import { audienceProblem, distribution, pickAudience } from '../src/split.ts';
import { board, DAY, entry, funded, inv, makeInvoice, makeLedger } from './helpers.ts';

const html = readFileSync(new URL('./fixtures/leaderboard.html', import.meta.url), 'utf8');

test('shrincs adapter: reads real markup, and refuses what it does not understand', () => {
  const { entries, asOf } = shrincsAdapter(html);
  assert.equal(entries.length, 9);
  assert.deepEqual(entries[0], { identity: 'github:7635084', handle: 'mikelseverson', score: 1_300_460 });
  assert.equal(entries.at(-1)!.score, -2000);
  assert.equal(asOf, '2026-12-14T19:27:17.612Z');
  assert.throws(() => shrincsAdapter(html.replace('9 people', '10 people')), /read 9 rows/);
  assert.throws(() => shrincsAdapter(html.replace('>1300.46<', '>lots<')), /unreadable/);
});
test('json adapter: accepts the documented format', () => {
  const key = getPublicKey(generateSecretKey());
  const body = (entries: unknown) => JSON.stringify({ as_of: '2026-12-14T00:00:00Z', entries });
  assert.deepEqual(jsonAdapter(body([
    { platform: 'github', id: 5, handle: 'octocat', score: 1.2345 },
    { platform: 'nostr', id: npubEncode(key), score: -3 },
    { platform: 'x', id: '99', handle: '@bob', score: 7 },
  ])).entries.map((e) => [e.identity, e.score]), [['github:5', 1235], [`nostr:${key}`, -3000], ['x:99', 7000]]);
  for (const bad of ['nope', [{ platform: 'github', id: 'octocat', handle: 'octocat', score: 1 }], [{ platform: 'myspace', id: 1, handle: 'a', score: 1 }], [{ platform: 'x', id: 1, handle: 'a', score: '1' }], [{ platform: 'github', id: 1, handle: '"><script>', score: 1 }], [null]]) {
    assert.throws(() => jsonAdapter(body(bad)), JSON.stringify(bad));
  }
  assert.throws(() => checkBoard(board([entry(1, 1), entry(1, 2)])), /listed twice/);
  assert.throws(() => checkBoard(board([])), /empty/);
  assert.throws(() => checkBoard(board([entry(1, 1)], Date.now() + DAY)), /future/);
});

test('submitted addresses cannot reach private networks', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::']) assert.ok(!isPublicAddress(ip), ip);
  for (const ip of ['1.1.1.1', '140.82.121.4', '2606:4700::1111']) assert.ok(isPublicAddress(ip), ip);
  for (const url of ['http://example.com', 'https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://localhost/', 'https://example.com:8443/', 'https://a:b@example.com/', 'file:///etc/passwd', 'nonsense']) assert.throws(() => checkUrl(url), url);
  // A public name that points at this machine.
  await assert.rejects(fetchPublic('https://localtest.me/'), /not on the public internet|ENOTFOUND|EAI_AGAIN/);
});

test('invoices: accepts a fixed whole-sat amount on the right network and nothing else', () => {
  const hash = randomBytes(32);
  const ok = decodeInvoice(` LIGHTNING:${makeInvoice('lnbc20u', { hash }).toUpperCase()} `);
  assert.deepEqual([ok.sats, ok.paymentHash], [2000, hash.toString('hex')]);
  assert.throws(() => decodeInvoice(makeInvoice('lnbc')), /fixed amount/);
  assert.throws(() => decodeInvoice(makeInvoice('lnbc15n')), /whole number/);
  assert.throws(() => decodeInvoice(makeInvoice('lntb20u')), /mainnet/);
  assert.throws(() => decodeInvoice(makeInvoice('lnbcrt20u')), /mainnet/);
  assert.equal(decodeInvoice(makeInvoice('lntb20u'), 'testnet').sats, 2000);
  assert.throws(() => decodeInvoice(`${makeInvoice('lnbc20u').slice(0, -1)}b`));
});

test('site config: refuses anything malformed', () => {
  const good = { cutPercent: 2.5, admin: { github: 'Boss', githubId: '99' } };
  const site = parseSiteConfig(JSON.stringify(good));
  assert.deepEqual([site.cutBps, site.minWithdrawalSats, site.withdrawalCooldownMinutes], [250, 100, 60]);
  assert.ok(isAdmin(site, makeUser('github', 99, 'bOSS')));
  for (const bad of [{ cutPercent: '2' }, { cutPercent: 60 }, { cutPercent: 2.005 }, { admin: undefined }, { admin: { github: 'Boss' } }, { minWithdrawalSats: 0 }, { minDonationSats: 6000, maxDonationSats: 5999 }, { minDays: 10, maxDays: 9 }, { maxDays: 400 }, { trailingHours: 1.5 }, { excluded: ['pedro'] }, { cutPercnt: 1 }, { founderX: 'a"b' }]) {
    assert.throws(() => parseSiteConfig(JSON.stringify({ ...good, ...bad })), JSON.stringify(bad));
  }
  assert.throws(() => loadSiteConfig('/nope/site.config.json', true), /Cannot read/);
  assert.ok(!isAdmin(loadSiteConfig('/nope/site.config.json', false), makeUser('github', 99, 'Boss')));
});

function makeSite(funds: 'test' | 'real' = 'test') {
  const made = funded(5000, Date.now() - DAY);
  const state = { result: { state: 'paid', feeSats: 2 } as PayResult, receipt: undefined as Receipt | undefined, paid: [] as string[], fetched: [] as string[], feed: async () => board([entry(1, 1), entry(2, 2)]) };
  const provider = {
    name: 'fake', funds: 'test', network: 'mainnet',
    receive: { createInvoice: async (sats: number, _memo: string, _ttl: number, onchain?: number) => ({ ...inv(sats), ...(onchain && { onchain: { address: 'bc1qtest', expiresAt: Date.now() + onchain * 1000 } }) }), receipt: async () => state.receipt },
    payout: { pay: async (p) => { state.paid.push(p.invoice); return state.result; }, status: async () => state.result },
  } satisfies PaymentProvider;
  const site = { ...parseSiteConfig('{"trailingHours":24,"dashboardPassword":"secret","admin":{"github":"Boss","githubId":"99"}}') };
  const app = createApp(made.ledger, { funds, receiver: provider, payer: provider, byName: () => provider }, { site, fetchBoard: async (s) => { state.fetched.push(s.endpoint); return state.feed(); } });
  const env = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
  const req = (path: string, init: RequestInit = {}) => app.request(path, init, env);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    req(path, { method: 'POST', body: body instanceof URLSearchParams ? body : JSON.stringify(body), headers: { origin: config.baseUrl, ...headers } });
  const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');
  const login = async (query: string) => cookies(await req(`/dev-login?${query}`));
  return { ...made, state, req, post, cookies, login };
}

test('site: donations carry the donor’s choices', async () => {
  const { ledger, state, req, post } = makeSite();
  const good = { sats: 5000, days: 30, audience: 'pct:10', coordinator: 'shrincs' };
  for (const bad of [{ sats: 1.5 }, { sats: 4999 }, { url: 'example.com' }, { name: 'a', url: 'javascript:alert(1)' }, { days: 0 }, { days: 91 }, { days: '7' }, { audience: 'top:7' }, { coordinator: 'nope' }]) assert.equal((await post('/api/donations', { ...good, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await post('/api/donations', good, { origin: 'https://evil.example' })).status, 403);
  const { id } = await (await post('/api/donations', good)).json() as { id: string };
  assert.deepEqual(await (await req(`/api/donations/${id}`)).json(), { paid: false, confirming: false });
  const d = ledger.donation(id)!;
  assert.deepEqual([d.days, d.audience, d.cut_sats, d.paid_at], [30, 'pct:10', 100, null]);
  state.receipt = { state: 'paid', feeSats: 5, onchain: false };
  const second = await (await post('/api/donations', good)).json() as { id: string };
  assert.deepEqual(await (await req(`/api/donations/${second.id}`)).json(), { paid: true, confirming: false });
  assert.equal(ledger.pool(), 4900);
  for (const path of ['/', '/about', '/donors', '/donors?period=week', '/donors?period=constructor', '/coordinators', '/c/shrincs', '/ledger', '/coordinators/new', '/withdraw', '/payouts/1.json', '/snapshots/1.json']) assert.equal((await req(path)).status, 200, path);
});

test('site: withdrawals respect the session, minimum, balance and waiting time', async () => {
  const { ledger, state, post, login, clock } = makeSite();
  const cookie = await login('id=1&handle=u1');
  const withdraw = (invoice: string, c = cookie) => post('/withdraw', new URLSearchParams({ invoice }), { cookie: c });
  const forged = Buffer.from(JSON.stringify({ identity: 'github:1', handle: 'u1', exp: Date.now() + 1e6 })).toString('base64url');
  await withdraw(makeInvoice('lnbc20u'), `session=${forged}.${cookie.split('.')[1]}`);
  // Right number, wrong platform: somebody else entirely.
  assert.match(await (await withdraw(makeInvoice('lnbc20u'), await login('platform=x&id=1&handle=u1'))).text(), /more than your balance/);
  assert.match(await (await withdraw(makeInvoice('lnbc990n'))).text(), /smallest withdrawal is 100/);
  assert.equal((await withdraw(makeInvoice('lnbc20u', { timestamp: 1_500_000_000 }))).status, 400);
  assert.equal((await withdraw(makeInvoice('lnbc60u'))).status, 400);
  assert.equal(state.paid.length, 0);
  assert.equal((await withdraw(makeInvoice('lnbc1u'))).status, 303);
  assert.equal(ledger.balance('github:1'), 4900);
  assert.match(await (await withdraw(makeInvoice('lnbc1u'))).text(), /again in 60 minutes/);
  assert.equal(state.paid.length, 1);
  assert.ok(clock.at);
});

test('site: coordinators are checked, reviewed, listed and paused', async () => {
  const { ledger, state, req, post, login } = makeSite();
  const fields = { name: 'Other Swarm', url: 'https://other.example', description: '<b>Work</b>', endpoint: 'https://other.example/board.json', contact: 'me' };
  const submit = (change = {}) => post('/coordinators/new', new URLSearchParams({ ...fields, ...change }));
  assert.equal((await submit({ endpoint: 'https://127.0.0.1/x' })).status, 400);
  assert.equal((await submit({ contact: '' })).status, 400);
  assert.equal(state.fetched.length, 0);
  state.feed = async () => { throw new Error('the endpoint answered HTTP 500'); };
  assert.match(await (await submit()).text(), /could not read the leaderboard: the endpoint answered HTTP 500/);
  state.feed = async () => board([entry(1, 1), entry(2, 2)], Date.now());
  assert.equal((await submit()).status, 200);
  assert.match(await (await submit()).text(), /already submitted/);
  assert.equal((await req('/c/other-swarm')).status, 404);

  const { id } = ledger.coordinator('other-swarm')!;
  const act = async (action: string, who: string) => (await post(`/dashboard/coordinators/${id}/${action}`, {}, { cookie: await login(who) })).status;
  assert.equal(await act('approve', 'id=1&handle=u1'), 403);
  assert.equal(ledger.coordinator(id)!.status, 'pending');
  assert.equal(await act('approve', 'id=99&handle=boss'), 303);
  assert.equal(ledger.coordinator(id)!.status, 'active');
  assert.ok(ledger.latestSnapshot(id));
  const page = await (await req('/c/other-swarm')).text();
  assert.ok(page.includes('&lt;b&gt;Work') && !page.includes('<b>Work'));
  assert.equal(await act('pause', 'id=99&handle=boss'), 303);
  assert.equal((await post('/api/donations', { sats: 5000, days: 1, audience: 'top:5', coordinator: 'other-swarm' })).status, 400);
});

test('site: only the administrator opens the dashboard', async () => {
  const { req, login } = makeSite();
  for (const who of ['', 'id=1&handle=boss', 'id=99&handle=renamed', 'platform=x&id=99&handle=boss']) {
    const res = await req('/dashboard', { headers: { cookie: who && await login(who) } });
    assert.equal(res.status, 403, who);
    assert.doesNotMatch(await res.text(), /Website balance/);
  }
  const ok = await req('/dashboard', { headers: { cookie: await login('id=99&handle=boss') } });
  assert.deepEqual([ok.status, ok.headers.get('cache-control')], [200, 'no-store']);
  assert.match(await ok.text(), /Website balance/);
});

test('site: Nostr sign-in needs our own fresh challenge, signed by that key', async () => {
  const { req, post, cookies } = makeSite();
  const secret = generateSecretKey();
  const attempt = async (change: (draft: any) => any = (d) => d, tamper: (e: any) => any = (e) => e) => {
    const res = await req('/auth/nostr/challenge');
    const draft = { ...await res.json() as object, created_at: Math.floor(Date.now() / 1000) };
    const event = JSON.parse(JSON.stringify(finalizeEvent(change(draft), secret)));
    return post('/auth/nostr', { event: tamper(event) }, { cookie: cookies(res) });
  };
  const ok = await attempt();
  assert.deepEqual(await ok.json(), { next: '/withdraw' });
  assert.match(await (await req('/withdraw', { headers: { cookie: cookies(ok) } })).text(), /Signed in with Nostr as npub1/);
  assert.equal((await attempt((d) => ({ ...d, tags: d.tags.map((t: string[]) => t[0] === 'challenge' ? ['challenge', 'old'] : t) }))).status, 400);
  assert.equal((await attempt((d) => ({ ...d, tags: d.tags.map((t: string[]) => t[0] === 'u' ? ['u', 'https://evil.example/auth/nostr'] : t) }))).status, 400);
  assert.equal((await attempt((d) => ({ ...d, created_at: 1 }))).status, 400);
  assert.equal((await attempt(undefined, (e) => ({ ...e, pubkey: getPublicKey(generateSecretKey()) }))).status, 400);
  assert.equal((await post('/auth/nostr', {})).status, 400);
});

test('donor names: cleaned, and links must be web addresses', () => {
  assert.deepEqual(parseDonor('  Ann\u202e \n Lee ', 'Example.com/a'), { name: 'Ann Lee', url: 'https://example.com/a' });
  assert.deepEqual(parseDonor(undefined, undefined), { name: '', url: '' });
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'https://a:b@example.com', 'nonsense', `https://example.com/${'a'.repeat(200)}`]) assert.throws(() => parseDonor('Ann', url), url);
  assert.throws(() => parseDonor('a'.repeat(41), ''), /40/);
});

test('site: on-chain is offered for large donations and counts only once confirmed', async () => {
  const { ledger, state, req, post } = makeSite();
  const donate = async (sats: number) => await (await post('/api/donations', { sats, days: 1, audience: 'top:5', coordinator: 'shrincs' })).json() as { id: string; onchain?: { uri: string } };
  assert.equal((await donate(49_999)).onchain, undefined);
  const big = await donate(50_000);
  assert.equal(big.onchain!.uri, 'bitcoin:bc1qtest?amount=0.00050000');
  state.receipt = { state: 'confirming' };
  assert.deepEqual(await (await req(`/api/donations/${big.id}`)).json(), { paid: false, confirming: true });
  assert.equal(ledger.pool(), 0);
  // Confirmed days after the address expired: still found, and paid.
  ledger.now = () => Date.now() + 5 * DAY;
  assert.deepEqual(ledger.openDonations().map((d) => d.id), [big.id]);
  ledger.markDonationPaid(big.id, 500, true);
  assert.equal(ledger.donation(big.id)!.onchain, 1);
  assert.equal(ledger.pool(), 49_000);
});

test('site: donations above the limit get a beta notice and a way to get in touch', async () => {
  const { post } = makeSite();
  const donate = (sats: number) => post('/api/donations', { sats, days: 1, audience: 'top:5', coordinator: 'shrincs' });
  assert.equal((await donate(1_000_000)).status, 200);
  for (const sats of [1_000_001, 1e300]) {
    const res = await donate(sats);
    const body = await res.json() as { error: string; link: { href: string } };
    assert.equal(res.status, 400);
    assert.match(body.error, /beta.*1,000,000 sats/);
    assert.match(body.link.href, /^https:/);
  }
});

test('site: the administrator changes the donation limits', async () => {
  const made = makeSite();
  const { req, post, login } = made;
  const save = async (who: string, minDonation: string, minOnchain = '60000', maxDonation = '500000', more = {}) => (await post('/dashboard/limits', new URLSearchParams({ minDonation, maxDonation, minOnchain, minDays: '1', maxDays: '90', minRunners: '5', minPercent: '3', maxPercent: '80', ...more }), { cookie: await login(who) })).status;
  const donate = async (sats: number) => (await post('/api/donations', { sats, days: 1, audience: 'top:5', coordinator: 'shrincs' })).status;
  assert.equal(await save('id=1&handle=u1', '10'), 403);
  for (const bad of ['0', '', '1.5', '99999999']) assert.equal(await save('id=99&handle=boss', bad), 400, bad);
  assert.equal(await donate(4999), 400);
  assert.equal(await save('id=99&handle=boss', '7,000', '60,000', '500,000'), 303);
  assert.equal(await donate(6999), 400);
  assert.equal(await donate(7000), 200);
  assert.equal(await donate(500_001), 400);
  assert.equal(await donate(500_000), 200);
  for (const more of [{ minRunners: '0' }, { maxPercent: '101' }, { minPercent: '81' }, { minDays: '0' }, { maxDays: '366' }, { minDays: '91' }]) assert.equal(await save('id=99&handle=boss', '7000', '60000', '500000', more), 400);
  assert.equal(await save('id=99&handle=boss', '7000', '60000', '500000', { minRunners: '2', minDays: '3', maxDays: '120' }), 303);
  const run = async (days: number) => (await post('/api/donations', { sats: 7000, days, audience: 'top:2', coordinator: 'shrincs' })).status;
  assert.deepEqual([await run(2), await run(3), await run(120), await run(121)], [400, 200, 200, 400]);
  const { ledger } = made, me = await login('id=1&handle=u1');
  assert.equal((await post('/waive/start', new URLSearchParams({ agree: 'yes' }), { cookie: me })).status, 303);
  const w = ledger.waiver('github:1')!;
  assert.equal((w.locked_until - w.created_at) / DAY, 120);
  assert.equal((await post('/api/donations', { sats: 7000, days: 3, audience: 'pct:81', coordinator: 'shrincs' })).status, 400);
  assert.equal((await post('/api/donations', { sats: 7000, days: 3, audience: 'top:2', coordinator: 'shrincs' })).status, 200);
  assert.match(await (await req('/')).text(), /at least 7,000/);
});

test('site: the hall of fame ranks by period, adds up repeat donors, and can hide a name', async () => {
  const { ledger, req, post, login } = makeSite();
  const now = Date.now();
  const give = (name: string, url: string, sats: number, daysAgo: number) => {
    ledger.now = () => now - daysAgo * DAY;
    const id = ledger.addDonation({ coordinatorId: 1, days: 1, audience: 'top:5', sats, cutSats: 0, provider: 'fake', donor: { name, url } }, inv(sats));
    ledger.markDonationPaid(id, 0);
    ledger.now = () => now;
  };
  give('Big', '', 90_000, 100);
  give('Often', 'https://often.example/', 6000, 40); give('often', 'https://often.example/', 6000, 2); give('Often', '', 5500, 1);
  give('', '', 8000, 1);
  const rows = (days: number) => ledger.topDonors(days && now - days * DAY).map((d) => [d.name, d.given, d.lifetime, d.donations]);
  assert.deepEqual(rows(0), [['Big', 90_000, 90_000, 1], ['often', 12_000, 12_000, 2], ['Often', 5500, 5500, 1]]);
  assert.deepEqual(rows(7), [['often', 6000, 12_000, 2], ['Often', 5500, 5500, 1]]);
  const hide = async (who: string) => (await post(`/dashboard/donors/${ledger.topDonors()[0]!.id}/hide`, {}, { cookie: await login(who) })).status;
  assert.equal(await hide('id=1&handle=u1'), 403);
  assert.match(await (await req('/donors')).text(), /Big/);
  assert.equal(await hide('id=99&handle=boss'), 303);
  assert.doesNotMatch(await (await req('/donors')).text(), /Big/);
  ledger.hideDonor(ledger.hiddenDonors()[0]!.id, false);
  assert.equal(ledger.topDonors().length, 3);
});

test('site: the local password opens the dashboard, with test money only', async () => {
  const { req, cookies } = makeSite();
  for (const pass of ['', 'wrong', 'secret1']) assert.equal((await req(`/dashboard?pass=${pass}`)).status, 403, pass);
  const res = await req('/dashboard?pass=secret');
  assert.deepEqual([res.status, res.headers.get('location')], [302, '/dashboard']);
  assert.equal((await req('/dashboard', { headers: { cookie: cookies(res) } })).status, 200);
  assert.equal((await makeSite('real').req('/dashboard?pass=secret')).status, 403);
});

test('site: the dashboard removes dummy data and leaves the rest', async () => {
  const { ledger, snap, clock, post, login } = makeSite(); // github:1 holds 5000 from a real test donation
  ledger.bindFunds('test');
  const add = (provider: string) => {
    const id = ledger.addDonation({ coordinatorId: 1, days: 1, audience: 'top:5', sats: 3000, cutSats: 0, provider, donor: { name: provider, url: '' } }, inv(3000));
    ledger.markDonationPaid(id, 0);
    return id;
  };
  ledger.waive({ identity: 'github:7', handle: 'u7' }, { dummy: true });
  add('dummy'); const kept = add('fake');
  clock.at += DAY; snap(entry(1, 10));
  ledger.runPayout(1, { trailingHours: 24, capBps: 10_000, excluded: new Set() });
  assert.equal(ledger.balance('github:1'), 11_000);
  ledger.startWithdrawal({ identity: 'github:1', handle: 'u1' }, inv(7000), 'fake');
  assert.equal((await post('/dashboard/dummy/clear', {}, { cookie: await login('id=1&handle=u1') })).status, 403);
  assert.equal(ledger.dummyCounts().donations, 1);
  assert.equal((await post('/dashboard/dummy/clear', {}, { cookie: await login('id=99&handle=boss') })).status, 303);
  assert.deepEqual({ ...ledger.dummyCounts() }, { donations: 0, withdrawals: 0, waivers: 0 });
  // The older payout stands. The mixed one is gone, with the withdrawal it covered, and its real donation is back in the pool.
  assert.equal(ledger.balance('github:1'), 5000);
  assert.ok(ledger.donation(kept));
  const a = ledger.accounts();
  assert.deepEqual([a.pool, a.owed, a.settling, a.expected], [3000, 5000, 0, 8000]);
  ledger.db.exec("UPDATE meta SET value = 'real' WHERE key = 'funds'");
  assert.throws(() => ledger.clearDummy(), /test money/);
});

test('audience: free numbers, within limits that follow the leaderboard', () => {
  const l = { minRunners: 5, minPercent: 1, maxPercent: 90 };
  const ok = (audience: unknown, size = 371) => audienceProblem(audience, size, l) === undefined;
  for (const good of ['top:5', 'top:37', 'top:333', 'pct:1', 'pct:37', 'pct:90']) assert.ok(ok(good), good);
  for (const bad of ['top:4', 'top:334', 'pct:0', 'pct:91', 'pct:1.5', 'top:-5', 'top:1e2', 'all', 'top:', undefined, ['top:5']]) assert.ok(!ok(bad), String(bad));
  assert.ok(ok('top:5', 3), 'a tiny leaderboard still allows the minimum');
  assert.ok(!ok('top:6', 3));
  const people = Array.from({ length: 371 }, (_, i) => entry(i + 1, 1000 - i));
  assert.equal(pickAudience(people, 'pct:1').length, 4, '3.71 rounds up');
});
test('preview: matches what the daily payouts really pay', () => {
  const people = Array.from({ length: 40 }, (_, i) => entry(i + 1, 400 - 9 * i));
  const { ledger, clock, snap, give } = makeLedger();
  snap(...people);
  give(10_003, { days: 7, audience: 'pct:60', cut: 100 });
  for (let day = 0; day < 8; day++) { clock.at += DAY; snap(...people); ledger.runPayout(1, { trailingHours: 24, capBps: 2000, excluded: new Set() }); }
  const shown = distribution(people, 'pct:60', 9903, 7, 2000);
  assert.equal(shown.length, 24);
  assert.equal(shown.reduce((n, s) => n + s.sats, 0), 9903);
  for (const s of shown) assert.equal(ledger.balance(s.identity), s.sats, s.handle);
  // Too little to go round: the last ones are listed with nothing.
  assert.equal(distribution(people, 'top:30', 60, 7, 2000).at(-1)!.sats, 0);
});
test('site: the preview shows both ends of the list, and takes no money', async () => {
  const { ledger, snap, clock, post } = makeSite();
  for (let i = 0; i < 2; i++) { clock.at += DAY; snap(...Array.from({ length: 50 }, (_, i) => entry(i + 1, 100 - i))); }
  const preview = async (audience: string, sats = 50_000) => { const res = await post('/api/preview', { sats, days: 7, audience, coordinator: 'shrincs' }); return { status: res.status, body: await res.json() as any }; };
  const { body } = await preview('top:45');
  assert.deepEqual([body.pot, body.people, body.skipped, body.unpaid], [49_000, 45, 35, 0]);
  assert.deepEqual([...body.top, ...body.bottom].map((r: { rank: number }) => r.rank), [1, 2, 3, 4, 5, 41, 42, 43, 44, 45]);
  assert.ok(body.top[0].sats > body.bottom[4].sats);
  assert.equal((await preview('top:8')).body.top.length, 8, 'a short list is shown whole');
  assert.equal((await preview('top:46')).status, 400);
  // Someone who waived is listed with nothing, and the next in line joins the group.
  ledger.waive({ identity: 'github:3', handle: 'u3' });
  const after = (await preview('top:8')).body;
  assert.equal(after.people, 8);
  assert.equal(after.unpaid, 0);
  assert.deepEqual(after.top.map((r: { handle: string }) => r.handle), ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9']);
  assert.deepEqual(after.top[2], { rank: 3, handle: 'u3', sats: 0, waived: true });
  assert.equal(after.top.reduce((n: number, r: { sats: number }) => n + r.sats, 0), 49_000);
  ledger.waive({ identity: 'github:20', handle: 'u20' });
  assert.equal((await preview('top:40')).body.skippedWaived, 1);
  assert.equal((await preview('pct:99')).status, 400);
  assert.equal((await preview('top:5', 10)).status, 400);
  assert.equal(ledger.openDonations().length, 0);
});

test('waiving: their part goes to the others, earned money stays, and it is locked for 90 days', () => {
  const { ledger, clock, snap, give } = makeLedger();
  const day = () => { give(900); clock.at += DAY; snap(entry(1, 20), entry(2, 10)); return ledger.runPayout(1, { trailingHours: 24, capBps: 10_000, excluded: new Set() }); };
  const balances = () => [ledger.balance('github:1'), ledger.balance('github:2')];
  snap(entry(1, 20), entry(2, 10));
  day(); assert.deepEqual(balances(), [600, 300]);
  const one = { identity: 'github:1', handle: 'u1' };
  clock.at += 1;
  ledger.waive(one);
  assert.throws(() => ledger.waive(one), /already waived/);
  day(); assert.deepEqual(balances(), [600, 1200]);
  assert.deepEqual((ledger.payoutRecord(2)!.waived as { identity: string }[]).map((w) => w.identity), ['github:1']);
  assert.equal(ledger.payoutRecord(1)!.waived.length, 0);
  clock.at = ledger.waiver('github:1')!.locked_until - 1;
  assert.throws(() => ledger.endWaiver('github:1'), /cannot be undone until/);
  clock.at += 1;
  ledger.endWaiver('github:1');
  assert.equal(ledger.waiver('github:1'), undefined);
  ledger.waive(one);
});
test('site: runners waive for themselves, the administrator for anyone', async () => {
  const { ledger, snap, req, post, login } = makeSite();
  snap(entry(1, 10), entry(2, 5));
  const me = await login('id=1&handle=u1'), boss = await login('id=99&handle=boss');
  const form = (o: Record<string, string>) => new URLSearchParams(o);
  assert.match(await (await req('/withdraw', { headers: { cookie: me } })).text(), /cannot be undone for 90 days/);
  assert.equal((await post('/waive/start', form({}), { cookie: me })).status, 400);
  assert.equal((await post('/waive/start', form({ agree: 'yes' }), { cookie: await login('id=55&handle=nobody') })).status, 400);
  assert.equal(ledger.waivers().length, 0);
  assert.equal((await post('/waive/start', form({ agree: 'yes' }), { cookie: me })).status, 303);
  assert.match(await (await req('/withdraw', { headers: { cookie: me } })).text(), /You waived all rewards/);
  assert.equal((await post('/waive/end', form({}), { cookie: me })).status, 400);
  assert.match(await (await req('/c/shrincs')).text(), /waived<\/small>/);

  const admin = async (action: string, o: Record<string, string>, cookie = boss) => (await post(`/dashboard/waivers/${action}`, form(o), { cookie })).status;
  assert.equal(await admin('start', { account: 'u2' }, me), 403);
  assert.equal(await admin('start', { account: 'U2' }), 303);
  assert.equal(await admin('start', { account: 'stranger' }), 400);
  assert.equal(await admin('start', { account: 'github:500' }), 400, 'needs a name');
  assert.equal(await admin('start', { account: 'github:500', name: 'late-joiner' }), 303);
  assert.equal(await admin('end', { account: 'github:2' }), 400, 'locked for the administrator too');
  assert.deepEqual(ledger.waivers().map((w) => [w.identity, w.by_admin]).sort(), [['github:1', 0], ['github:2', 1], ['github:500', 1]]);
});
