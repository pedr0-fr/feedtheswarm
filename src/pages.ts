import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { html } from 'hono/html';
import { config } from './config.ts';
import type { Entry } from './coordinators/types.ts';
import { platformName, platformOf, profileUrl, type Platform, type User } from './identity.ts';
import type { Confirmed, Coordinator, Ledger, TopDonor, Waiver, Withdrawal } from './ledger.ts';
import { audienceLabel, maxRunners, type AudienceLimits, type Share } from './split.ts';

type Html = ReturnType<typeof html>;
export interface BoardView { takenAt?: number; entries: Entry[]; confirmed: Confirmed; next: Share[]; waived: Set<string> }

/** Changes with the scripts and styles, so no browser runs an old copy against a new page. */
const VERSION = ['theme.js', 'style.css', 'site.js'].reduce((hash, file) => hash.update(readFileSync(new URL(`../public/${file}`, import.meta.url))), createHash('sha256')).digest('hex').slice(0, 10);

const SHOWN = 20;
export const num = (n: number) => n.toLocaleString('en-US');
const points = (score: number) => (score / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (t: number) => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const date = (t: number) => new Date(t).toISOString().slice(0, 10);
const plural = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? '' : 's'}`;
const span = (hours: number) => hours % 24 ? plural(hours, 'hour') : plural(hours / 24, 'day');
const person = (u: User) => html`<a href="${profileUrl(u)}" rel="noopener nofollow">${u.handle}</a>`;
const audienceText = (a: string) => audienceLabel(a).replace(/^t/, 'T');

interface Site {
  cutPercent: number; trailingHours: number; snapshotMinutes: number;
  minWithdrawalSats: number; withdrawalCooldownMinutes: number; excluded: Set<string>; founderX: string;
  isAdmin: (user?: User) => boolean; signInWith: Platform[];
}
let site: Site = { cutPercent: 0, trailingHours: 0, snapshotMinutes: 0, minWithdrawalSats: 0, withdrawalCooldownMinutes: 0, excluded: new Set(), founderX: '', isAdmin: () => false, signInWith: [] };
/** Where donors with larger amounts can reach the founder. */
export const contact = () => site.founderX ? { text: `@${site.founderX} on X`, href: `https://x.com/${site.founderX}` } : { text: 'GitHub', href: 'https://github.com/pedr0-fr/feedtheswarm/issues' };
/** Set once at startup. */
export const setSite = (value: Site) => { site = value; };

function layout(title: string, body: Html, user?: User) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="Donate bitcoin to the people whose AI agents do open, scored work.">
<meta name="color-scheme" content="dark light">
<script src="/static/theme.js?v=${VERSION}"></script>
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/static/style.css?v=${VERSION}">
<script src="/static/site.js?v=${VERSION}" defer></script>
</head>
<body>
<header><a class="brand" href="/">Feed the Swarm</a><nav>${site.isAdmin(user) ? html`<a href="/dashboard">Dashboard</a>` : ''}<a href="/coordinators">Swarm coordinators</a><a href="/donors">Hall of fame</a><a href="/about">About</a><a href="/ledger">Ledger</a><a href="/withdraw">${user ? user.handle : 'Withdraw'}</a><button type="button" id="theme" role="switch" aria-checked="true" aria-label="Dark mode" title="Dark mode" hidden><span><svg class="moon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.8A6 6 0 0 1 6.2 2.5a6 6 0 1 0 7.3 7.3z" fill="currentColor"/></svg><svg class="sun" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M13 3l-1.4 1.4M4.4 11.6 3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span></button></nav></header>
<main>${body}</main>
<footer>${site.founderX ? html`<a class="icon" href="https://x.com/${site.founderX}" rel="noopener" aria-label="Founder on X" title="Founder on X"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg></a>` : ''}<a class="icon" href="https://github.com/pedr0-fr/feedtheswarm" rel="noopener" aria-label="Source code on GitHub" title="Source code on GitHub"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a></footer>
</body>
</html>`;
}

export const message = (title: string, text: string) => layout(title, html`<h1>${title}</h1><p>${text}</p><p><a href="/">Back to the start</a></p>`);

/** An amount with thousands separators. Number inputs cannot show them, so site.js keeps the commas in place. */
const satsInput = (id: string, value: number, name = id) => html`<input id="${id}" name="${name}" class="sats" inputmode="numeric" autocomplete="off" pattern="[0-9,]+" title="A whole number" value="${num(value)}" required>`;

const limit = (label: string, id: string, value: number, name: string) => html`<div><label for="${id}">${label}</label>${satsInput(id, value, name)}</div>`;

export interface Choice { limits: AudienceLimits & { minDonation: number; minDays: number; maxDays: number }; size: (c: Coordinator) => number }

function donateForm(open: boolean, { limits, size }: Choice, coordinators: Coordinator[]) {
  if (!open || !coordinators.length) return html`<div class="donate"><h2>Donations are closed</h2><p>Leaderboards are being recorded. Payments are not switched on right now.</p></div>`;
  const min = limits.minDonation;
  return html`<div class="donate">
    <form id="donate" data-cut="${site.cutPercent}" data-min-runners="${limits.minRunners}" data-min-percent="${limits.minPercent}" data-max-percent="${limits.maxPercent}">
      <label for="coordinator">Coordinator</label>
      <select id="coordinator" ${coordinators.length === 1 ? 'disabled' : ''}>${coordinators.map((c) => html`<option value="${c.slug}" data-size="${size(c)}" data-max="${maxRunners(size(c), limits)}">${c.name}</option>`)}</select>
      <label for="sats">Sats (at least ${num(min)})</label>
      ${satsInput('sats', Math.max(min, 10_000))}
      <label for="audience">Who gets it: the top</label>
      <div class="copy"><input id="audience" type="number" inputmode="numeric" step="1" value="10" required aria-describedby="audience-hint"><select id="audience-kind" aria-label="Runners or percent"><option value="top">runners</option><option value="pct">% of all</option></select></div>
      <p class="muted" id="audience-hint"></p>
      <label for="days">Paid out over days (${limits.minDays} to ${limits.maxDays})</label>
      <input id="days" type="number" inputmode="numeric" min="${limits.minDays}" max="${limits.maxDays}" step="1" value="${Math.min(limits.maxDays, Math.max(limits.minDays, 7))}" required>
      <label for="donor-name">Your name (optional)</label>
      <input id="donor-name" maxlength="40" autocomplete="nickname" aria-describedby="donor-hint">
      <label for="donor-url">Your link (optional)</label>
      <input id="donor-url" maxlength="200" inputmode="url" autocomplete="url" placeholder="example.com" aria-describedby="donor-hint">
      <p class="muted" id="donor-hint">Shown in the <a href="/donors">hall of fame</a>. Leave empty to stay anonymous.</p>
      <p class="muted" id="estimate"></p>
      <button type="button" id="preview-open">Preview who gets what</button>
      <button class="primary">Donate</button>
    </form>
    <p id="status" role="status"></p>
    <noscript><p>Donating needs JavaScript to show the invoice.</p></noscript>
    <dialog id="preview" aria-labelledby="preview-title">
      <div class="title"><h2 id="preview-title">Who gets what</h2><button type="button" id="preview-close">Close</button></div>
      <p id="preview-summary"></p>
      <table><thead><tr><th>Rank</th><th>Runner</th><th class="n">Share</th><th class="n">Sats</th></tr></thead><tbody id="preview-rows"></tbody></table>
      <p class="error" id="preview-warning"></p>
      <p class="muted">An estimate from today’s ranking. Scores change, so each daily payout can differ.</p>
    </dialog>
    <dialog id="checkout" aria-labelledby="due">
      <div class="title"><h2 id="due"></h2><button type="button" id="close">Close</button></div>
      <div id="paying">
        <div class="tabs" id="methods"><button type="button" data-method="lightning">Lightning</button><button type="button" data-method="onchain">On-chain</button></div>
        <a id="pay"><img id="qr" alt="Payment QR code" width="240" height="240"></a>
        <label for="pay-text" id="pay-label"></label>
        <div class="copy"><input id="pay-text" readonly spellcheck="false"><button type="button" id="copy">Copy</button></div>
        <p class="muted" id="pay-note"></p>
      </div>
      <p id="pay-status" role="status"></p>
    </dialog>
  </div>`;
}

function boardSection(c: Coordinator, b: BoardView, title: string) {
  if (!b.takenAt) return html`<section><h2>${title}</h2><p>The first copy of this leaderboard has not been saved yet. Donations made now are paid out once there is enough history.</p></section>`;
  const { confirmed } = b;
  const low = new Map(confirmed.ready ? confirmed.people.map((p) => [p.identity, p.score]) : []);
  const next = new Map(b.next.map((s) => [s.identity, s.sats]));
  const rows = confirmed.ready ? confirmed.people : b.entries;
  const current = new Map(b.entries.map((e) => [e.identity, e.score]));
  return html`<section>
  <h2>${title}</h2>
  <p class="muted">From <a href="${c.url}" rel="noopener nofollow">${c.name}</a>, saved ${when(b.takenAt)}. ${confirmed.ready
    ? `Ranked by confirmed score: each person’s lowest score over the last ${span(site.trailingHours)}. The payout column is what the next daily payout would pay.`
    : confirmed.reason === 'history' ? `Payouts start after ${when(confirmed.from)}, once there are ${span(site.trailingHours)} of history to confirm scores with. Until then donations wait in the pool.`
    : 'This leaderboard has stopped updating, so payouts are on hold.'}</p>
  <div class="scroll"><table class="${confirmed.ready ? 'board' : ''}">
    <thead><tr><th>Rank</th><th>Runner</th><th class="n">Score</th>${confirmed.ready ? html`<th class="n">Confirmed</th><th class="n">Payout</th>` : ''}</tr></thead>
    <tbody>${rows.slice(0, SHOWN).map((r, i) => html`<tr><td>${i + 1}</td><td>${person(r)}${b.waived.has(r.identity) ? html` <small class="tag" title="Gave up all rewards">waived</small>` : ''}</td><td class="n">${points(current.get(r.identity) ?? 0)}</td>${confirmed.ready ? html`<td class="n">${points(low.get(r.identity)!)}</td><td class="n">${num(next.get(r.identity) ?? 0)}</td>` : ''}</tr>`)}</tbody>
  </table></div>
  <p class="muted">${num(rows.length)} people${rows.length > SHOWN ? `, first ${SHOWN} shown` : ''}.</p>
</section>`;
}

export function home(v: { user?: User; open: boolean; choice: Choice; pool: number; totals: { donated: number; paidOut: number }; coordinators: Coordinator[]; featured?: { coordinator: Coordinator; board: BoardView } }) {
  return layout('Feed the Swarm', html`
<section class="hero">
  <div>
    <h1>Fund the people behind the agent swarms</h1>
    <p>People run AI agents that do open, scored work, and pay for the compute themselves. Your donation goes to the top runners on a coordinator’s leaderboard.</p>
    <dl class="stats">
      <div><dt>In the pool</dt><dd>${num(v.pool)} <small>sats</small></dd></div>
      <div><dt>Donated</dt><dd>${num(v.totals.donated)} <small>sats</small></dd></div>
      <div><dt>Withdrawn</dt><dd>${num(v.totals.paidOut)} <small>sats</small></dd></div>
    </dl>
  </div>
  ${donateForm(v.open, v.choice, v.coordinators.filter((c) => c.status === 'active'))}
</section>
${v.featured ? boardSection(v.featured.coordinator, v.featured.board, `${v.featured.coordinator.name} leaderboard`) : ''}`, v.user);
}

export const about = (user?: User) => layout('About', html`
<h1>About</h1>
<p>Feed the Swarm lets anyone fund the people who run AI agents on open, scored work.</p>
<h2>How it works</h2>
  <ol>
    <li><strong>Donate.</strong> Choose how many runners to pay and over how many days, then pay over Lightning, or on-chain for larger amounts. No account needed.</li>
    <li><strong>Confirm.</strong> Every leaderboard is saved every ${plural(site.snapshotMinutes, 'minute')}. Only a person’s lowest score over the last ${span(site.trailingHours)} counts, so points taken away in that time are never paid for.</li>
    <li><strong>Pay out.</strong> Each day at 00:00 UTC, one day’s part of every donation is split between its runners in proportion to confirmed score. Nobody gets more than ${config.capBps / 100}% of it, unless the group is too small for that limit.</li>
    <li><strong>Withdraw.</strong> Runners sign in with the GitHub, Nostr or X account on the leaderboard and paste a Lightning invoice. They can also waive all rewards, and their part then goes to the others.</li>
  </ol>
  ${site.excluded.size ? html`<p class="muted">Never paid: ${[...site.excluded].join(', ')}. This includes the operator.</p>` : ''}
<h2>Good to know</h2>
<p>This is an independent project, not affiliated with the coordinators it lists. Donations are held by the operator until runners withdraw them, and are not refundable.${site.cutPercent ? ` The site keeps ${site.cutPercent}% of each donation to cover payment fees and running costs.` : ''}</p>`, user);

export interface CoordinatorSummary { coordinator: Coordinator; board: BoardView; totals: ReturnType<Ledger['coordinatorTotals']> }
const statusText = (c: Coordinator) => c.status === 'paused' ? 'Paused' : 'Active';

export const coordinators = (v: { user?: User; list: CoordinatorSummary[] }) => layout('Swarm coordinators', html`
<div class="title"><h1>Swarm coordinators</h1><a class="button" href="/coordinators/new">Submit a coordinator</a></div>
<p>A coordinator hands out work to people’s agents, checks the results and keeps score. Donations go to the top runners on its leaderboard.</p>
<ul class="cards">${v.list.map(({ coordinator: c, board, totals }) => html`<li class="card"><a href="/c/${c.slug}"><strong>${c.name}</strong></a>
  <p>${c.description}</p>
  <span class="muted">${statusText(c)}. ${plural(board.entries.length, 'runner')}. ${num(totals.donated)} sats donated.</span></li>`)}</ul>`, v.user);

export function coordinator(v: CoordinatorSummary & { user?: User; open: boolean; choice: Choice; payouts: ReturnType<Ledger['payouts']>; donations: ReturnType<Ledger['paidDonations']> }) {
  const c = v.coordinator;
  return layout(c.name, html`
<p><a href="/coordinators">All coordinators</a></p>
<section class="hero">
  <div><h1>${c.name}</h1><p>${c.description}</p>
  ${c.status === 'paused' ? html`<p class="notice">Donations and payouts are paused.</p>` : ''}
  <dl class="stats">
    <div><dt>Runners</dt><dd>${num(v.board.entries.length)}</dd></div>
    <div><dt>Donated</dt><dd>${num(v.totals.donated)} <small>sats</small></dd></div>
    <div><dt>Shared out</dt><dd>${num(v.totals.allocated)} <small>sats</small></dd></div>
  </dl>
  <dl class="facts">
    <dt>Status</dt><dd>${statusText(c)}</dd>
    <dt>Website</dt><dd><a href="${c.url}" rel="noopener nofollow">${c.url}</a></dd>
    <dt>Leaderboard</dt><dd><a href="${c.endpoint}" rel="noopener nofollow">${c.endpoint}</a></dd>
    <dt>Last saved</dt><dd>${v.board.takenAt ? when(v.board.takenAt) : 'Not yet'}</dd>
    <dt>Added</dt><dd>${date(c.created_at)}</dd>
  </dl></div>
  ${donateForm(v.open, v.choice, [c])}
</section>
${boardSection(c, v.board, 'Leaderboard')}
<section>
<h2>Latest payouts</h2>
${table(html`<th>Day</th><th class="n">Runners</th><th class="n">Sats</th><th>Details</th>`,
  v.payouts.map((p) => html`<tr><td>${date(p.at)}</td><td class="n">${num(p.people)}</td><td class="n">${num(p.sats)}</td><td><a href="/payouts/${p.id}.json">JSON</a></td></tr>`), 'No payouts yet.')}
<h2>Latest donations</h2>
${table(html`<th>Date</th><th>Paid to</th><th class="n">Days</th><th class="n">Sats</th>`,
  v.donations.map((d) => html`<tr><td>${date(d.paid_at!)}</td><td>${audienceText(d.audience)}</td><td class="n">${d.days}</td><td class="n">${num(d.sats)}</td></tr>`), 'No donations yet.')}
</section>`, v.user);
}

const EXAMPLE = `{
  "as_of": "2026-12-14T19:27:17Z",
  "entries": [
    { "platform": "github", "id": "583231", "handle": "octocat", "score": 1300.46 },
    { "platform": "nostr", "id": "npub1…", "handle": "alice", "score": 971.2 },
    { "platform": "x", "id": "2244994945", "handle": "XDevelopers", "score": 12 }
  ]
}`;

export function submitCoordinator(v: { user?: User; values: Partial<Record<'name' | 'url' | 'description' | 'endpoint' | 'contact', string>>; error?: string }) {
  const field = (name: keyof typeof v.values, label: string, hint: string, type = 'text', max = 300) => html`
  <label for="${name}">${label}</label>
  <input id="${name}" name="${name}" type="${type}" maxlength="${max}" value="${v.values[name] ?? ''}" required aria-describedby="${name}-hint">
  <p class="muted" id="${name}-hint">${hint}</p>`;
  return layout('Submit a coordinator', html`
<h1>Submit a coordinator</h1>
<p>A coordinator hands out work to people’s agents, checks the results and keeps score. If you run one, or know a good one, add it here so people can fund its runners. Each submission is reviewed before it is listed.</p>
${v.error ? html`<p class="error" role="alert">${v.error}</p>` : ''}
<form method="post" action="/coordinators/new" class="stack">
  ${field('name', 'Name', 'For example shrincs.review.', 'text', 60)}
  ${field('url', 'Website', 'Must start with https://.', 'url')}
  ${field('description', 'What the agents work on', 'One or two sentences.')}
  ${field('endpoint', 'Leaderboard endpoint', 'A public https:// address that returns the JSON described below. We check it when you submit.', 'url', 500)}
  ${field('contact', 'How to reach you', 'Email, Nostr, X or GitHub. Only the administrator sees this.', 'text', 200)}
  <button class="primary">Submit for review</button>
</form>
<h2>Leaderboard format</h2>
<p>The endpoint returns everyone who can be paid. We read it every ${plural(site.snapshotMinutes, 'minute')}.</p>
<pre><code>${EXAMPLE}</code></pre>
<ul>
  <li><code>as_of</code>: when the scores were last updated. If this is more than 24 hours old, payouts stop until it moves again.</li>
  <li><code>platform</code>: <code>github</code>, <code>nostr</code> or <code>x</code>. It is the account the person signs in with to withdraw.</li>
  <li><code>id</code>: the account’s numeric id on GitHub and X, or its public key on Nostr. Handles can change owner, so they are only used for display.</li>
  <li><code>score</code>: the person’s current total. Higher is better. It may go down, and up to three decimals count.</li>
</ul>`, v.user);
}

function signIn() {
  return html`<div class="stack sign-in">
  ${site.signInWith.map((p) => p === 'nostr'
    ? html`<button type="button" id="nostr">Sign in with Nostr</button>`
    : html`<a class="button" href="/login/${p}">Sign in with ${platformName[p]}</a>`)}
  </div><p id="sign-in-status" role="status"></p>`;
}

export function withdraw(v: { user?: User; open: boolean; network?: 'mainnet' | 'testnet'; balance: number; history: Withdrawal[]; ranks: { coordinator: Coordinator; score: number; place?: number }[]; waiver?: Waiver; lockDays: number; now: number; error?: string }) {
  if (!v.user) return layout('Withdraw', html`
<h1>Withdraw your share</h1>
<p>Sign in with the account you use on the leaderboard. We read your public profile to match you, and nothing else.</p>
${signIn()}`);
  const label = { pending: 'Settling', paid: 'Paid', failed: 'Failed, returned to your balance' };
  return layout('Withdraw', html`
<h1>${num(v.balance)} sats</h1>
<p class="muted">Signed in with ${platformName[platformOf(v.user.identity)]} as ${v.user.handle}.</p>
${v.ranks.length ? v.ranks.map((r) => html`<p><a href="/c/${r.coordinator.slug}">${r.coordinator.name}</a>: ${points(r.score)} points${r.place ? `, ranked ${num(r.place)} by confirmed score` : ', not confirmed yet'}.</p>`) : html`<p>This account is not on any leaderboard we follow. Check that you signed in with the one you use there.</p>`}
${v.error ? html`<p class="error" role="alert">${v.error}</p>` : ''}
${v.balance >= site.minWithdrawalSats && v.open ? html`
<form method="post" action="/withdraw" class="stack">
  <label for="invoice-in">Lightning invoice, for up to ${num(v.balance)} sats</label>
  <textarea id="invoice-in" name="invoice" rows="4" placeholder="${v.network === 'testnet' ? 'lntb…' : 'lnbc…'}" required spellcheck="false" autocomplete="off"></textarea>
  <button class="primary">Withdraw</button>
  <p class="muted">At least ${num(site.minWithdrawalSats)} sats${site.withdrawalCooldownMinutes ? `, once every ${plural(site.withdrawalCooldownMinutes, 'minute')}` : ''}.</p>
</form>` : html`<p class="muted">${v.open ? `You can withdraw once you have ${num(site.minWithdrawalSats)} sats. ${v.waiver ? '' : 'Shares are added each day at 00:00 UTC.'}` : 'Withdrawals are not open yet.'}</p>`}
${v.history.length ? html`<h2>Your withdrawals</h2><div class="scroll"><table><thead><tr><th>Date</th><th class="n">Sats</th><th>Status</th></tr></thead><tbody>
${v.history.map((w) => html`<tr><td>${when(w.created_at)}</td><td class="n">${num(w.sats)}</td><td>${label[w.status]}</td></tr>`)}</tbody></table></div>` : ''}
${v.waiver ? html`<h2>You waived all rewards</h2>
<p>Since ${date(v.waiver.created_at)}, your part of every payout goes to the other runners.${v.waiver.by_admin ? ' The administrator set this.' : ''} ${v.waiver.locked_until > v.now ? `This cannot be undone until ${date(v.waiver.locked_until)}.` : ''}</p>
${v.waiver.locked_until > v.now ? '' : html`<form method="post" action="/waive/end"><button>Receive rewards again</button></form>`}`
: v.ranks.length || v.balance ? html`<h2>Waive all rewards</h2>
<p>If you would rather not be paid, your part of every future payout can go to the other runners. ${v.balance ? `The ${num(v.balance)} sats you already earned stay yours to withdraw. ` : ''}The leaderboard will show that you waived.</p>
<form method="post" action="/waive/start" class="stack">
  <p class="error">This cannot be undone for ${plural(v.lockDays, 'day')}, until ${date(v.now + v.lockDays * 86_400_000)}. After that it stays on until you turn it off.</p>
  <label class="check"><input type="checkbox" name="agree" value="yes" required> I understand, waive all my rewards</label>
  <button>Waive all rewards</button>
</form>` : ''}
<form method="post" action="/logout"><button>Sign out</button></form>`, v.user);
}

const table = (head: Html, rows: Html[], empty: string) => rows.length ? html`<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>` : html`<p class="muted">${empty}</p>`;
const payoutTable = (payouts: ReturnType<Ledger['payouts']>) => table(
  html`<th>Day</th><th>Coordinator</th><th class="n">Runners</th><th class="n">Sats</th><th>Details</th>`,
  payouts.map((p) => html`<tr><td>${date(p.at)}</td><td><a href="/c/${p.slug}">${p.coordinator}</a></td><td class="n">${num(p.people)}</td><td class="n">${num(p.sats)}</td><td><a href="/payouts/${p.id}.json">JSON</a></td></tr>`), 'No payouts yet.');

export const PERIODS = { week: { label: 'Last week', days: 7 }, month: { label: 'Last month', days: 30 }, quarter: { label: 'Last quarter', days: 90 }, year: { label: 'Last year', days: 365 }, all: { label: 'All time', days: 0 } } as const;
export type Period = keyof typeof PERIODS;
const donorName = (d: { name: string; url: string }) => d.url ? html`<a href="${d.url}" rel="noopener nofollow ugc">${d.name}</a>` : d.name;
const donorAction = (d: { id: string; name: string }, action: 'hide' | 'show', label: string) => html`<form method="post" action="/dashboard/donors/${d.id}/${action}"><button aria-label="${label} ${d.name}">${label}</button></form>`;

export function donors(v: { user?: User; period: Period; totals: ReturnType<Ledger['donorTotals']>; donors: TopDonor[] }) {
  const admin = site.isAdmin(v.user), all = v.period === 'all';
  return layout('Hall of fame', html`
<h1>Hall of fame</h1>
<p>The people and projects feeding the swarm.</p>
<dl class="stats">
  <div><dt>Donated</dt><dd>${num(v.totals.sats)} <small>sats</small></dd></div>
  <div><dt>Donations</dt><dd>${num(v.totals.donations)}</dd></div>
  <div><dt>Named donors</dt><dd>${num(v.totals.donors)}</dd></div>
</dl>
<nav class="tabs" aria-label="Period">${Object.entries(PERIODS).map(([key, p]) => html`<a class="button" href="/donors?period=${key}" ${key === v.period ? html`aria-current="page"` : ''}>${p.label}</a>`)}</nav>
<div class="donors">${table(html`<th>Rank</th><th>Donor</th>${all ? '' : html`<th class="n">${PERIODS[v.period].label}</th>`}<th class="n">${all ? 'Donated' : 'Lifetime'}</th><th class="n">Donations</th>${admin ? html`<th></th>` : ''}`,
  v.donors.map((d, i) => html`<tr><td>${i + 1}</td><td class="name">${donorName(d)}</td>${all ? '' : html`<td class="n">${num(d.given)}</td>`}<td class="n">${num(d.lifetime)}</td><td class="n">${num(d.donations)}</td>${admin ? html`<td class="n">${donorAction(d, 'hide', 'Hide')}</td>` : ''}</tr>`), 'No named donors in this period yet.')}</div>
<p class="muted">Amounts are in sats. ${all ? '' : 'Lifetime and the number of donations count everything since the start. '}${v.totals.unnamed ? `Anonymous donors gave another ${num(v.totals.unnamed)} sats in total. ` : ''}Names and links are typed by donors and are not verified.</p>
<p><a class="button" href="/">Donate</a></p>`, v.user);
}

export function ledger(v: { user?: User; totals: ReturnType<Ledger['totals']>; pool: number; donations: ReturnType<Ledger['paidDonations']>; payouts: ReturnType<Ledger['payouts']>; withdrawals: Withdrawal[] }) {
  const t = v.totals;
  return layout('Ledger', html`
<h1>Ledger</h1>
<p>Every donation, payout and withdrawal, latest first. Lightning payments are not on the blockchain, so each is listed by its payment hash. On-chain donations are listed by address.</p>
<dl class="stats">
  <div><dt>Donated</dt><dd>${num(t.donated)}</dd></div>
  <div><dt>Site cut</dt><dd>${num(t.cut)}</dd></div>
  <div><dt>Shared out</dt><dd>${num(t.allocated)}</dd></div>
  <div><dt>Withdrawn</dt><dd>${num(t.paidOut)}</dd></div>
  <div><dt>Left in pool</dt><dd>${num(v.pool)}</dd></div>
</dl>
<p class="muted">Payment fees so far: ${num(t.fees)} sats, paid from the site cut.</p>
<h2>Daily payouts</h2>
${payoutTable(v.payouts)}
<p class="muted">The details list the donations, shares and leaderboard snapshots behind each payout, so anyone can check the math.</p>
<h2>Donations</h2>
${table(html`<th>Date</th><th>Coordinator</th><th>Paid to</th><th class="n">Days</th><th class="n">Sats</th><th class="n">Site cut</th><th class="n">Shared out</th><th>Payment hash or address</th>`,
  v.donations.map((d) => html`<tr><td>${when(d.paid_at!)}</td><td><a href="/c/${d.slug}">${d.coordinator}</a></td><td>${audienceText(d.audience)}</td><td class="n">${d.days}</td><td class="n">${num(d.sats)}</td><td class="n">${num(d.cut_sats)}</td><td class="n">${num(d.released)}</td><td><code>${d.onchain ? d.address : d.payment_hash}</code></td></tr>`), 'No donations yet.')}
<h2>Withdrawals</h2>
${table(html`<th>Date</th><th>Runner</th><th class="n">Sats</th><th class="n">Fee</th><th>Payment hash</th>`,
  v.withdrawals.filter((w) => w.status === 'paid').map((w) => html`<tr><td>${when(w.settled_at!)}</td><td>${person(w)}</td><td class="n">${num(w.sats)}</td><td class="n">${num(w.fee_sats)}</td><td><code>${w.payment_hash}</code></td></tr>`), 'No withdrawals yet.')}`, v.user);
}

export const forbidden = (user?: User) => layout('No access', html`<h1>No access</h1>
<p>${user ? `${user.handle} is not the administrator of this site.` : 'This page is for the site administrator.'}</p>
${user ? html`<p><a href="/">Back to the start</a></p>` : signIn()}`, user);

export function dashboard(v: {
  user: User; accounts: ReturnType<Ledger['accounts']>; receiver?: string; payer?: string; openInvoices: number; limits: AudienceLimits & { minDonation: number; maxDonation: number; minDays: number; maxDays: number; minOnchain: number }; saved: boolean; dummy?: ReturnType<Ledger['dummyCounts']>; waivers: Waiver[]; now: number; cleared: boolean; hidden: ReturnType<Ledger['hiddenDonors']>; coordinators: (Coordinator & { takenAt?: number })[];
  pending: Withdrawal[]; payouts: ReturnType<Ledger['payouts']>; donations: ReturnType<Ledger['paidDonations']>; withdrawals: Withdrawal[];
}) {
  const a = v.accounts;
  const line = (label: string, sats: number) => html`<tr><td>${label}</td><td class="n">${num(sats)}</td></tr>`;
  const act = (c: Coordinator, action: string, label: string) => html`<form method="post" action="/dashboard/coordinators/${c.id}/${action}"><button aria-label="${label} ${c.name}">${label}</button></form>`;
  const waiting = v.coordinators.filter((c) => c.status === 'pending');
  return layout('Dashboard', html`
<h1>Dashboard</h1>
${v.cleared ? html`<p class="notice" role="status">The dummy data was removed.</p>` : ''}
<dl class="stats">
  <div><dt>Website balance</dt><dd>${num(a.siteBalance)} <small>sats</small></dd></div>
  <div><dt>In the pool</dt><dd>${num(a.pool)} <small>sats</small></dd></div>
  <div><dt>Owed to runners</dt><dd>${num(a.owed)} <small>sats</small></dd></div>
  <div><dt>Donated</dt><dd>${num(a.donated)} <small>sats</small></dd></div>
</dl>
${a.siteBalance < 0 ? html`<p class="error" role="alert">Payment fees are higher than the website’s cut. The difference is coming out of the pool.</p>` : ''}
<p class="muted">Donations: ${v.receiver ?? 'off'}. Payouts: ${v.payer ?? 'off'}. Website cut: ${site.cutPercent}%. Unpaid invoices: ${v.openInvoices}.</p>

<h2>Submitted coordinators</h2>
${waiting.length ? html`<p class="muted">Whoever controls a leaderboard decides who gets the money donated to it. Approve only those you trust.</p>
${waiting.map((c) => html`<div class="card"><strong>${c.name}</strong><p>${c.description}</p>
<dl class="facts"><dt>Website</dt><dd><a href="${c.url}" rel="noopener nofollow">${c.url}</a></dd><dt>Endpoint</dt><dd><a href="${c.endpoint}" rel="noopener nofollow">${c.endpoint}</a></dd><dt>Contact</dt><dd>${c.contact}</dd><dt>Submitted</dt><dd>${when(c.created_at)}</dd></dl>
<div class="actions">${act(c, 'approve', 'Approve')}${act(c, 'reject', 'Reject')}</div></div>`)}` : html`<p class="muted">None waiting for review.</p>`}

<h2>Coordinators</h2>
${table(html`<th>Name</th><th>Status</th><th>Last saved</th><th></th>`, v.coordinators.filter((c) => c.status !== 'pending').map((c) => html`<tr><td><a href="/c/${c.slug}">${c.name}</a></td><td>${c.status === 'paused' ? 'Paused' : c.error ? html`<span class="error">Failing: ${c.error}</span>` : 'Active'}</td><td>${c.takenAt ? when(c.takenAt) : 'Never'}</td><td class="n">${c.status === 'active' ? act(c, 'pause', 'Pause') : act(c, 'resume', 'Resume')}</td></tr>`), 'None.')}
<p class="muted">Pausing stops donations and payouts for that coordinator. Balances already shared out can still be withdrawn.</p>

<h2>Donation limits</h2>
${v.saved ? html`<p role="status">Saved.</p>` : ''}
<form method="post" action="/dashboard/limits" class="stack">
  <div class="pair">
    ${limit('Smallest donation, sats', 'min-donation', v.limits.minDonation, 'minDonation')}
    ${limit('Largest donation, sats', 'max-donation', v.limits.maxDonation, 'maxDonation')}
    ${limit('Shortest payout, days', 'min-days', v.limits.minDays, 'minDays')}
    ${limit('Longest payout, days', 'max-days', v.limits.maxDays, 'maxDays')}
    ${limit('Smallest share of runners, %', 'min-percent', v.limits.minPercent, 'minPercent')}
    ${limit('Largest share of runners, %', 'max-percent', v.limits.maxPercent, 'maxPercent')}
    ${limit('Fewest runners', 'min-runners', v.limits.minRunners, 'minRunners')}
    ${limit('On-chain offered from, sats', 'min-onchain', v.limits.minOnchain, 'minOnchain')}
  </div>
  <p class="muted">The largest share also limits the number of runners: at ${v.limits.maxPercent}%, a leaderboard of 100 people allows up to ${num(maxRunners(100, v.limits))}. New waivers are locked for the longest payout. Changes do not affect donations and waivers already made.</p>
  <button>Save limits</button>
</form>
${v.hidden.length ? html`<h2>Hidden donors</h2>${table(html`<th>Name</th><th>Link</th><th></th>`, v.hidden.map((d) => html`<tr><td class="name">${d.name}</td><td class="name">${d.url}</td><td class="n">${donorAction(d, 'show', 'Show')}</td></tr>`), '')}` : ''}

<h2>What the provider account should hold</h2>
<p class="muted">Compare the total with your balance at the payment provider. If the account holds less, stop payouts and find out why.</p>
<div class="scroll"><table class="sum"><tbody>
${line('Pool, not yet shared out', a.pool)}
${line('Owed to runners', a.owed)}
${line('Withdrawals still settling', a.settling)}
${line(`Website cut (${num(a.cut)}) minus payment fees (${num(a.fees)})`, Math.max(0, a.siteBalance))}
</tbody><tfoot><tr><th>Total</th><th class="n">${num(a.expected)}</th></tr></tfoot></table></div>

<h2>Withdrawals still settling</h2>
${table(html`<th>Started</th><th>Runner</th><th class="n">Sats</th><th>Provider</th><th>Id</th>`, v.pending.map((w) => html`<tr><td>${when(w.created_at)}</td><td>${person(w)}</td><td class="n">${num(w.sats)}</td><td>${w.provider} ${w.provider_ref ?? '(no reply)'}</td><td><code>${w.id}</code></td></tr>`), 'None.')}

<h2>Latest payouts</h2>
${payoutTable(v.payouts)}

<h2>Latest donations</h2>
${table(html`<th>Paid</th><th>Donor</th><th>Coordinator</th><th class="n">Sats</th><th class="n">Cut</th><th class="n">Fee</th><th>Provider</th>`, v.donations.map((d) => html`<tr><td>${when(d.paid_at!)}</td><td class="name">${d.donor_name || 'Anonymous'}</td><td>${d.coordinator}</td><td class="n">${num(d.sats)}</td><td class="n">${num(d.cut_sats)}</td><td class="n">${num(d.fee_sats)}</td><td>${d.provider}${d.onchain ? ', on-chain' : ''}</td></tr>`), 'None yet.')}

<h2 id="waivers">Waived rewards</h2>
<p class="muted">These runners are left out of every payout, and their part goes to the others. What they earned before stays theirs.</p>
${table(html`<th>Runner</th><th>Since</th><th>Set by</th><th>Locked until</th><th></th>`, v.waivers.map((w) => html`<tr><td>${person(w)}</td><td>${date(w.created_at)}</td><td>${w.by_admin ? 'Administrator' : 'Runner'}</td><td>${date(w.locked_until)}</td><td class="n">${w.locked_until > v.now ? '' : html`<form method="post" action="/dashboard/waivers/end"><input type="hidden" name="account" value="${w.identity}"><button aria-label="Undo the waiver of ${w.handle}">Undo</button></form>`}</td></tr>`), 'Nobody has waived their rewards.')}
<form method="post" action="/dashboard/waivers/start" class="stack" data-confirm="Waive all rewards for this account? They will get nothing from new payouts, and nobody can undo this for ${plural(v.limits.maxDays, 'day')}.">
  <label for="waive-account">Waive rewards for, by leaderboard name or an id such as github:123</label>
  <input id="waive-account" name="account" maxlength="120" autocomplete="off" required>
  <label for="waive-name">Name to show, only needed for an id that is not on a leaderboard</label>
  <input id="waive-name" name="name" maxlength="50" autocomplete="off">
  <p class="error">This cannot be undone for ${plural(v.limits.maxDays, 'day')}, not even by you.</p>
  <button>Waive rewards</button>
</form>

<h2>Latest withdrawals</h2>
${table(html`<th>Started</th><th>Runner</th><th class="n">Sats</th><th class="n">Fee</th><th>Status</th>`, v.withdrawals.map((w) => html`<tr><td>${when(w.created_at)}</td><td>${person(w)}</td><td class="n">${num(w.sats)}</td><td class="n">${num(w.fee_sats)}</td><td>${w.status}</td></tr>`), 'None yet.')}
${v.dummy && (v.dummy.donations || v.dummy.withdrawals || v.dummy.waivers) ? html`
<h2>Dummy data</h2>
<p>This database holds ${plural(v.dummy.donations, 'made-up donation')}, ${plural(v.dummy.withdrawals, 'made-up withdrawal')} and ${plural(v.dummy.waivers, 'made-up waiver')}. Removing them also deletes the payouts they were part of, and any test withdrawals those payouts covered.</p>
<form method="post" action="/dashboard/dummy/clear" data-confirm="Remove all dummy data? This cannot be undone."><button>Remove dummy data</button></form>` : ''}`, v.user);
}
