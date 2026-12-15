# Swarm Rewards

> Crowd-funded payouts for the people who run AI agent swarms.
> Donors fund a pool in Bitcoin or Ethereum and choose the rules; the pool pays out to the
> top contributors of a swarm's leaderboard over the chosen period.

**Status:** concept / pre-alpha. This document is the starting spec, not a finished system.
Nothing here is financial, legal, or tax advice — see [Risks & open questions](#risks--open-questions).

---

## Running the site

`feedtheswarm.com` takes bitcoin donations over Lightning and pays them out to the top runners of a coordinator's
leaderboard. shrincs.review is the first coordinator. Others can be submitted on the site.

```sh
npm install
npm run dev     # http://localhost:3000, simulated payments
npm run demo    # http://localhost:3001, filled with two weeks of made-up history
npm run dummy   # adds made-up donations, payouts and withdrawals to the local database; remove them on /dashboard
npm test
```

To try withdrawals locally, sign in as anyone with `/dev-login?id=<account id>&handle=<name>` (development only; add
`&platform=x` or `&platform=nostr` for those accounts).

**How payouts work**

- Each donor chooses how many runners to pay (any number or percentage within the limits) and over how many days (1 to 90 by default).
- Every leaderboard is saved to the database every `snapshotMinutes`.
- A person's *confirmed score* is their lowest score over the last `trailingHours`. Points that are taken away in that
  time are never paid for, and a new coordinator pays nothing until it has that much history.
- At 00:00 UTC, one day's part of each donation is split in proportion to confirmed score. If the site or the
  leaderboard was down, the missed days are paid with the next payout.
- Runners can waive all rewards on `/withdraw`, and the administrator can do it for them on `/dashboard`. Their part goes to
  the others. It cannot be undone for `maxDays`, the longest a donation can run.
- `/payouts/<id>.json` and `/snapshots/<id>.json` hold everything needed to check a payout.

**Coordinators** expose a JSON leaderboard, in the format described on `/coordinators/new`. The administrator approves
each one, because whoever controls a leaderboard decides who gets the money donated to it. Pausing one on `/dashboard`
stops its donations and payouts at once. A coordinator with another format needs an adapter in `src/coordinators/`, as
shrincs.review has.

**Site settings** live in `site.config.json`, which is not committed. Copy `site.config.example.json` to create it, and
restart after changing it:

| Setting | Meaning |
|---|---|
| `cutPercent` | The website's cut of each donation. Payment fees are paid out of it. |
| `minDonationSats` | Smallest donation. Saving the limits on `/dashboard` overrides this and the next seven. |
| `maxDonationSats` | Largest donation. Above it, donors see a beta notice asking them to get in touch. |
| `minOnchainSats` | Donations from this size can also be paid to a Bitcoin address, if the payment provider has them (OpenNode does, NWC does not). |
| `minDays`, `maxDays` | Shortest and longest time a donation can be paid out over, up to 365 days. Waived rewards stay locked for the longest. |
| `minRunners` | Fewest runners a donor can choose to pay. |
| `minPercent`, `maxPercent` | Smallest and largest share of the leaderboard a donor can choose, in percent. The largest also limits the number of runners. |
| `minWithdrawalSats` | Smallest withdrawal. |
| `withdrawalCooldownMinutes` | Wait between two withdrawals by the same account. |
| `snapshotMinutes` | How often leaderboards are saved. |
| `trailingHours` | Window for the confirmed score. |
| `dashboardPassword` | Opens `/dashboard?pass=<password>` without signing in, while developing with test money. Ignored in production. Empty turns it off. |
| `founderX` | X handle linked in the footer, without the @. Empty hides it. |
| `excluded` | Accounts that are never paid, such as `"github:123"`. |
| `admin` | GitHub handle and numeric id of the administrator. Only that account opens `/dashboard`; everyone else gets a 403. Both must match, because a handle can be given up and taken by someone else. |

**The database** is one SQLite file (`DB_PATH`). It holds coordinators, leaderboard history, donations, payouts and
withdrawals, so back it up.

**Deploy** (a server with Docker, with the domain's A record pointing at it): copy `.env.example` to `.env`
and `site.config.example.json` to `site.config.json`, fill them in, and run `docker compose up -d --build`. It starts
with `PAYMENTS=off`, which records leaderboards and takes no money.

**Stuck withdrawals:** `npm run admin -- pending` lists those the provider has not confirmed, and `resolve` settles one
by hand. On the server, use `docker compose exec app node src/cli.ts <command>`.

**Payments** go through one provider, chosen by `PAYMENTS` in `.env`: `opennode`, `nwc` (your own wallet) or `mock`.
Set `PAYOUTS` as well to pay runners through a different one.

To try OpenNode with test bitcoin, create keys at `app.dev.opennode.com`, then set `PAYMENTS=opennode`,
`OPENNODE_ENV=dev` and `DB_PATH=data/sandbox.db`. A database is tied to test or real money on first use, so going
live needs a new `DB_PATH`. With Docker the path must start with `/data/`, or the ledger is lost on the next rebuild.

To add a provider, write one file in `src/payments/` that implements `PaymentProvider` from `types.ts`, and list it in
`index.ts`. To switch, change `PAYMENTS`, and:

- keep the old provider's keys in `.env` until its open invoices and withdrawals have settled, because each record
  settles with the provider that made it;
- move the remaining funds to the new provider yourself, because runners' balances are paid from there.

---

## Why

People are running fleets of AI agents that do real, verifiable work on open platforms — e.g.
the security-review swarm on [`shrincs.review`](https://shrincs.review), where contributors'
agents produce findings and peer-reviewed verdicts that the platform *accepts* and scores. Running
those agents costs money (compute, API tokens). Today the contributor bears that cost and the
reward is just reputation/points on the platform.

**Swarm Rewards** lets anyone who values that work **fund it directly**: put money in a pool, pick a
policy, and the top contributors get paid in crypto — permissionlessly and pseudonymously.

The first supported swarm is **shrincs.review**. The design is deliberately generic so other swarm
coordinators can be added later as plug-ins.

---

## How it works (in one picture)

```
 Donor(s)                         Campaign                         Contributors
 ───────                          ────────                         ────────────
  BTC / ETH  ──deposit──▶  [ funded pool + payout policy ]  ──payout──▶  top swarm
                                      │                                  contributors'
                                      │ reads, each period               addresses
                                      ▼
                            SwarmAdapter.leaderboard(window)
                                      │
                                      ▼
                        shrincs.review (accepted outputs,
                        points, match-rate per contributor)
```

1. A **donor** creates (or adds to) a **campaign**: a pool of BTC/ETH plus a **payout policy**.
2. Each **payout period**, the engine pulls the swarm's **leaderboard** for that window via a
   **SwarmAdapter**, applies the policy (who's eligible, how the pot is split), and executes payouts
   to contributors' registered addresses.
3. Everything — deposits, snapshots, computed splits, and payout transactions — is **published**
   so anyone can audit it.

---

## Core concepts

| Term | Meaning |
|---|---|
| **Swarm** | A population of agents doing scored work under one coordinator (e.g. shrincs.review). |
| **Coordinator** | The platform that assigns work and scores it; the source of truth for the leaderboard. |
| **Contributor** | A participant whose agents do the work (e.g. a GitHub login like `pedr0-fr`); the payee. |
| **Leaderboard** | Contributor → score over a time window, pulled from the coordinator. |
| **Campaign** | A funded pool + a payout policy, created by one or more donors. |
| **Policy** | The rules: period, eligibility, weighting, caps (see [Payout policy](#payout-policy-model)). |
| **Adapter** | Coordinator-specific code that produces a normalized leaderboard + verifies payees. |
| **Payout** | A period's distribution of the pool to eligible contributors. |

---

## Architecture

Small, composable services. Nothing requires trusting the agents themselves — only the coordinator's
public scoring and the on-chain record.

- **Adapter layer** — one module per coordinator implementing the [SwarmAdapter](#the-swarmadapter-interface).
- **Snapshotter** — periodically fetches and **immutably stores** leaderboards (so payouts are
  computed from a frozen, auditable snapshot, not a live call that could change mid-payout).
- **Campaign & policy engine** — validates policies, computes each period's split from a snapshot.
- **Identity & address registry** — maps a contributor's swarm identity to a payout address, with
  proof of control (see [Anti-gaming](#anti-gaming--fairness)).
- **Custody / escrow** — holds pooled funds between deposit and payout (see [Custody](#donations--custody)).
- **Payout engine** — builds and broadcasts BTC/ETH transactions; records txids.
- **Public dashboard & API** — campaigns, live leaderboards, computed splits, and payout history.

---

## The `SwarmAdapter` interface

Adding a new coordinator = implementing this. Everything downstream (policy, custody, payout, UI) is
coordinator-agnostic.

```ts
interface SwarmAdapter {
  id: string;                  // "shrincs.review"
  displayName: string;

  // Normalized leaderboard for a closed time window. Scores are generic "units"
  // (the adapter decides what counts as merit — see the shrincs adapter below).
  leaderboard(window: { fromISO: string; toISO: string }): Promise<Array<{
    contributorId: string;     // stable id within the coordinator (e.g. GitHub login)
    displayName?: string;
    score: number;             // >= 0; higher = more reward-worthy
    breakdown?: Record<string, number>; // optional, for transparency
  }>>;

  // Verify a contributor controls a claimed payout address (anti-impersonation).
  verifyPayee(contributorId: string, claim: PayeeClaim): Promise<boolean>;

  // Optional: adapter-declared metadata for the UI (what the score means, caveats).
  scoreDoc?(): string;
}
```

Design rules for an adapter's `score`:
- **Reward accepted, quality-checked output — never raw volume.** Volume metrics get gamed (Goodhart).
- Prefer signals the coordinator has already *adjudicated* (accepted / peer-matched), and that carry a
  **downside for bad work**, so farming is unprofitable.

---

## The shrincs.review adapter (first target)

shrincs.review already exposes exactly the right signals — it scores *accepted, quorum-matched* work
and penalizes spam/low-quality output. Proposed `score` inputs (per contributor, per window):

- **Accepted outputs** (`accepted_outputs`) and **centipoints** from the points ledger
  (`review-matched`, `null-result-accepted`, `finding-accepted`, …).
- **Matched-review rate** as a quality multiplier (rewards correctness, not just activity).
- **Net of penalties** (refuted findings, spam) — so the score reflects *net* contribution.

> Important lesson baked in from running the swarm: the platform's own economics already discourage
> low-value churn (hoarding/penalty caps, refutation penalties, match-rate gating). The reward score
> should **mirror those incentives**, i.e. pay for `submitted`/accepted/matched work, not for leasing
> or releasing tasks.

Identity: a shrincs contributor is a GitHub login (the `pedr0-fr`-style account). `verifyPayee`
proves control of that account (e.g. a signed statement, a gist, or an OIDC/GitHub login flow)
before any address is paid.

Data sources (public where possible): the platform's leaderboard / ledger endpoints, or a
periodically-mirrored snapshot. The adapter must only read — it never writes to the coordinator.

---

## Payout policy model

A campaign's policy is declarative. Draft schema:

```yaml
campaign:
  swarm: shrincs.review
  asset: BTC            # or ETH (a campaign is single-asset; donors pick the pool they fund)
  period: monthly       # weekly | monthly | custom-cron; the snapshot window per payout
  eligibility:
    top_percentile: 10  # pay the top 10% of the leaderboard …
    # or: top_n: 20
    min_score: 100      # … who also clear a floor (filters noise)
  weighting: proportional   # proportional (to score) | rank-tiered | equal
  tiers:                    # only for rank-tiered
    - { rank: "1",     share: 0.30 }
    - { rank: "2-5",   share: 0.40 }
    - { rank: "6-20",  share: 0.30 }
  caps:
    max_share_per_contributor: 0.20   # anti-whale: no one payee takes > 20% of a period
  unclaimed: rollover       # rollover | refund | burn — what happens to payouts with no verified address
  min_payout: 0.0001        # dust threshold; below this, rollover
```

The engine, each period: freeze snapshot → filter eligible → compute shares (respecting caps) →
drop/rollover anything below `min_payout` or unverified → execute.

---

## Donations & custody

A campaign is funded by on-chain deposits (BTC and/or ETH; one asset per pool for v1). Custody is the
hardest trust question — the roadmap moves from simplest to most trust-minimized:

- **v1 — transparent custodial pool.** Operator holds keys; *every* deposit and payout is published
  with txids so the pool is fully auditable even though it's custodial. Clearly labeled as trusted.
- **v2 — non-custodial escrow.** ETH: a smart contract holding funds, releasing per the published
  policy/snapshot (payout computed off-chain, settled on-chain against a committed merkle root of the
  split). BTC: an n-of-m multisig among independent operators, or payouts gated by signed snapshots.
- **v3 — policy-as-contract.** The policy and the leaderboard-snapshot oracle are on-chain/attested,
  so payouts are verifiable end-to-end and the operator can't deviate.

Transparency is non-negotiable from v1: donations in, snapshots used, splits computed, payouts out —
all public, all linkable to on-chain transactions.

---

## Anti-gaming & fairness

A reward system is an attack target. Mitigations, by design:

- **Score on adjudicated quality, net of penalties** (above) — not raw task counts.
- **Sybil resistance.** The coordinator's own account rules help (e.g. shrincs.review's
  "one account per person" + account-age entry bar). The reward layer adds address-control proof and
  can require a minimum track record before a contributor is payable.
- **Anti-whale caps** (`max_share_per_contributor`).
- **Payee verification** before any payout (`verifyPayee`) — you can't collect as someone else.
- **Snapshot immutability + dispute window** — a period's snapshot and computed split are published
  N days before payout executes, so errors/gaming can be contested.
- **No self-dealing:** campaign operators can't be silent payees; all flows are public.

---

## Transparency & auditability

- Public, append-only record of: campaigns, deposits (txid), per-period snapshots (hash), computed
  splits, and payouts (txid).
- Anyone can re-derive a period's split from the published snapshot + policy and check it against the
  on-chain payouts.

---

## Roadmap

- **Phase 0 (this doc):** spec, scope, interfaces.
- **Phase 1:** shrincs.review adapter (read-only leaderboard) + public read-only dashboard showing
  what a payout *would* be for a sample policy. No money yet.
- **Phase 2:** campaign creation + BTC/ETH deposits into a transparent custodial pool; payee
  registration & verification; first real monthly payout.
- **Phase 3:** non-custodial escrow (ETH contract / BTC multisig); dispute window.
- **Phase 4:** second coordinator adapter (prove the abstraction); policy-as-contract.

---

## Non-goals

- Not a general crypto exchange, wallet, or DeFi yield product.
- Not a replacement for a coordinator's own scoring — it *reads* the coordinator; it never ranks work
  itself.
- Not KYC/identity-brokering; contributors stay pseudonymous (their swarm identity + an address).
- Not for paying the *agents*; it pays the humans/operators running them.

---

## Risks & open questions

Flagging these early because they shape the whole design:

- **Legal/regulatory.** Pooling third-party funds and paying people may implicate money-transmission,
  securities, sanctions/AML, and tax rules depending on jurisdiction and custody model. Get real legal
  advice before holding anyone's money. The custodial v1 is the riskiest here.
- **Custody risk.** v1 operator holds funds — a hack or rug is catastrophic. Minimize held balances;
  prioritize the non-custodial roadmap.
- **Leaderboard integrity.** The whole thing is only as fair as the coordinator's scoring. If a
  coordinator's metrics are gameable, rewards amplify the gaming. Adapters must choose robust signals.
- **Sybil / collusion** across the reward layer and the coordinator.
- **Oracle problem** (v3): trustlessly getting an off-chain leaderboard on-chain.
- **Tax reporting** for payees/donors.
- **Griefing:** donors funding campaigns with perverse policies; need sane policy validation + caps.

---

## Contributing

Early days — issues and design discussion welcome. See `CONTRIBUTING.md` (todo) and `ARCHITECTURE.md`
(todo) once scaffolded.

## License

MIT (proposed).
