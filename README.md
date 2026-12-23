# Octra Live Dashboard Frontend

Static frontend for the live Octra mainnet validator dashboard.

**Live:** <https://schnode.exe.xyz/> (mainnet validator `octra schnode`)

Three pages share one header and link to each other:

| page | what it shows | data endpoint |
| --- | --- | --- |
| `/` | this validator node: stake, rewards, consensus, host health | `/api/snapshot` |
| `/performance` | every validator in the active set, scored and ranked | `/api/performance` |
| `/decentralization` | stake concentration, Lorenz curve, Nakamoto coefficient, cross-chain comparison | `/api/decentralization` |

![Octra](static/logo.svg)

## Included

- Responsive dashboard markup (`octra schnode`, mainnet labels)
- Live validator, staking, lifetime rewards, account, transaction, host, and consensus UI
- CPU utilization chart (rolling 60-second window)
- OCT/USD price ticker with 24 h change
- Live reward freshness state and deployed source revision metadata
- Participating-epoch marks, cadence, validator quorum / set size
- Official Octra SVG logo and favicon
- Validator performance ranking (`performance.html`) — composite score, component
  breakdown, efficiency and throughput, sortable table
- Stake decentralisation view (`decentralization.html`) — Gini, HHI, effective
  validators, cumulative/Lorenz charts, Nakamoto coefficient (⅓, ½, ⅔), plus a
  comparison against other proof-of-stake chains and Bitcoin mining pools, and a
  sortable validator weight table

No validator keys, wallet files, databases or node data are included. The
reference backend (`server.py`) is included; it reads everything from the local
node's RPC and stores only public aggregate caches (see *Reference backend*).

## Files

```text
index.html
performance.html
decentralization.html
static/
  logo.svg
  common.js                   # helpers shared by all three pages
  script.js
  style.css
  header.css                  # topbar, type scale, chart primitives, glossary, footer
  hero.css                    # hero, sync card and rings — all three pages
  shared.css                  # CSS shared by performance.html + decentralization.html
server.py                     # reference backend (all three /api/* endpoints)
deploy/octra-dashboard.service # systemd unit that runs server.py
```

`static/header.css` holds the shared topbar (brand lockup, page navigation, price
ticker, status pill). All three pages link the same file so their headers are
pixel-identical; `style.css` carries the dashboard-only rules.

The page links live behind a **hamburger** at the right end of the bar, next to
the status pill: the button toggles a panel anchored under it, and `common.js`
closes the panel on Escape or on a click anywhere else. As a horizontal strip the
links were the widest thing in the header, so on tablets (≤ 1140 px) they dropped
to a second row under the brand and the bar grew ~50 px. With the menu, the bar is
brand on the left and ticker + status + button on the right, on one row at every
width. The current page is still marked (`a.here`, 50 % opacity) rather than
omitted. The ticker is the one item that gives way when the row runs out: it
hides at ≤ 820 px, because brand + ticker + status + button + gaps is 703 px
measured on the longest brand and the shell is 0.884 × the viewport there.

### Spacing

One set of spacing rules, declared once in `static/header.css`, applies to all
three pages:

| what | rule |
| --- | --- |
| page gutter | `--gutter: clamp(14px, 5.8vw, 60px)`; `.shell` is `min(1440px, 100% - 2*gutter)`, centred |
| shell padding | `clamp(10px, 1.8vh, 26px) 0 clamp(6px, 1.1vh, 18px)` on laptop heights, `clamp(14px, 2.8vh, 36px)` / `clamp(8px, 0.8vh, 22px)` from 820 px up |
| space between blocks | `--gap-section: clamp(10px, 1.4vh, 20px)`, as a flex `gap` on `.shell` — one value for every pair of blocks, no block carries its own spacing margin |
| leftover height | collects above the footer (`.shell > footer { margin-top: auto }`), never as extra space between blocks |
| panel header | `min-height: clamp(48px, 6.8vh, 86px)`, `padding: clamp(8px, 1.2vh, 18px) 24px` on laptop heights; `17px` under 680 px |
| footer | `padding: 22px 0` |

The host health row keeps its natural height: `.dashboard-grid` is
`flex:0 0 auto`, so the panel is never stretched to fill leftover height. It
used to be `flex:1 1 auto` (the row absorbed spare height, which inflated the
panel on tall windows); the cap added to stop that,
`max-height:clamp(290px,30vh,360px)`, was below the panel's natural height
(317px at 1280x900) for every window under ~1080px tall, so it cut the bottom
off the gauge-stats column — the `octra-node …` uptime line sat on the panel
border. With no cap and no grow, the measured gauge-stats bottom padding is
18px at 1280x900, 1600x900, 1024x768, 1000x700, 1920x1080 and 390x844, and the
leftover height collects above the footer where the table above says it should.

This used to be two systems. The node page spaced its blocks with a flex gap on
`.shell` while the two sub-pages used a fixed `20px` `margin-bottom` on
`.panel`/`.statbox`/`.grid2` and nothing at all between the top bar and the hero
or between the hero and the first block, so the same pair of blocks was 12.6 px
apart on the node page and 20 px apart everywhere else, and the hero's top edge
moved by 12 px depending on which page you were on. The gap now lives on `.shell`
for every page; measured at 1280×900, 1440×900, 1024×768, 1920×1080 and 390×844,
every block-to-block gap is identical across the three pages.

### Typography

One type scale, declared once in `static/header.css`, is shared by all three
pages. A role picks a step off the ladder; nothing else sets a font size:

| token | size | used for |
| --- | --- | --- |
| `--t-micro` | `10px` | captions, table headers, meta labels and captions, footer, strip labels and captions |
| `--t-body` | `11px` | mono body text: table cells, glossary, cell labels, gauge labels |
| `--t-value` | `clamp(15px, 2vw, 24px)` | the big number in a top strip (`.validator-strip dd`, `.statbox .strip dd`) |
| `--t-metric` | `clamp(17px, 6.2vw, 27px)` | the big number inside a panel cell (`.gauge-stats b`, `.cpu-graph-head strong`, `.statbox .cell strong`) |
| `--t-head` | `15px` | panel titles (`.panel-title`, `.cpu-graph-head span`) |

Two font stacks are also named once — `--font-mono` (`"DM Mono", monospace`) and
`--font-sans` (`"DM Sans", …`) — and every rule reads one of them instead of
repeating the stack. `html` uses `--font-sans`; all mono text uses `--font-mono`.

The two value steps scale with **width only**. An attempt to make them
height-aware as well (so a 600 px-tall window would shrink the numbers to match
its shorter boxes) was reverted: the strip and the KPI cell are as wide in a
short window as in a tall one, so that only made the type small for no reason —
the strip value fell to 14 px at 1280×600 where it had always been 24 px.

Weights and tracking travel with the role, not the page: strip and metric values
are `--w-value: 500`; the tracking `-.035em` belongs to the strip value alone
(`--ls-value`), the KPI numbers never carried it. `dt` is bold in the UA
stylesheet, so `.validator-strip dt` / `.statbox .strip dt` set `font-weight:
400` explicitly — the `font:` shorthand they used to use did that for free.

This ladder replaced numbers that had drifted between pages: the top strip's
label and caption were 11 px on the node page and 10 px on the sub-pages, the
strip's value was `clamp(13px, 2.1vw, 24px)` against `clamp(15px, 2vw, 24px)`,
and the KPI number inside a panel was 27 px with three per-breakpoint caps
(22/23/24/27 px) on the node page against a flat 32 px on the sub-pages. The
same fact rendered at a different weight of type depending on which page you
were on. Measured after the change at 1280×900, 1440×900, 1024×768, 1280×600,
1920×1080, 1050, 999, 700, 390 and 340 px: every role resolves to the same
computed size, weight and tracking on all three pages, and no strip value or KPI
number overflows the cell it sits in.

The chart primitives — `.panel-body`, `.legend` (and its swatch rules), the bare
`svg` sizing rule, `.lbl` (axis labels) and `.trendfoot` (the reading under a
plot) — live in `header.css`, not in `shared.css` where they used to. The node
page plots a trend of its own and loads `style.css`, `header.css` and `hero.css`
only, so those rules were unreachable without a copy. `header.css` is linked by
all three pages, so one definition now serves the node page's rank trend and the
two sub-page charts. `performance.html` no longer carries its own `.trendfoot`
or `.legend[hidden]` rule.

The three second-series lines are all dashed orange (`#b35c00`) and all keyed
with the same `.legend i.dash.avg` swatch: a dashed swatch in that colour,
rather than the solid orange block or the blue dashed rule those keys used
before. A key that does not match the line it names is worse than no key.

`renderRankTrend` lives in `common.js` and draws the node's rank chart for the
node page's `rank trend` panel, taking the panel/svg/footer/legend ids as an
argument. `/performance` no longer has a rank-trend panel at all: the panel,
its wrapper and its `renderTrend(D)` call were removed from the page, along
with its glossary row (`rank trend`) — the ranking table's `#` column already
carries the same rank with the six-hour movement arrows, and the table sorts by
rank. `/api/performance` still ships `rank_trend` (it is the same object
`/api/snapshot` ships, built by `snapshot_rank_trend`), but nothing on the page
reads it now.

`static/shared.css` holds the ~100 rules that were byte-identical in the inline
`<style>` blocks of `performance.html` and `decentralization.html` (hero,
statbox, panel, sync card, table, chips, chart axes). Each page still carries its
own page-specific rules inline. The split was verified by comparing the computed
style of every element before and after at 1280 px and 390 px: identical.

`static/hero.css` is the one implementation of the hero strip (eyebrow, page
title, epoch row, the dotted meta line, the blue status card and its ring). It
used to exist twice — grown in `style.css` for the node page and as a stale copy
in `shared.css` for the two sub-pages — and the copies had drifted: the title and
epoch were sized off the viewport on one page and off the column on the other, the
tracking differed, and the ring was 130 px on the sub-pages but height-scaled to
56–88 px on the node page. All three pages now link this file last, so the hero
is the same everywhere; `style.css` and `shared.css` carry no hero selectors.

### The ring must hold its label

The status card's ring draws a value on top and a label underneath
(`median score`, `nakamoto ⅓`, `of 40`) — the label is a fixed 10 px of DM Mono
on every page, so the ring cannot simply scale down with the viewport: below a
certain size the text crosses the white band. It used to, at every breakpoint
that scaled the ring by `vh`/`vw`.

Two coupled settings keep the label inside the hole:

- `--ring-band: 7%` on `.sync-ring` (the host-health gauges keep 9%) leaves an
  86 % hole instead of 82 %.
- `--ring-min: 116px` is a floor on `--ring-size`; every breakpoint that scales
  the ring is `clamp(var(--ring-min), …, max)`, and the narrowest phone rule is
  just `var(--ring-min)`. At the floor the hole is 100 px and the widest label
  (`median score`, 70.8 px) has ~6 px of clearance at its corners.

`--ring-value` is derived from the ring size (`calc(var(--ring-size) * .245)`)
so the number keeps its proportion to the ring instead of being clamped
separately. Measured clearance between the text's bounding corners and the hole
edge at the 116 px floor: 6.3 px on /performance (`median score`), 10.9 px on
/decentralization (`nakamoto ⅓`), 19.7 px on the node page (`of 40`) — checked
at 1280, 900, 700, 390 and 330 px.

The hero meta line (`.hero-meta`) is one shared strip of dotted-separated facts.
`recent cadence` — the median gap between the last 24 finalized epochs plus its
95th percentile — is printed with the same value on every page, from one server
helper (`cadence_stats`). A container query on `.hero-copy` stacks the strip as
soon as the copy column can no longer hold it on one line, so a wrapped item
never keeps a dangling divider.

### Tables

Both ranking tables are wider than their panel at some widths (the performance
page's ten columns, the decentralization page's seven weight columns), so
`shared.css` contains a ladder of rules that each give the table room to fit
rather than making the reader scroll sideways. `.table-wrap` keeps
`overflow-x:auto` as a last resort, but it is not reached between 681px and
1920px any more.

1. Header cells wrap (`white-space: normal`, with `.arrow` kept unbroken), so a
   column's minimum width is its longest word instead of the whole label.
2. Cell padding scales with the viewport: `padding: 10px clamp(3px, .72vw, 12px)`
   with `clamp(8px, 1.5vw, 24px)` at the first and last column.
3. The address column is capped: `width`/`max-width: clamp(192px, 18vw, 240px)`.
   `max-width` is ignored on a table cell under `table-layout: auto`, so the cap
   is declared as `width` too — that was the bug that let the column grow to
   352px at 1280px while `max-width` said 260px. 192px is the measured width of
   the widest cell (an address plus a `new · 241e` chip) so the ellipsis only
   appears if content really outgrows the column.
4. The inline efficiency/throughput bars are capped at 14px, so the percentage
   beside them sets the column width instead of the bar.
5. Under 940px, the two widest body cells (`sealed / expected`,
   `rewards (window, oct)`) wrap onto two lines.
6. Under 810px, the address cell wraps its chips onto a second line inside the
   same row instead of holding the column open at its 192px floor.

Body type stays at the 11px step throughout: the fit is won with padding and
wrapping, not by shrinking the font. Measured overflow is 0 at 681, 700, 740,
760, 780, 790, 810, 820, 860, 900, 960, 1000, 1100, 1280 and 1920px on both
pages. Under 680px the tables switch to the existing card layout (each cell
labelled by its `data-label`), which is a block layout and cannot overflow.

### Glossary

Each page's glossary is a legend for the numbers that page prints: a term
belongs there only when the value behind it is on screen, and the wording is
checked against the code that computes it. A scan of the index and
performance glossaries found two such mismatches:

* `/performance` `hhi` read "0 = even, 10,000 = one holder". The index is
  `sum(share²) × 10,000` over shares that sum to 1, so an even split sits at
  10,000 ÷ n (244 with the current 41 validators), never 0. It now reads
  "floored at 10,000 ÷ n; an even split sits at that floor, one holder at
  10,000" — the wording `/decentralization` already used.
* the node page's `quorum / f` described `f` (the BFT fault bound) although
  that page prints only the quorum count (`28 / 41` in the hero). The entry
  is now `quorum` and describes just that count. `quorum / f` stays on
  `/performance` and `/decentralization`, where the `validators` KPI does
  print both (`quorum 30 · f 14`).

Keep a description the same length as its neighbours: the glossary is one
3-column grid and each row's height is its tallest entry, so a sentence that
wraps to a third line makes that row 93px against 76px for the rest.

`/performance` had 20 entries in a 3-column grid, so the last row held two and
left an empty third cell. It now carries an `expected gap` entry — the term the
`consistency` and `stale` tiles both refer to ("within 2× the expected gap",
"no seal in > 2× expected gap") but that was never defined: *"the mean gap
between seals this validator's stake implies: 1 ÷ its share of stake;
consistency and stale test 2× it."*
Removing the rank-trend panel also removed its `rank trend` glossary row, back
to 20 entries and an empty cell again; that cell now carries `raw score` — the
details row prints `raw score x → shrunk y` on every validator and nothing
defined it: *"the four-component total before the shrink toward the field
median; the details row shows raw → shrunk."* The grid is 21 entries (seven
full rows) again, and both new entries sit in a 93px row like the rest.

`static/common.js` holds the helpers all three pages used to define separately:
`$`, `REFRESH_MS`, `fmt`, `esc`, `octShort`/`octCompact`, `usdPrice`,
`renderPrice`, `refreshPrice`, `renderRelease`, `tick`, `renderSourceBadge` and
`renderConnection`. The index page loads it before `script.js`; the two
sub-pages load it before their inline `<script>`.

## Deployment

The site is pure static files; serve this directory with any web server and put
a backend on the same origin at `/api/snapshot`, `/api/performance` and
`/api/decentralization`.

The two sub-pages are linked at extensionless paths (`/performance`,
`/decentralization`), so the server must resolve those to the `.html` files.
With nginx, either add the clean-URL rule or the two explicit locations:

```nginx
location / { try_files $uri $uri.html =404; }

# or, explicitly
location = /performance      { try_files /performance.html =404; }
location = /decentralization { try_files /decentralization.html =404; }
```

```sh
# static-only preview (API calls will 404 until a backend is running)
python3 -m http.server 8000
```

### Backend hardening

The backend should expose **only** read-only, aggregated snapshot data:

- Do not expose the node's JSON-RPC (or any write/passthrough endpoint) to the
  public origin; the node's local RPC accepts transactions and validator
  control calls.
- Cache one snapshot per second in the background and serve it from memory —
  never call upstream RPC synchronously per browser request.
- Never return zeros or empty objects on transient upstream errors; keep the
  last good value per field so the UI cannot show a wrong epoch.
- Do not serve wallet files, key material, environment files or node data
  directories.
- Every value the pages interpolate into HTML is escaped in the browser, but the
  backend should still treat third-party inputs (validator labels, chain names,
  mining-pool names, registry addresses) as untrusted text and clamp them to
  short plain strings.

## Reference backend

`server.py` is the backend serving the live deployment. It is a single Python 3
file with no third-party dependencies (stdlib only), read-only and public-data
only.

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

Then serve it behind a TLS-terminating reverse proxy (the exe.dev HTTPS proxy
on port 8000, or nginx) — see `deploy/octra-dashboard.service`. Bind
`OCTRA_DASH_BIND=127.0.0.1` when a proxy runs on the same host.

**Environment**

| variable | default | meaning |
| --- | --- | --- |
| `OCTRA_DASH_BIND` / `OCTRA_DASH_PORT` | `0.0.0.0` / `8000` | HTTP listen address |
| `OCTRA_DASH_RPC` | `http://127.0.0.1:32010/rpc` | local node RPC |
| `OCTRA_DASH_FALLBACK_RPC` | (none) | public RPC used when the local node is down (read methods only) |
| `OCTRA_DASH_DATA` / `_RELEASE` / `_REPO` | `/var/lib/octra/{data,release}`, `/opt/octra/mainnet` | node paths (read-only) |
| `OCTRA_DASH_WALLET` | `/var/lib/octra/release/wallet.json` | operator wallet (address only, for the `★` row) |
| `OCTRA_DASH_STATE` | `/var/lib/octra-dashboard/epoch-index.json` | epoch cache; the weight history lives beside it as `weight-history.json` |
| `OCTRA_DASH_OPENING_ENV` | `<repo>/config/network.env` | source of the `bootstrap` set |
| `OCTRA_DASH_NODE_LABEL` | (empty) | text shown for this node's own row, e.g. `SCHNODE` |
| `OCTRA_DASH_LABELS` | (empty) | `address:NAME,address:NAME` for other rows |
| `OCTRA_DASH_OPERATORS` | (empty) | `address:Operator,address:Operator` — validators mapped to the same operator are grouped in the `operators` block of `/api/decentralization`. The page does not render it: no operator field exists on chain, so the grouping is a hand-kept claim rather than verified data |
| `OCTRA_DASH_PERF_WINDOW` | `2000` | scoring window in epochs |
| `OCTRA_DASH_BONDED_FEED` | `https://octrascan.io/net_state.json` | registry feed for `bonded_epoch` |
| `OCTRA_DASH_NAKAFLOW_URL` | `https://nakaflow.io/` | cross-chain comparison source |
| `OCTRA_DASH_BTC_POOLS_URL` | `https://mempool.space/api/v1/mining/pools/1w` | Bitcoin mining-pool row |

**Endpoints** — `GET /`, `/performance`, `/decentralization` (static pages),
`GET /api/snapshot`, `/api/performance`, `/api/decentralization` (JSON, rebuilt
in background threads: 1 s / 4 s / 4 s and served from memory, so a request
never waits on upstream RPC). No POST, no passthrough: `/rpc` is 404 and every
POST is 405. `OPTIONS`/`HEAD` are not special-cased.

**Security notes**

- Serves only read-only public data. It never reads a private key; it reads
  `wallet.json` for the address only and never returns it except through
  `own_address`/`status.validator` (already public on chain).
- Response headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: same-origin`, `Cache-Control: no-store`.
- Static file paths are resolved and required to stay inside `web/`; `..`,
  backslashes and absolute paths are rejected.
- Error responses never echo exception text (paths, upstream URLs) — only
  `{"error":"internal error"}`.
- Third-party text (chain names, mining-pool names, `OCTRA_DASH_LABELS`) is
  clamped to short printable strings in the backend and HTML-escaped again in
  the browser (`esc()`), because it is the only externally sourced text on the
  site.
- Outbound requests are fixed URLs only (CoinGecko, nakaflow.io,
  mempool.space, octrascan.io, and the configured RPC). No user input reaches
  a URL, a file path, or a subprocess argument.
- Run it as an unprivileged user; the shipped unit sets `NoNewPrivileges=yes`,
  `ProtectSystem=full`, `ProtectHome=read-only`, `PrivateTmp=yes` and a private
  `StateDirectory`.

## Data source

`static/script.js` requests `GET /api/snapshot` from the same origin every four
seconds (`REFRESH_MS`, `refresh()`), using `cache: 'no-store'`. A compatible backend must
return the JSON snapshot described below. Individual fields are optional — the
UI renders `—` for missing values — but the backend should keep responses fast
(a few ms) and must not return zeros/empty objects on transient upstream
errors, as the UI aborts slow in-flight requests when the next 4 s poll fires.

To use a separate API origin, update the URL in `refresh()` and configure CORS
on that API.

### The `bootstrap` category

The performance and decentralization pages label a distinct set of validators
`bootstrap`: the chain's **opening validator set**. The list is not maintained
here — it is read from the official node repository
(`octra-labs/lite_node`) at `config/network.env`, field `OCTRA_VALIDATORS`,
which ships seven addresses together with their consensus pubkeys. That same
file lists them as the only authorized `OCTRA_STATE_SYNC_EXPORTERS`, and they
have been in the active set since epoch 0.

Two rules keep the label honest:

* the config file must describe this chain (`OCTRA_CHAIN_ID=octra-mainnet`), so
  a devnet or testnet config never labels mainnet validators;
* a marked address must still carry the pubkey the config names, so an address
  that changes hands loses the label.

What it means: these are the operators the chain opened with, not a statement
about who controls them today. The pages show it as a category chip, a legend
count (`bootstrap · 7 validators · 62.7% of stake`), and a glossary entry that
spells out the provenance and the caveat. Because the set holds a majority of
the voting weight, the Nakamoto coefficients are largely a count of it.

Override the config path with `OCTRA_DASH_OPENING_ENV` if the node checkout
lives elsewhere.

### Snapshot schema

```jsonc
{
  "online": true,                       // drives the LIVE / DEGRADED / OFFLINE pill
  "generated_at": 1797963098.86,        // unix seconds (informational)
  "source": "local",                    // "local" node RPC or "public" fallback

  "status": {
    "validator": "oct…",                // operator address shown under the hero
    "current_epoch": 2845124,           // chain epoch (top-left counter)
    "head_epoch": 2845123,              // committed head epoch (lag = current - head)
    "state_root": "…64 hex…",
    "timestamp": 1797963098.86,
    "wallet_duty": "waiting",
    "network_version": "v3.0.0-irmin"
  },

  "wallet": { "balance": 55.28, "nonce": 15801 },    // OCT, operator wallet

  "validator": {                        // octra_validatorSetProof
    "validators": [                     // sorted client-side by weight
      // address + weight only: the page sorts the set, sums it and looks up its
      // own address. `pubkey` (~1.9 KB of base64) was never rendered.
      { "address": "oct…", "weight": "250000000000" }
    ],
    "n": 40, "f": 13, "quorum": 27,     // quorum / set shown in the consensus card
    "validator_set_hash": "…",
    // the next set, reduced to what the page uses: is our address in it, and
    // when does it take over. A second full copy of the 40 rows was ~6 KB.
    "scheduled": { "activate_epoch": "…", "weighted": true, "count": 40,
                   "addresses": [ "oct…", … ] }   // optional
  },

  "enrollment": {                       // octra_validatorEnrollment
    "state": "ready",                  // absent | bonded | ready | exiting
    "bond": 300000000000,               // raw units (1 OCT = 1e6)
    "bonded_epoch": "2771773", "ready_epoch": "2772036",
    "exit_epoch": "…", "withdraw_epoch": "…",
    "duty": { "automatic": true, "last_pulse": "…", "max_gap": "8", "required_span": "64" }
  },

  "rewards": {
    "total": 46.865112,                 // lifetime rewards, OCT
    "total_raw": 46865112, "total_oct": "46.865112",  // exact raw units
    "updated_at": 1797963096265         // unix milliseconds (fresh < 15 s → "live")
  },

  "network": {
    "recent_cadence_seconds": 5.51,     // median epoch spacing, seconds
    "participation_low_epoch": 2845092,
    "participation_high_epoch": 2845123,
    "participation_marks": [2845108],   // epochs finalized by this identity
    "participation_total": 32,
    "participation_count": 6
  },

  "rank_trend": {                       // this node's own place in /performance
    "address": "oct…",
    // [t, rank, score], one per half-hourly sample, last 24 h. score is null on
    // samples taken before it was recorded for this address (rank is not).
    // The page plots rank (solid) and a trailing 8-sample MEAN of the rank
    // (dashed, 4 h; computed client-side, not shipped). A median over the same
    // window was compared and reads worse on this data: about 3 in 10 samples
    // are a #22+ slip, which a median discards as noise, so it sits at #7-8
    // while the node really is that far down a third of the time. The mean
    // moves 1.0 place per sample vs 8.6 for the raw rank.
    "series": [[1797961200, 9, 96.2], [1797963000, 7, 95.8]],
    // places gained (+) or lost (-) — a lower rank is better, so the sign is
    // flipped relative to the rank numbers themselves. avg_rank is the same
    // delta for the 4 h mean.
    "deltas": {
      "day":  { "rank": 3, "avg_rank": 1.2, "score": 4.2, "hours": 24.1 },
      "week": { "rank": null, "avg_rank": null, "score": null, "hours": null }
    },
    // the oldest sample, for a store younger than a day: same idea, real age
    "oldest": { "rank": -11, "avg_rank": 3.1, "score": null, "hours": 15.3, "usable": true },
    "span_seconds": 54997
  },

  "performance": {
    "epochs_proposed": 1989,           // lifetime: epochs sealed by this identity (finalized_by == identity)
    "epochs_since_bonded": 73351,      // lifetime denominator: bonded_epoch .. head
    "recent_sealed": 110,              // same count over the last 2,000 epochs
    "recent_total": 2000,              // epochs available in that window (the /performance window)
    "node_uptime_seconds": 330302
  },

  "peers": {                            // octra_consensusPeerStates
    "voting": true,
    "voting_reason": null,
    "round_state": { "epoch_id": "…", "round": 0, "step": "propose|prevote|precommit" },
    // round_peers (38 rows, ~4.7 KB per poll) is served only as a count
    "round_peer_count": 0,
    "round_agreed": false,
    "round_votes": {
      "quorum": 16,                    // seats needed to finalize
      "quorum_weight": "3014488666667", // raw voting weight needed (2/3 of bonded stake)
      "prevotes": { "voters": 16, "weight": "3037000000000" },  // largest tally, or null
      "precommits": null
    },
    "reachable_validators": 0,          // set members heard from in the last 2 min
    "peer_states_known": 0,             // rows in the node's peer-state table
    "p2p_diagnostics": { "connected": 12, "known": 40 }
  },

  "host": {
    "memory_total_bytes": 8900000000, "memory_used_bytes": 1500000000, "memory_used_pct": 17.0,
    "disk_total_bytes": 1000000000000, "disk_used_bytes": 106000000000, "disk_used_pct": 10.6,
    "cpu_used_pct": 7.58,
    "cpu_history": [ 4.1, 7.6 ],        // up to 61 samples at 1 s = the 60 s the axis labels
    "load_1m": 0.52,
    "cpu_count": 4,                     // so the load average can be read against the core count
    "uptime_seconds": 86000
  },

  "price": {                            // CoinGecko OCT/USD, cached 60 s
    "usd": 0.01565, "change_24h": -5.21, "updated_at": 1797963056
  },

  "release": {
    "repo": "octra-labs/lite_node", "repo_url": "https://github.com/octra-labs/lite_node",
    "branch": "mainnet", "commit": "049f9410…", "commit_at": "2026-12-18T19:04:36Z"
  }
}
```

### Performance schema — `GET /api/performance`

Served to `performance.html`; the page polls every 4 s with `cache: 'no-store'` (the backend rebuilds the payload every 4 s).

```jsonc
{
  "generated_at": 1797963100.12, "source": "local",
  "head_epoch": 2845109,
  "release": {                          // same build stamp as the snapshot, so all three
    "repo": "octra-labs/lite_node",     // page footers print one identical source line
    "repo_url": "https://github.com/octra-labs/lite_node",
    "branch": "mainnet", "commit": "049f9410…", "commit_at": "2026-12-18T19:04:36Z"
  },
  "network_version": "v3.0.0-irmin",    // chain network version, shown in the footer
  "cadence_seconds": 4.42,               // median gap between finalized epochs in the window
                                         // (drives the "~6 epochs, 27 s" countdown, fallback 4.4)
  "own_address": "oct…",               // highlighted row and ★ marker (from wallet.json)
  "own_label": "SCHNODE",              // OCTRA_DASH_NODE_LABEL, "" if unset
  "validator_count": 40, "quorum": 27, "f": 13,
  "total_weight_oct": 5505118.9, "hhi": 766,

  "opening": {                          // the chain's opening validator set
    "label": "bootstrap", "count": 7,   // addresses from the official node config
    "stake_oct": 3450000.0, "share_pct": 62.7,
    "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS"
  },

  "window": {                          // the 2,000-epoch scoring window
    "epochs": 2000, "first": 2843110, "last": 2845109,
    "hours": 2.52, "seconds": 9068.4,  // how much wall-clock time 2,000 epochs is
    "attributed_epochs": 1958,         // epochs whose finalizer is in the set
    "cadence_median_seconds": 4.4, "cadence_p95_seconds": 12.9,  // nearest-rank over the sorted gap list
    "tx_per_epoch_mean": 10.78, "tx_per_epoch_median": 6.0,
    "tx_per_epoch_cap": 12.28,         // p90 of shrunk tx/seal, scales throughput
    "tx_total": 21558
  },

  "summary": {
    "median_score": 93.6, "mean_score": 85.7, "p25_score": 86.2, "p75_score": 95.3,
    "median_efficiency_pct": 103.6,
    "healthy": 31, "degraded": 6, "at_risk": 3, "stale": 5,
    "new_validators": 0, "established_validators": 40,
    "low_confidence": 27,              // confidence < 0.75: the score rests on a thin sample
    "top5_seal_share_pct": 50.4,       // share of attributed epochs sealed by the 5 heaviest
    "median_raw_score": 90.8,          // field median before shrinkage
    "share_distribution_seen": false   // false = no validator-share payout in this window
  },

  "validators": [                      // one row per active-set member
    {
      "address": "oct…", "label": "",  // label is operator-set text, escaped client-side
      "category": "",                  // "bootstrap" for the opening set, else ""
      "weight": 270000.0, "share_pct": 4.905,   // weight is OCT, share is % of the set
      "bonded_epoch": 2793149, "epochs_in_window": 2000, "is_new": false,
      "sealed": 99, "expected": 97.6, "efficiency_pct": 101.5,
      "last_sealed_epoch": 2845094, "epochs_since": 15,
      "max_gap": 99, "expected_gap": 20.4,
      "tx": 1278, "tx_per_epoch": 12.9, "tx_rate_shrunk": 12.28,
      "rewards_raw": 10536,            // raw units (1 OCT = 1e6), all roles
      "rewards_proposer_raw": 10536, "rewards_share_raw": 0,
      "availability": 1.0, "recency": 1.0,   // each 0..1, before weighting
      "consistency": 1.0, "throughput": 1.0,
      "consistency_baseline": 0.865,   // 1−e⁻², the random expectation
      "confidence": 0.908,             // sealed ÷ (sealed + 10)
      "low_confidence": false,         // confidence < 0.75
      "raw_score": 100.0,              // the weighted components before shrinkage
      "score": 99.7, "rank": 1
    }
  ]
}
```

`raw_score` = 100 × (0.45·availability + 0.20·recency + 0.20·consistency +
0.15·throughput). `score` shrinks only the **optimistic excess** of `raw_score`
over the field median, with `SCORE_PRIOR` = 25 seals of prior:

    score = raw − (1 − sealed / (sealed + 25)) · max(0, raw − median(raw))

so a validator with 4 seals that reads 100 loses most of its 9-point lead over
the field (→ ~95.6), a 200-seal validator keeps ~89 % of its lead, and
anything at or below the median is left exactly as measured (a validator with
no seals still scores ~5 rather than being floated up to the median). Equal
scores are broken by `confidence`. Rows with `confidence` < `LOW_CONFIDENCE`
(0.75, i.e. under ~30 seals) are flagged `low_confidence`.

`expected` is integrated over the weight each validator
**actually held in each epoch** of the window: a bond or withdrawal mid-window
changes the share only from that epoch onward, so a bond increase is not scored
as missed seals while the window still contains older epochs (and a late joiner
is not penalised for epochs before it bonded). This needs a small bond history
scanned from `octra_transactionsByEpoch` (`validator_bond` / `validator_withdraw`)
and cached in the backend. `throughput` is tx/seal shrunk toward the network
median and divided by the 90th percentile of the set, capped at 1.

`consistency` is `pass_rate ÷ (1 − e⁻²)`: `pass_rate` is the share of
inter-seal gaps within 2× the validator's expected gap, and dividing by 0.865
(the value a validator sealing at random with its own weight would reach)
makes it read 1.0 for a healthy validator at any sample size. `cadence_p95`
and the score quartiles use a nearest-rank percentile over a **sorted** list.

```jsonc
  "history": [                          // one point per 30 min, kept 7 days
    { "t": 1797961200, "med": 90.8, "top5": 50.4, "lowconf": 27 }
  ],
  // the node's own rank series — the SAME object /api/snapshot ships under
  // "rank_trend", built by the same helper. /performance no longer plots it
  // (that page's rank-trend panel was removed); it stays in the payload
  "rank_trend": {
    "address": "oct…",
    "series": [[1797961200, 9, 96.2], [1797963000, 7, 95.8]],
    "deltas": { "day": { "rank": 3, "avg_rank": 1.2, "score": 4.2, "hours": 24.1 },
                "week": { "rank": null, "avg_rank": null, "score": null, "hours": null } },
    "oldest": { "rank": -11, "avg_rank": 3.1, "score": null, "hours": 15.3, "usable": true },
    "span_seconds": 54997
  },
  "rank_history": {                     // per validator: [t, rank], last 24 h of samples
    "oct…": [[1797961200, 1], [1797963000, 1]]
  },
  "deltas": {
    "day":  { "med": 0.4, "top5": -0.7, "lowconf": 0 },
    "week": { "med": null, "top5": null, "lowconf": null }   // null: no sample that old yet
  },
  // the oldest sample in the store, quoted by the trend caption when the
  // store is younger than a day and the day/week deltas are still null
  "oldest": { "med": -0.2, "top5": -4.0, "hours": 15.3, "usable": true }
}
```

A store younger than a day has no day baseline, so the trend caption used to
print a placeholder for the first 24 h while holding hours of data. It now
quotes the oldest sample with its real age (`usable` is false until it is at
least an hour old, which is the same one-hour rule `rankBaseline` applies to the
rank-movement arrows in the table).

`deltas` / `oldest` still describe the set-wide series (`med`, `top5`,
`lowconf`). Nothing on `/performance` reads them now: the `rank trend` panel
that quoted `rank_trend`'s own `deltas`/`oldest` was removed, so the page's
only consumer of this object is gone. The node page still reads its own
`rank_trend` from `/api/snapshot`.

`rewards_raw` is **all** reward the validator received in the window, summed
over every role in `epoch_summaries[].reward_recipients`: the once-a-day
validator-share distribution (`rewards_share_raw`, the large number) plus the
small per-epoch proposer fee (`rewards_proposer_raw`). Counting only the
proposer role understated real income by ~1000× on mainnet.

### Decentralization schema — `GET /api/decentralization`

Served to `decentralization.html`; the page polls every 4 s with `cache: 'no-store'` (the backend rebuilds the payload every 4 s).

```jsonc
{
  "generated_at": 1797963100.12, "source": "local",
  "head_epoch": 2845109,
  "release": {                          // same build stamp as the snapshot, so all three
    "repo": "octra-labs/lite_node",     // page footers print one identical source line
    "repo_url": "https://github.com/octra-labs/lite_node",
    "branch": "mainnet", "commit": "049f9410…", "commit_at": "2026-12-18T19:04:36Z"
  },
  "network_version": "v3.0.0-irmin",    // chain network version, shown in the footer
  "own_address": "oct…",                 // this node, highlighted + labelled in the table
  "own_label": "SCHNODE",                // OCTRA_DASH_NODE_LABEL, "" if unset
  "validator_count": 40, "quorum": 27, "f": 13, "weighted": true,
  "total_weight_oct": 5505118.9,

  "opening": {                           // the chain's opening validator set
    "label": "bootstrap", "count": 7,    // addresses from the official node config
    "stake_oct": 3450000.0, "share_pct": 62.7,
    "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS"
  },

  "nakamoto":      { "third": 4, "half": 6, "twothird": 7 },   // by voting weight
  "nakamoto_seals": { "third": 4, "half": 5, "twothird": 7 },  // by epochs finalized
  "hhi": 766, "hhi_min": 250.0,          // sum of squared shares ×10⁴, floor 10⁴/n
  "hhi_norm": 0.052,                     // (hhi − floor) ÷ (10⁴ − floor): 0 equal, 1 one holder
  "gini": 0.6708,
  "effective_validators": 13.1,          // 1 ÷ Σ share²
  "top_shares": { "one": 9.99, "three": 29.97, "five": 49.95, "seven": 69.03,
                  "ten": 82.11, "fifteen": 91.76, "twenty": 95.36 },

  "owners": [                            // stake ranking, one row per validator
    { "rank": 1, "address": "oct…", "label": "",              // operator label, "SCHNODE" for this node
      "category": "bootstrap",         // "" unless in the opening set
      "weight": 550000.0, "share_pct": 9.99,
      "cumulative_pct": 9.99, "bonded_epoch": 2632988,   // from the registry feed; not a table column
      "seals": 187, "seal_share_pct": 9.55 }
  ],

  "cumulative": [ { "k": 1, "pct": 9.991 } ],   // top-k cumulative weight %, chart
  "lorenz":     [ { "x": 0.0, "y": 0.0 } ],    // bottom-x % of validators → weight %
  "buckets":    [ { "label": "< 20k", "lo": 0, "hi": 20000, // stake-size histogram
                    "count": 16, "share_pct": 2.97 } ],

  "operators": {                        // validators grouped by OCTRA_DASH_OPERATORS
    "mapped": 0, "entities": 41, "merged": 0,   // still computed, not rendered by the page
    "nakamoto": { "third": 4, "half": 6, "twothird": 7 },
    "hhi": 753, "gini": 0.6708, "effective": 13.3,
    "top": [ { "name": "oct1W6FTkU…", "weight": 550000.0, "share_pct": 9.9, "validators": 1 } ]
  },

  "history": [ { "t": 1797972974, "hhi": 753, "top5": 49.4, "nakamoto": 4, "effective": 13.3 } ],
  "deltas": { "day": { "hhi": null, "top5": null }, "week": { "hhi": null, "top5": null } },
  // the page hides the trend panel until there are 2 samples to draw a line from
  // the oldest sample in the store (kept for a backend that wants the same
  // fallback the other two charts carry; no cell on this page reads it now)
  "oldest": { "hhi": -33, "top5": -1.52, "nakamoto": 0, "effective": 0.7,
              "hours": 17.0, "usable": true },

  "seals_window": { "epochs": 2000, "first": 2843110, "last": 2845109, "attributed": 1958 },
  "new_validators": 0, "scheduled": { "activate_epoch": "2845110", "count": 40 },

  "comparison": {                        // other-chain context, cached 30 min
    "metric": "nakamoto 1/3",
    "source": "nakaflow.io (Chainflow Nakamoto Coefficient Tracker)",
    "chains": [ { "name": "Avalanche", "nakamoto": 25, "kind": "major" },
                { "name": "Namada", "nakamoto": 4, "kind": "privacy" },
                { "name": "Bitcoin", "nakamoto": 2, "kind": "pow",
                  "note": "mining pools · 16 pools · 895 blocks" },
                { "name": "Octra", "nakamoto": 4, "kind": "octra" } ],
    "octra_rank": 17, "total": 23, "beats": 7, "median_other": 9
  }
}
```

The concentration summary is one row of five cells under the five-cell strip
(`validators`, `top 1 share`, `top 5 share`, `top 10 share`, `bootstrap share`),
so the two grids line up column for column. The `seal nakamoto`,
`next set change` and `effective validators` cells were removed, and the
glossary rows that were only ever shown there went with them. The payload
still carries `nakamoto_seals`, `scheduled` and `effective_validators` —
nothing on the page reads the first two now, so a backend may drop them.

The trend panel is the plot alone: the four metric tiles above it were removed
(they repeated numbers the summary grid and the strip already show). `deltas`
and `oldest` are therefore shipped but unread on this page too — `history` is
all the chart needs.

Line charts and flat series: the right-hand axis of the trend chart labels the
Nakamoto series, which is a count and normally constant (4 for a set that does
not change). A constant series is drawn flat at the middle of the plot, so its
single tick label is placed beside the line at that height rather than at the
top of the axis, where the old code emitted it and where it pointed at a value
the line was not at. A varying series still gets the four gridline ticks, never
the same value printed twice.

`kind` is one of `major`, `privacy`, `pow` or `octra`; the page shows a chip for
privacy and mining-pool rows. Chain names and pool notes are third-party text —
keep them short and plain (they are escaped client-side, but they are the only
externally-sourced strings on the site). Data comes from nakaflow.io, and
Bitcoin's row from mempool.space `api/v1/mining/pools/1w`; both are cached 30
minutes with a built-in fallback list so the panel still renders offline.

### Upstream RPC used by a compatible backend

A backend for the live deployment reads an Octra mainnet node's JSON-RPC
(JSON-RPC 2.0, server-side only) — private local node RPC first, the public
endpoint `https://octra.network/rpc` as fallback:

| UI element | RPC method |
|---|---|
| epoch, head, state root, wallet duty | `node_status` |
| validator set, quorum, stake share | `octra_validatorSetProof` |
| bond / enrollment state | `octra_validatorEnrollment` (local node only) |
| operator wallet balance | `octra_balance` |
| voting, round state and vote tallies, reachable validators | `octra_consensusPeerStates` (local node only) |
| lifetime rewards, epochs proposed, cadence, participation marks | `epoch_summaries` |
| bond / withdrawal history (weight timeline for `expected`) | `octra_transactionsByEpoch` |
| deployed commit | `octra_runtimeVersion` |

`epoch_summaries` accepts a list of epoch ids (up to 100 per call) and returns
`finalized_by`, `finalized_at`, and `reward_recipients[{address, role, amount}]`,
which is enough to derive rewards, participation and cadence without indexing
the chain. `finalized_by` is the epoch proposer: it equals the proposer reward
recipient whenever a record exists, and empty (zero-transaction) epochs have no
proposer record but still have a finalizer, so the UI counts `finalized_by`.
Host metrics come from `/proc` and `statvfs`; the price ticker from
CoinGecko `simple/price?ids=octra&vs_currencies=usd&include_24hr_change=true`.

For a validator node the membership and enrollment views (`octra_validatorEnrollment`,
`octra_consensusPeerStates`) are only available from the node's **local** RPC,
which must stay private to the backend process and must never be proxied to the
public site.
