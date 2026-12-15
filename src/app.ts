import { createHash } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import QRCode from 'qrcode';
import { authRoutes, signInWith } from './auth.ts';
import { config } from './config.ts';
import { checkUrl } from './coordinators/fetch.ts';
import { parseDonor } from './donor.ts';
import { fetchBoard as fetchBoardLive, type FetchBoard } from './coordinators/index.ts';
import type { Entry } from './coordinators/types.ts';
import { makeUser } from './identity.ts';
import { takeSnapshot } from './jobs.ts';
import { LedgerError, type Coordinator, type Ledger, type Rules } from './ledger.ts';
import * as pages from './pages.ts';
import type { Payments } from './payments/index.ts';
import { decodeInvoice } from './payments/invoice.ts';
import { getUser, setUser } from './session.ts';
import { checkDonation } from './settle.ts';
import { isAdmin } from './site-config.ts';
import { audienceProblem, distribution } from './split.ts';

const INVOICE_TTL = 900;
// Blocks take time, so a Bitcoin address stays open for a day.
const ONCHAIN_TTL = 86_400;

function clientIp(c: Context): string {
  if (config.trustProxy) return c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
  return getConnInfo(c).remote.address ?? 'unknown';
}
export function createApp(ledger: Ledger, payments: Payments, { site = config.site, fetchBoard = fetchBoardLive as FetchBoard } = {}) {
  const { receiver, payer } = payments;
  const testMode = payments.funds === 'test';

  const hits = new Map<string, { count: number; resetAt: number }>();
  function limited(key: string, max: number, windowMs = 60_000): boolean {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    const hit = hits.get(key);
    if (!hit || hit.resetAt < now) { hits.set(key, { count: 1, resetAt: now + windowMs }); return false; }
    return ++hit.count > max;
  }

  const rules: Rules = { trailingHours: site.trailingHours, excluded: site.excluded, capBps: config.capBps };
  pages.setSite({ ...site, cutPercent: site.cutBps / 100, isAdmin: (user) => isAdmin(site, user), signInWith });
  const app = new Hono();

  app.use(async (c, next) => {
    await next();
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (config.production) c.header('Strict-Transport-Security', 'max-age=31536000');
  });
  // Every change needs a same-origin request, so other sites cannot act for a signed-in user.
  app.use(async (c, next) => {
    if (c.req.method === 'POST' && c.req.header('origin') !== config.baseUrl) return c.text('Cross-site request refused', 403);
    await next();
  });
  app.use(bodyLimit({ maxSize: 16_384 }));
  app.use('/static/*', async (c, next) => { await next(); c.header('Cache-Control', 'no-cache'); });
  app.use('/static/*', serveStatic({ root: './public', rewriteRequestPath: (p) => p.replace(/^\/static/, '') }));
  app.get('/healthz', (c) => c.text('ok'));
  app.route('/', authRoutes({ testMode, home: (user) => isAdmin(site, user) ? '/dashboard' : '/withdraw' }));

  const limits = () => {
    const now = (key: 'minDonationSats' | 'maxDonationSats' | 'minOnchainSats' | 'minDays' | 'maxDays' | 'minRunners' | 'minPercent' | 'maxPercent') => ledger.setting(key) ?? site[key];
    return { minDonation: now('minDonationSats'), maxDonation: now('maxDonationSats'), minOnchain: now('minOnchainSats'), minDays: now('minDays'), maxDays: now('maxDays'), minRunners: now('minRunners'), minPercent: now('minPercent'), maxPercent: now('maxPercent') };
  };
  const qr = async (text: string) => `data:image/svg+xml;base64,${Buffer.from(await QRCode.toString(text, { type: 'svg', margin: 2, errorCorrectionLevel: 'L' })).toString('base64')}`;

  // Rankings change once an hour at most, so a minute-old copy is fine for display.
  const views = new Map<number, { at: number; view: pages.BoardView }>();
  const boardView = (c: Coordinator): pages.BoardView => {
    const cached = views.get(c.id);
    if (cached && Date.now() - cached.at < 60_000 && !testMode) return cached.view;
    const latest = ledger.latestSnapshot(c.id);
    const confirmed = ledger.confirmed(c.id, rules);
    const plan = confirmed.ready ? ledger.preview(c.id, confirmed.people, rules.capBps) : undefined;
    const view = { takenAt: latest?.taken_at, entries: latest ? ledger.entries(latest.board_id).filter((e) => !site.excluded.has(e.identity)) : [], confirmed, next: plan?.shares ?? [], waived: new Set(ledger.waivers().map((w) => w.identity)) };
    views.set(c.id, { at: Date.now(), view });
    return view;
  };
  /** The ranking donations are judged by: confirmed scores, or current ones until there is enough history. */
  const ranking = (c: Coordinator) => { const { confirmed, entries, waived } = boardView(c); return (confirmed.ready ? confirmed.people : entries.filter((e) => e.score > 0)).filter((e) => !waived.has(e.identity)); };
  const choice = (): pages.Choice => ({ limits: limits(), size: (c) => ranking(c).length });
  const onBoard = (test: (e: Entry) => boolean) => [...new Map(listed().flatMap((x) => boardView(x).entries).filter(test).map((e) => [e.identity, e])).values()];
  const listed = () => ledger.coordinators('active', 'paused');

  app.get('/', (c) => {
    const coordinators = listed();
    const featured = coordinators.find((x) => x.status === 'active');
    return c.html(pages.home({ user: getUser(c), open: !!receiver, choice: choice(), pool: ledger.pool(), totals: ledger.totals(), coordinators, featured: featured && { coordinator: featured, board: boardView(featured) } }));
  });

  // Coordinators

  const summary = (coordinator: Coordinator): pages.CoordinatorSummary => ({ coordinator, board: boardView(coordinator), totals: ledger.coordinatorTotals(coordinator.id) });
  app.get('/coordinators', (c) => c.html(pages.coordinators({ user: getUser(c), list: listed().map(summary) })));
  app.get('/coordinators/new', (c) => c.html(pages.submitCoordinator({ user: getUser(c), values: {} })));
  app.post('/coordinators/new', async (c) => {
    const form = await c.req.parseBody();
    const text = (key: string, max: number) => String(form[key] ?? '').trim().slice(0, max + 1);
    const values = { name: text('name', 60), url: text('url', 300), description: text('description', 300), endpoint: text('endpoint', 500), contact: text('contact', 200) };
    const again = (error: string, status: 400 | 429 = 400) => c.html(pages.submitCoordinator({ user: getUser(c), values, error }), status);
    if (limited(`submit:${clientIp(c)}`, 10, 3_600_000)) return again('Too many attempts. Try again in an hour.', 429);
    if (!values.name || !values.url || !values.description || !values.endpoint || !values.contact) return again('Please fill in every field.');
    if (values.name.length > 60 || values.url.length > 300 || values.description.length > 300 || values.endpoint.length > 500 || values.contact.length > 200) return again('One of the fields is too long.');
    let people: number;
    try {
      values.url = checkUrl(values.url).href;
      values.endpoint = checkUrl(values.endpoint).href;
      try { people = (await fetchBoard({ adapter: 'json', endpoint: values.endpoint })).entries.length; }
      catch (err) { throw new LedgerError(`We could not read the leaderboard: ${(err as Error).message}.`); }
      ledger.submitCoordinator(values);
    } catch (err) { return again((err as Error).message); }
    return c.html(pages.message('Thank you, your coordinator was submitted', `We read ${pages.num(people)} people from the leaderboard. It will be listed once the site administrator has reviewed it.`));
  });
  app.get('/c/:slug', (c) => {
    const coordinator = ledger.coordinator(c.req.param('slug'));
    if (!coordinator || (coordinator.status !== 'active' && coordinator.status !== 'paused')) return c.notFound();
    return c.html(pages.coordinator({ user: getUser(c), choice: choice(), open: !!receiver && coordinator.status === 'active', ...summary(coordinator), payouts: ledger.payouts(10, coordinator.id), donations: ledger.paidDonations(10, coordinator.id) }));
  });

  // Donate

  /** Check the part of the form that decides who gets what. */
  const readGift = async (c: Context) => {
    const { sats, days, audience, coordinator: slug, name, url } = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const l = limits();
    const refuse = (error: string, link?: { text: string; href: string }) => ({ error, link });
    if (typeof sats === 'number' && sats > l.maxDonation) return refuse(`Feed the Swarm is in beta, so donations are limited to ${pages.num(l.maxDonation)} sats for now. To give more, please get in touch:`, pages.contact());
    if (typeof sats !== 'number' || !Number.isSafeInteger(sats) || sats < l.minDonation) return refuse(`Enter between ${pages.num(l.minDonation)} and ${pages.num(l.maxDonation)} sats.`);
    if (typeof days !== 'number' || !Number.isInteger(days) || days < l.minDays || days > l.maxDays) return refuse(`Choose between ${l.minDays} and ${l.maxDays} days.`);
    const coordinator = typeof slug === 'string' ? ledger.coordinator(slug) : undefined;
    if (coordinator?.status !== 'active') return refuse('That coordinator is not taking donations right now.');
    const ranked = ranking(coordinator);
    const problem = audienceProblem(audience, ranked.length, l);
    if (problem) return refuse(problem);
    return { sats, days, audience: audience as string, coordinator, ranked, name, url, cutSats: Math.floor((sats * site.cutBps) / 10_000) };
  };

  const ENDS = 5;
  app.post('/api/preview', async (c) => {
    if (limited(`preview:${clientIp(c)}`, 60)) return c.json({ error: 'Too many previews. Wait a minute and try again.' }, 429);
    const gift = await readGift(c);
    if ('error' in gift) return c.json(gift, 400);
    const { sats, cutSats, days, ranked } = gift;
    if (!ranked.length) return c.json({ error: 'This leaderboard has not been saved yet, so there is nothing to preview.' }, 400);
    const pot = sats - cutSats;
    const shares = distribution(ranked, gift.audience, pot, days, rules.capBps);
    // People who waived keep their place in the list, with nothing. The others move up to fill the group.
    const { confirmed, entries, waived } = boardView(gift.coordinator);
    const everyone = confirmed.ready ? confirmed.people : entries;
    const paid = new Map(shares.map((s) => [s.identity, s.sats]));
    const rows = everyone.slice(0, everyone.findLastIndex((e) => paid.has(e.identity)) + 1)
      .map((e, i) => ({ rank: i + 1, handle: e.handle, sats: paid.get(e.identity) ?? 0, waived: waived.has(e.identity) }));
    const skipped = rows.length > ENDS * 2 + 1 ? rows.length - ENDS * 2 : 0;
    const skippedWaived = skipped ? rows.slice(ENDS, -ENDS).filter((r) => r.waived).length : 0;
    return c.json({ pot, days, people: shares.length, unpaid: shares.filter((s) => !s.sats).length, skippedWaived, top: skipped ? rows.slice(0, ENDS) : rows, skipped, bottom: skipped ? rows.slice(-ENDS) : [] });
  });

  app.post('/api/donations', async (c) => {
    if (!receiver) return c.json({ error: 'Donations are not open yet.' }, 503);
    const gift = await readGift(c);
    if ('error' in gift) return c.json(gift, 400);
    const { sats, days, audience, coordinator, name, url, cutSats } = gift;
    const { minOnchain } = limits();
    let donor: ReturnType<typeof parseDonor>;
    try { donor = parseDonor(name, url); } catch (err) { return c.json({ error: (err as Error).message }, 400); }
    if (limited(`donate:${clientIp(c)}`, 10)) return c.json({ error: 'Too many invoices. Wait a minute and try again.' }, 429);
    const waiting = ledger.openDonations();
    if (waiting.filter((d) => !d.address).length >= 1000) return c.json({ error: 'Too many open invoices right now. Try again in a few minutes.' }, 503);
    try {
      // Addresses stay open far longer than invoices, so they get their own limit. Past it, Lightning still works.
      const onchainTtl = sats >= minOnchain && waiting.filter((d) => d.address).length < 500 ? ONCHAIN_TTL : undefined;
      const inv = await receiver.receive.createInvoice(sats, `Feed the Swarm: ${coordinator.name}`, INVOICE_TTL, onchainTtl);
      const id = ledger.addDonation({ coordinatorId: coordinator.id, days, audience, sats, cutSats, provider: receiver.name, donor }, inv);
      const uri = `lightning:${inv.invoice}`;
      const btc = (sats / 1e8).toFixed(8);
      const bitcoin = inv.onchain && `bitcoin:${inv.onchain.address}?amount=${btc}`;
      return c.json({
        id, sats, btc,
        lightning: { text: inv.invoice, uri, qr: await qr(uri.toUpperCase()), expiresAt: inv.expiresAt },
        onchain: bitcoin && { text: inv.onchain!.address, uri: bitcoin, qr: await qr(bitcoin), expiresAt: inv.onchain!.expiresAt },
      });
    } catch (err) {
      console.error('create invoice:', String(err));
      return c.json({ error: 'The payment provider did not answer. Try again shortly.' }, 502);
    }
  });

  const lastCheck = new Map<string, number>();
  app.get('/api/donations/:id', async (c) => {
    const donation = ledger.donation(c.req.param('id'));
    if (!donation) return c.json({ error: 'Not found' }, 404);
    if (!donation.paid_at && Date.now() - (lastCheck.get(donation.id) ?? 0) > 2000) {
      if (lastCheck.size > 5000) lastCheck.clear();
      lastCheck.set(donation.id, Date.now());
      await checkDonation(ledger, payments, donation);
    }
    const { paid_at, seen_at } = ledger.donation(donation.id)!;
    return c.json({ paid: !!paid_at, confirming: !paid_at && !!seen_at });
  });

  // Withdraw

  const withdrawPage = (c: Context, error?: string) => {
    const user = getUser(c);
    const ranks = user ? listed().flatMap((coordinator) => {
      const { confirmed, entries } = boardView(coordinator);
      const now = entries.findIndex((e) => e.identity === user.identity);
      const place = confirmed.ready ? confirmed.people.findIndex((e) => e.identity === user.identity) : -1;
      return now < 0 ? [] : [{ coordinator, score: entries[now]!.score, place: place < 0 ? undefined : place + 1 }];
    }) : [];
    return c.html(pages.withdraw({
      user, error, open: !!payer, network: payer?.network, ranks, waiver: user && ledger.waiver(user.identity), lockDays: limits().maxDays, now: ledger.now(),
      balance: user ? ledger.balance(user.identity) : 0, history: user ? ledger.withdrawals(user.identity) : [],
    }), error ? 400 : 200);
  };
  app.get('/withdraw', (c) => withdrawPage(c));
  app.post('/waive/:action{start|end}', async (c) => {
    const user = getUser(c);
    if (!user) return c.redirect('/withdraw', 303);
    try {
      if (c.req.param('action') === 'end') ledger.endWaiver(user.identity);
      else {
        if ((await c.req.parseBody()).agree !== 'yes') throw new LedgerError('Tick the box to confirm that you want to waive all rewards.');
        // Anyone can make accounts, so only those with rewards to waive are recorded.
        if (!onBoard((e) => e.identity === user.identity).length && !ledger.balance(user.identity)) throw new LedgerError('This account is not on any leaderboard we follow, so there is nothing to waive.');
        ledger.waive(user, { lockDays: limits().maxDays });
      }
    } catch (err) { if (err instanceof LedgerError) return withdrawPage(c, err.message); throw err; }
    views.clear();
    return c.redirect('/withdraw', 303);
  });
  app.post('/withdraw', async (c) => {
    const user = getUser(c);
    if (!user) return c.redirect('/withdraw', 303);
    if (!payer) return withdrawPage(c, 'Withdrawals are not open yet.');
    if (limited(`withdraw:${user.identity}`, 6)) return withdrawPage(c, 'Too many attempts. Wait a minute and try again.');
    const form = await c.req.parseBody();
    let id: string, inv: ReturnType<typeof decodeInvoice>;
    try {
      inv = decodeInvoice(String(form.invoice ?? ''), payer.network);
      if (inv.sats < site.minWithdrawalSats) throw new LedgerError(`The smallest withdrawal is ${pages.num(site.minWithdrawalSats)} sats.`);
      if (inv.expiresAt < Date.now() + 60_000) throw new LedgerError('That invoice has expired or is about to. Create a new one.');
      id = ledger.startWithdrawal(user, inv, payer.name, site.withdrawalCooldownMinutes);
    } catch (err) { return withdrawPage(c, (err as Error).message); }
    // Most payments land in seconds. Slower ones finish in the background and show as settling.
    const payment = payer.payout.pay({ id, invoice: inv.invoice, paymentHash: inv.paymentHash, sats: inv.sats }).then((r) => { ledger.settleWithdrawal(id, r); }).catch((err) => console.error('withdrawal:', String(err)));
    await Promise.race([payment, new Promise((done) => setTimeout(done, 8000).unref())]);
    return c.redirect('/withdraw', 303);
  });

  // Administrator

  const localPassword = !config.production && testMode ? site.dashboardPassword : '';
  const digest = (text: string) => createHash('sha256').update(text).digest();
  app.use('/dashboard/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    // Local shortcut. Passwords in addresses end up in logs and history, so it never works in production or with real money.
    const pass = c.req.query('pass');
    if (pass !== undefined && localPassword && site.admin && !limited(`pass:${clientIp(c)}`, 10) && digest(pass).equals(digest(localPassword))) {
      setUser(c, makeUser('github', site.admin.githubId, site.admin.github));
      return c.redirect('/dashboard');
    }
    const user = getUser(c);
    if (!isAdmin(site, user)) return c.html(pages.forbidden(user), 403);
    await next();
  });
  app.get('/dashboard', (c) => c.html(pages.dashboard({
    dummy: testMode ? ledger.dummyCounts() : undefined, cleared: c.req.query('cleared') !== undefined,
    waivers: ledger.waivers(), now: ledger.now(),
    limits: limits(), hidden: ledger.hiddenDonors(), saved: c.req.query('saved') !== undefined,
    user: getUser(c)!, accounts: ledger.accounts(), receiver: receiver?.name, payer: payer?.name, openInvoices: ledger.openDonations().length,
    coordinators: ledger.coordinators('pending', 'active', 'paused').map((x) => ({ ...x, takenAt: ledger.latestSnapshot(x.id)?.taken_at })),
    pending: ledger.pendingWithdrawals(), payouts: ledger.payouts(10), donations: ledger.paidDonations(20), withdrawals: ledger.withdrawals(undefined, 20),
  })));
  app.post('/dashboard/limits', async (c) => {
    const form = await c.req.parseBody();
    const amount = (key: string) => Number(String(form[key] ?? '').replaceAll(',', ''));
    const minDonation = amount('minDonation'), maxDonation = amount('maxDonation'), minOnchain = amount('minOnchain');
    const whole = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
    if (!whole(maxDonation, 1, 100_000_000) || !whole(minDonation, 1, maxDonation) || !whole(minOnchain, 1000, 100_000_000)) return c.html(pages.message('Nothing was changed', 'The smallest donation cannot be more than the largest, the largest cannot be more than 100,000,000 sats, and the on-chain minimum must be at least 1,000 sats.'), 400);
    const minRunners = amount('minRunners'), minPercent = amount('minPercent'), maxPercent = amount('maxPercent');
    const minDays = amount('minDays'), maxDays = amount('maxDays');
    if (!whole(maxDays, 1, 365) || !whole(minDays, 1, maxDays)) return c.html(pages.message('Nothing was changed', 'The payout time must be from 1 to 365 days, with the shortest no longer than the longest.'), 400);
    if (!whole(minRunners, 1, 10_000) || !whole(maxPercent, 1, 100) || !whole(minPercent, 1, maxPercent)) return c.html(pages.message('Nothing was changed', 'The fewest runners must be from 1 to 10,000. The shares must be whole percentages from 1 to 100, with the smallest no larger than the largest.'), 400);
    for (const [key, value] of Object.entries({ minDays, maxDays, minRunners, minPercent, maxPercent })) ledger.saveSetting(key, value);
    ledger.saveSetting('minDonationSats', minDonation);
    ledger.saveSetting('maxDonationSats', maxDonation);
    ledger.saveSetting('minOnchainSats', minOnchain);
    return c.redirect('/dashboard?saved', 303);
  });
  app.post('/dashboard/waivers/:action{start|end}', async (c) => {
    const form = await c.req.parseBody();
    const account = String(form.account ?? '').trim().replace(/^@/, ''), name = String(form.name ?? '').trim();
    try {
      if (c.req.param('action') === 'end') ledger.endWaiver(account);
      else {
        const found = onBoard((e) => e.identity === account || e.handle.toLowerCase() === account.toLowerCase());
        if (found.length > 1) throw new LedgerError(`Several accounts are called ${account}. Use an id instead: ${found.map((e) => e.identity).join(', ')}.`);
        const [, platform, id] = /^(github|x|nostr):(.+)$/.exec(account) ?? [];
        if (!found[0] && !platform) throw new LedgerError(`${account || 'That account'} is not on any leaderboard. To add someone else, use an id such as github:123 and a name.`);
        let user = found[0] as { identity: string; handle: string } | undefined;
        try { user ??= makeUser(platform, id, name); } catch (err) { throw new LedgerError(`That account could not be added: ${(err as Error).message}.`); }
        ledger.waive({ identity: user.identity, handle: user.handle }, { byAdmin: true, lockDays: limits().maxDays });
      }
    } catch (err) { if (err instanceof LedgerError) return c.html(pages.message('Nothing was changed', err.message), 400); throw err; }
    views.clear();
    return c.redirect('/dashboard#waivers', 303);
  });
  app.post('/dashboard/dummy/clear', (c) => {
    if (!testMode) return c.notFound();
    ledger.clearDummy();
    views.clear();
    return c.redirect('/dashboard?cleared', 303);
  });
  app.post('/dashboard/donors/:id/:action{hide|show}', (c) => {
    const hide = c.req.param('action') === 'hide';
    ledger.hideDonor(c.req.param('id'), hide);
    return c.redirect(hide ? '/donors' : '/dashboard', 303);
  });
  const actions = { approve: ['pending', 'active'], reject: ['pending', 'rejected'], pause: ['active', 'paused'], resume: ['paused', 'active'] } as const;
  app.post('/dashboard/coordinators/:id{[0-9]+}/:action{approve|reject|pause|resume}', async (c) => {
    const id = Number(c.req.param('id'));
    const action = c.req.param('action') as keyof typeof actions;
    const [from, to] = actions[action];
    const changed = ledger.setCoordinatorStatus(id, from, to);
    views.delete(id);
    if (changed && action === 'approve') await takeSnapshot(ledger, ledger.coordinator(id)!, fetchBoard);
    return c.redirect('/dashboard', 303);
  });

  app.get('/donors', (c) => {
    const asked = c.req.query('period') ?? 'all';
    const period = Object.hasOwn(pages.PERIODS, asked) ? asked as pages.Period : 'all';
    const { days } = pages.PERIODS[period];
    return c.html(pages.donors({ user: getUser(c), period, totals: ledger.donorTotals(), donors: ledger.topDonors(days ? ledger.now() - days * 86_400_000 : 0) }));
  });
  app.get('/about', (c) => c.html(pages.about(getUser(c))));

  // Public records

  app.get('/ledger', (c) => c.html(pages.ledger({
    user: getUser(c), totals: ledger.totals(), pool: ledger.pool(), donations: ledger.paidDonations(), payouts: ledger.payouts(), withdrawals: ledger.withdrawals(),
  })));
  app.get('/payouts/:file{[0-9]+\\.json}', (c) => {
    const record = ledger.payoutRecord(parseInt(c.req.param('file'), 10));
    return record ? c.json(record) : c.json({ error: 'Not found' }, 404);
  });
  app.get('/snapshots/:file{[0-9]+\\.json}', (c) => {
    const snapshot = ledger.snapshot(parseInt(c.req.param('file'), 10));
    return snapshot ? c.json(snapshot) : c.json({ error: 'Not found' }, 404);
  });

  app.notFound((c) => c.html(pages.message('Page not found', 'There is nothing at this address.'), 404));
  app.onError((err, c) => { console.error(err); return c.html(pages.message('Something went wrong', 'Please try again in a moment.'), 500); });
  return app;
}
