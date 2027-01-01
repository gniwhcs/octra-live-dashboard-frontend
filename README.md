# Octra Live Dashboard

Static frontend for a live Octra mainnet validator dashboard, plus the small
read-only Python backend that serves it.

**Live:** <https://schnode.exe.xyz/>
**Source:** <https://github.com/gniwhcs/octra-live-dashboard-frontend>

| page | what it shows | endpoint |
| --- | --- | --- |
| `/` | this validator node: status, stake, rewards, consensus, host health, 7-day rank trend | `/api/snapshot` |
| `/performance` | every validator in the active set, scored and ranked | `/api/performance` |
| `/decentralization` | stake concentration, Lorenz curve, Nakamoto coefficient, cross-chain comparison | `/api/decentralization` |
| `/octranomics` | OCT supply against the 1B cap, the burn, market cap, what bonded stake earns, the fee ladder | `/api/economics` |
| `/octrifier` | browser-only image tool: artwork / ascii output, exports up to 1024 px | none (runs in the tab) |
| `/circle-viewer` | open any public Octra circle: id or `oct://` address in, page read from chain and framed | `/api/circle`, `/api/circle/view`, `/api/circle/info`, `/api/circle/asset` |

![Octra](static/logo.svg)

## What the pages show

- **`/`** — consensus round card (reachability ring, prevote/precommit, quorum),
  epoch counter with recent cadence, validator strip, host health (memory, disk,
  load, CPU chart, uptime), 7-day rank trend, glossary.
- **`/performance`** — composite score per validator (availability, recency,
  consistency, throughput) over a per-validator window, KPI tiles, sortable
  ranking table, chart of the stacked components, glossary.
- **`/decentralization`** — HHI, Gini, Nakamoto ⅓ ½ ⅔, top-k shares, cumulative
  weight and Lorenz charts, 7-day trend, stake-size histogram, cross-chain
  comparison (nakaflow.io for PoS chains; mempool.space, litecoinspace.org and
  zecblock.com for PoW mining pools), sortable weight table.
- **`/octranomics`** — supply against the 1B cap (one grid of cells), horizon
  chart, market cap history, reward pot and network apr, reward ladder, fee
  ladder, glossary.
- **`/circle-viewer`** — opens any public circle. The backend reads
  `circle_info`, `circle_asset` and subresources, checks blob hashes, inlines
  scripts/styles/images and materialises the page the way the wallet client
  does (CSP, bridge prelude, `data:` URI scripts), then frames it in a sandboxed
  iframe. Sealed circles are named but not rendered. The framed page gets the
  read-only half of the circle bridge (`circle.context`, `program.view`,
  `program.info`, `circle.asset`); anything that needs a signature is refused.
  Opens the published octrifier circle by default.
- **`/octrifier`** — a fork of octrifier.varrock.sh in this dashboard's design
  language: image in, Octra blue-and-white artwork (smooth, hard two-tone,
  dithered) or ASCII out, square crop, export PNG / GIF / TXT at up to 1024 px.
  Includes an `octra.forum check` preview that shows the bytes the forum would
  store under its 60 KB cap. Everything runs in the tab; a blue callout in the
  hero links to the same tool published on chain (opened in the circle viewer).

No validator keys, wallet files, databases or node data are included. The
backend reads public chain state and keeps only aggregate caches.

## Files

```text
index.html performance.html decentralization.html octranomics.html
octrifier.html circle-viewer.html
server.py                       # reference backend (every /api/* endpoint)
deploy/octra-dashboard.service  # systemd unit running server.py
docs/schemas.md                 # every JSON payload, field by field
docs/design-notes.md            # layout rationale, scoring detail, measurements
static/
  base.css header.css hero.css shared.css   # tokens, topbar, hero, shared rules
  style.css performance.css decentralization.css octranomics.css
  circle-viewer.css octrifier.css           # page-only rules
  common.js script.js                       # shared helpers, node page logic
  anim.js                                   # FLIP rows, tweened numbers, chart morphs
  circle_public_prelude.js                  # wallet client's bridge prelude (BSD-3-Clause)
  octrifier/                                # app.js, processor.mjs, GIF encode/decode
```

Every page links the same `header.css` and `hero.css`, so topbars and heroes are
pixel-identical; page-only rules live in that page's stylesheet, linked last.
There is no inline `<style>`.

`anim.js` layers over all pages without touching page code: it wraps the render
functions, snapshots the DOM and animates the difference — FLIP rows, tweened
numbers, bar widths, SVG morphs. It honours `prefers-reduced-motion`. Query
parameters only: `?anim=0` turns it off, `?demo=1` jitters the payload.

## Conventions

Spacing lives in `static/header.css`:

| what | rule |
| --- | --- |
| page gutter | `--gutter: clamp(14px, 5.8vw, 60px)`; `.shell` is `min(1440px, 100% - 2*gutter)` |
| space between blocks | `--gap-section: clamp(10px, 1.4vh, 20px)` as a flex `gap` |
| panel header | `min-height: clamp(48px, 6.8vh, 86px)`, `17px` under 680 px |

Type is one scale (also `header.css`); a role picks a step and nothing else sets
a font size:

| token | size | used for |
| --- | --- | --- |
| `--t-micro` | 10px | captions, table headers, footer |
| `--t-body` | 11px | mono body: table cells, glossary |
| `--t-value` | `clamp(15px, 2vw, 24px)` | number in a top strip |
| `--t-metric` | `clamp(17px, 6.2vw, 27px)` | number in a panel cell |
| `--t-head` | 15px | panel titles |

Rules worth keeping in mind when editing:

- **Tables fit; they do not scroll sideways.** Under 680 px both tables become
  card lists.
- **Long rankings show the top 20**, with one `.more-btn` bar that opens the
  full set and carries the total; `common.js syncMore()` wires it.
- **One line weight table for every chart.** `common.js STROKE_MAIN = 2`,
  `STROKE_DASH = 1.6`, `STROKE_GUIDE = 1`; charts draw at their measured CSS
  pixel box, so these are CSS pixels at every width.
- **Glossary entries earn their place**: only terms whose value is on screen,
  wording checked against the code, alphabetical, one row's height. Terms shared by
  more than one page live once in `common.js SHARED_DEFS`.
- **Validator categories**: the server sends a `categories` list (label, CSS
  class, definition, count, share). `bootstrap` = the opening validator set from
  the official node config; named operators come from `NAMED_VALIDATORS` in
  `server.py`. A row carries at most one chip.
- **The octrifier page is a dashboard page, not a widget**: it reuses the shared
  topbar, hero, panel header and glossary; its own CSS only styles sliders,
  selects and the preview stage.

Details and measurements: [docs/design-notes.md](docs/design-notes.md).

## Deployment

Serve this directory plus `server.py` on one origin. The pages are linked
extensionless (`/performance`, `/decentralization`, …), so the server must
resolve them to `.html`:

```nginx
location / { try_files $uri $uri.html =404; }
```

`deploy/octra-dashboard.service` runs the backend; bind
`OCTRA_DASH_BIND=127.0.0.1` behind a TLS proxy.

Backend hardening: expose only read-only aggregated data, never the node's RPC
(it accepts transactions and validator control calls); keep one cached snapshot
in memory instead of calling upstream per request; never return zeros on a
transient upstream error; never serve wallet files or node data; treat
third-party text (labels, chain names, pool names) as untrusted and escape it.

"Never zeros" has one exception: before the first sample exists
(`GET /api/snapshot` on a cold start with the node down) the response is a stub
with `"online": false`, `"stub": true`, `"source": "none"` and `"error"` set,
and the three aggregate endpoints answer `{"error": "...", "online": false}`
with status 200 — the pages map both to the OFFLINE pill instead of printing
the zeros as data.

## Reference backend

`server.py` is a single stdlib-only Python 3 file, read-only and public-data
only:

```sh
OCTRA_DASH_RPC=http://127.0.0.1:32010/rpc \
OCTRA_DASH_FALLBACK_RPC=https://octra.network/rpc \
OCTRA_DASH_DATA=/var/lib/octra/data \
OCTRA_DASH_RELEASE=/var/lib/octra/release \
OCTRA_DASH_REPO=/opt/octra/mainnet \
OCTRA_DASH_WALLET=/var/lib/octra/release/wallet.json \
OCTRA_DASH_STATE=/var/lib/octra-dashboard/epoch-index.json \
OCTRA_DASH_NODE_LABEL=SCHNODE \
python3 -u server.py
```

**Environment**

| variable | default | meaning |
| --- | --- | --- |
| `OCTRA_DASH_BIND` / `_PORT` | `0.0.0.0` / `8000` | HTTP listen address |
| `OCTRA_DASH_RPC` | `http://127.0.0.1:32010/rpc` | local node RPC |
| `OCTRA_DASH_FALLBACK_RPC` | (none) | public RPC when the local node is down (read methods only) |
| `OCTRA_DASH_DATA` / `_RELEASE` / `_REPO` | `/var/lib/octra/{data,release}`, `/opt/octra/mainnet` | node paths (read-only) |
| `OCTRA_DASH_WALLET` | `/var/lib/octra/release/wallet.json` | operator wallet (address only) |
| `OCTRA_DASH_STATE` | `/var/lib/octra-dashboard/epoch-index.json` | epoch cache; history files live beside it |
| `OCTRA_DASH_PRICE_HISTORY` | `<state dir>/price-history.json` | oracle price samples (24 h change, sparkline) |
| `OCTRA_DASH_PERF_HISTORY` | `<state dir>/performance-history.json` | half-hourly scoring history |
| `OCTRA_DASH_DEC_HISTORY` | `<state dir>/decentralization-history.json` | half-hourly concentration history |
| `OCTRA_DASH_WEIGHT_HISTORY` | `<state dir>/weight-history.json` | bond/withdraw events (weight at past epochs) |
| `OCTRA_DASH_RESTARTS` | `<state dir>/node-restarts.json` | observed node service starts |
| `OCTRA_DASH_COINGECKO` | `<state dir>/coingecko.json` | CoinGecko ATH/ATL cache |
| `OCTRA_DASH_CIRCLE` | the chain's default circle id | which circle `/api/circle` reads without `?circle_id=` |
| `OCTRA_DASH_OPENING_ENV` | `<repo>/config/network.env` | source of the `bootstrap` set |
| `OCTRA_DASH_NODE_LABEL` | (empty) | label for this node's own row, e.g. `SCHNODE` |
| `OCTRA_DASH_LABELS` | (empty) | `address:NAME,…` for other rows |
| `OCTRA_DASH_OPERATORS` | (empty) | `address:Operator,…` grouping for the `operators` block |
| `OCTRA_DASH_PERF_WINDOW` | `2000` | base scoring window in epochs |
| `OCTRA_DASH_EVIDENCE_SEALS` | `32` | expected seals a score must rest on; `0` disables the extension |
| `OCTRA_DASH_EVIDENCE_MAX` | `24000` | longest look-back the extension may use |
| `OCTRA_DASH_BONDED_FEED` | `https://octrascan.io/net_state.json` | registry feed for `bonded_epoch` |
| `OCTRA_DASH_INACTIVE_SEALS` | `10` | expected seals a validator may miss before it reads inactive; `0` disables the test |
| `OCTRA_DASH_SET_TENURE` | `<state dir>/set-tenure.json` | active-set entry epochs (inactive grace) |
| `OCTRA_DASH_NAKAFLOW_URL` | `https://nakaflow.io/` | cross-chain comparison source |
| `OCTRA_DASH_BTC_POOLS_URL` | `https://mempool.space/api/v1/mining/pools/1w` | Bitcoin mining-pool row |
| `OCTRA_DASH_LTC_POOLS_URL` | `https://litecoinspace.org/api/v1/mining/pools/1w` | Litecoin mining-pool row |
| `OCTRA_DASH_ZEC_POOLS_URL` | `https://api.zecblock.com/v1/mining/hashrate-share?period=7d` | Zcash mining-pool row |
| `OCTRA_DASH_ORACLE_PROGRAM` / `_PAIR` | Arkenstone program / `oct-usd` | OCT/USD ticker source |

**Endpoints** — GET only: the pages, `/api/snapshot`, `/api/performance`,
`/api/decentralization`, `/api/economics`, `/api/circle` and the circle-viewer
bridge helpers, all rebuilt in background threads and served from memory. No
POST, no passthrough: `/rpc` is 404 and every POST is 405. Performance and
decentralization are built back to back from one validator-set snapshot per
cycle (`validator_set_snapshot`), because the chain swaps the set every 16
epochs (~a minute) and two independent reads could list different validators
on the two pages.

**Security** — read-only public data; the wallet is read for its address only.
Headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: same-origin`, `Cache-Control: no-store`. Static paths are
resolved inside `web/`. Outbound requests go to fixed URLs only. Run as an
unprivileged user; the shipped unit sets `NoNewPrivileges=yes`,
`ProtectSystem=full`, `ProtectHome=read-only`, `PrivateTmp=yes` and a private
`StateDirectory`.

## Data model

Each page polls its endpoint from the same origin with `cache: 'no-store'`
(pages every 6 s, the price ticker every 30 s). Fields are optional — the UI
renders `—` for missing values — but responses must be fast and must never
return zeros or empty objects on transient upstream errors.

**Liveness.** Every payload carries enough for one shared pill mapping
(`connState` in `common.js`): `error` or `online: false` → OFFLINE (red),
`stale: true` → CACHED (amber), otherwise LIVE (green). `stale` is set by the
server when a cached answer is older than its threshold — 15 s for the
snapshot (0.9 s sampler), 60 s for performance (6 s), 90 s for decentralisation
(6 s) and 90 s for economics (10 s) — and the footer's data cell (`live` /
`cached` / `offline`) uses the same function, so pill and footer cannot
disagree. To use a separate
API origin, change the URL in the page and enable CORS there.

**Epoch index.** `epoch-index.json` keeps one slim row per epoch for the
longest scoring window plus 6,000 epochs (30,000 by default ≈ 36 h), not the
whole chain: rows below that are folded into carried lifetime totals
(`rewards.total`, `epochs_proposed`) and every 5,000th folded epoch keeps its
finalisation time as an anchor, so a bond span for an epoch that has been
folded away is interpolated on the real clock rather than extrapolated. The
file is rewritten at most once every five minutes (7 MB, not 63 MB) and
`summary()` answers from a cache keyed on the head and the row count.

**Scoring window.** 2,000 epochs is about 9 expected seals for the median
validator, so availability there swings by tens of points on sampling noise. A
validator whose expected seals in the base window fall under `EVIDENCE_SEALS`
(32) is scored over the shortest longer look-back (4,000 to 24,000 epochs) that
gives it that many. Set-wide numbers stay on the base window. Per row,
`measured_epochs` says which window was used; history recorded before the rule
changed is filtered by `performance-evidence.json`.

**Inactive validators.** A validator in the active set that has sealed
nothing for far longer than its weight allows is marked `inactive`: it holds
weight, but it is not working. The clock is per validator — epochs since its
last seal against a span that holds 10 expected seals of its weight (10 ×
total weight / its weight), never shorter than one base window (2,000 epochs,
≈ 1.9 h) and never longer than the 24,000-epoch look-back. A 550k validator
that has not sealed for 2,000 epochs reads inactive; a 10k one gets ~6,600
(≈ 6 h, 10 expected seals); a validator that sealed once inside its span is
slow, not inactive — the score says how slow. A validator is not judged for
its first 2,000 epochs in the active set (it cannot have sealed before it
joined), nor while its bond is newer than the base window. Set entry is dated
from the chain's own `scheduled.activate_epoch` and kept in
`set-tenure.json` next to the epoch index (`OCTRA_DASH_SET_TENURE` overrides
the path): address → epoch it entered the set, `null` for validators that
predate the file. Both pages show the flag the same way (red `INACTIVE` chip,
greyed row, score and rank `—` on /performance, empty bar in the chart), and an
inactive validator's weight still counts in the concentration figures on
/decentralization while its seals do not. On /performance it is kept out of
the score statistics (`summary.scored_validators` is the denominator,
`summary.inactive` the count), carries no rank (`rank: null`) and sorts to the
bottom whatever the column; both ranking lists keep inactive rows visible even
when the rest is collapsed to the top 20. Payload fields: per row `inactive`,
`inactive_window` (the span tested, in epochs) and `tenure_epochs` (epochs in
the active set, `null` when unknown); window level `inactive_epochs` (the
24,000 cap), `inactive_min_epochs` (2,000) and `inactive_expected_seals`
(10, `OCTRA_DASH_INACTIVE_SEALS`, `0` disables the test).

**Validator categories.** `bootstrap` marks the chain's opening validator set:
the addresses in the official node repo's `config/network.env`
(`OCTRA_VALIDATORS`), only when the file describes this chain and the on-chain
pubkey still matches. Named operators (`NAMED_VALIDATORS` in `server.py`) get a
chip of their own in another colour. Provenance and caveats are in the UI.

The payloads are documented field by field in
[docs/schemas.md](docs/schemas.md). The OCT/USD price comes from the Arkenstone
Labs oracle program on mainnet — no off-chain price API in the path.

## Upstream RPC

Server-side only: the private local node first, `https://octra.network/rpc` as
fallback.

| UI element | RPC method |
| --- | --- |
| epoch, head, state root, wallet duty | `node_status` |
| validator set, quorum, stake share | `octra_validatorSetProof` |
| bond / enrollment state | `octra_validatorEnrollment` (local node only) |
| operator wallet balance | `octra_balance` |
| consensus round, votes, reachable validators | `octra_consensusPeerStates` (local node only) |
| lifetime rewards, epochs proposed, cadence | `epoch_summaries` |
| bond / withdrawal history | `octra_transactionsByEpoch` |
| deployed commit | `octra_runtimeVersion` |
| OCT/USD price | `octra_programCall` on the oracle program: `get_price("oct-usd", 60)`, `get_last_update_epoch("oct-usd")`, `get_submission_state("oct-usd", <address>)` |

`epoch_summaries` takes up to 100 epoch ids and returns `finalized_by`,
`finalized_at` and `reward_recipients`. Host metrics come from `/proc` and
`statvfs`. Membership and enrollment views exist only on the local RPC, which
must stay private to the backend.

**The oracle program.** `PriceLedger` (owner Arkenstone Labs, source and AML
report readable with `octra_programSource` / `octra_programAbi`) keeps one
quote per pair: `oct-usd`, exponent −8, source `oct-usd-dex-1` (revision 2; the
constructor had `oct-usd-1`). Its signers republish a quote every few epochs
(~10 s). `get_price(pair, ttl)` answers only while `gate ≥ 0`, `quote_epoch ≥
gate`, the stored quote was priced under the current source revision, and
`epoch − quote_epoch ≤ ttl` (capped at 60 ≈ 3 min at today's ~2.8 s epoch);
`quote_epoch` is the epoch the price is quoted for and `update_epoch` the epoch
it was finalized. A failed read is a bare revert, so the price sampler also
reads `get_submission_state(pair, address)` — source, exponent, source and
membership versions, gate, solo, recovering, visible, quote_epoch, quorum,
seats, signers — and puts the result in `price.oracle`, with `price.status` one
of `ok`, `stale`, `paused` (`gate < 0`: owner paused the feed), `suspended`
(`gate > 0` and the stored quote is older than the gate: what an unpause or a
signer-set activation leaves behind), `requote` (source revision changed),
`recovering` (signer recovery in flight) or `unknown`. Anything but `ok` keeps
the last price, dims the ticker, and the tooltip says which it is.

The program starts in **solo mode** (1 signer, quorum 1, owner-only
governance) and is built to move to a sealed 3-signer / quorum-2 set through
`propose_transition` → two accepts → `activate_transition`, which bumps the
membership version and sets `gate = epoch + 1`, so reads are suspended until
the new quorum posts a fresh quote. The ticker shows the signer model in its
tooltip ("1 of 1 signer (solo)" → "2 of 3 signers").
