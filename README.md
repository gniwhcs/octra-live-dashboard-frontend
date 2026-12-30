# Octra Live Dashboard Frontend

Static frontend for the live Octra mainnet validator dashboard.

**Live:** <https://schnode.exe.xyz/> (mainnet validator `octra schnode`)

Five pages share one header and link to each other:

| page | what it shows | data endpoint |
| --- | --- | --- |
| `/` | this validator node: status, stake, rewards, consensus, host health, 7-day rank trend | `/api/snapshot` |
| `/performance` | every validator in the active set, scored and ranked | `/api/performance` |
| `/decentralization` | stake concentration, Lorenz curve, Nakamoto coefficient, cross-chain comparison | `/api/decentralization` |
| `/octranomics` | OCT supply against the 1B cap, the burn outside it, market cap, what the bonded stake earns, the fee ladder | `/api/economics` |
| `/octrifier` | browser-only image tool: artwork / ascii output, exports at up to 1024 px | none (runs in the tab) |
| `/circle-viewer` | open any public Octra circle: id or `oct://` address in, page read from chain and framed the way the wallet client frames it | `/api/circle?circle_id=&path=` |

![Octra](static/logo.svg)

## What it shows

- **`/`** — the schnode dashboard: consensus round card (reachability ring, prevote/precommit tallies,
  quorum), epoch counter with recent cadence, validator strip (lifetime rewards,
  bonded stake, epochs proposed, est. APY), host health (memory, disk, 1 m load,
  rolling 60 s CPU chart, node uptime with restart count), rank trend chart
  (half-hourly, last 7 days: rank and its 4 h average), glossary.
- **`/performance`** — composite score per validator (availability, recency,
  consistency, throughput) over a per-validator window: a 2,000-epoch base for
  everyone, extended for low-weight validators until each score rests on
  comparable evidence, KPI tiles and tier strip, sortable ranking table with
  per-row component details, glossary.
- **`/decentralization`** — HHI, Gini, effective validators, Nakamoto ⅓ ½ ⅔,
  top-k shares, cumulative voting weight and Lorenz charts, 7-day concentration
  trend, stake-size histogram, cross-chain comparison (nakaflow.io and
  mempool.space), sortable weight table.
- **`/octranomics`** — the 1B cap as one bar and one grid of figures (on octra,
  still to mint, bonded to validators, encrypted, transparent, locked in the
  bridge vault, burned), a horizon chart projecting when the cap fills at the
  measured pace, market cap with its recorded range and CoinGecko all-time
  extremes, the reward pot and network apr in the hero card, a reward ladder
  showing each bonded validator's expected daily OCT, the quoted fee floor and
  the transactions per epoch, glossary.
- **`/circle-viewer`** — open any public Octra circle: type its id or an
  `oct://<id>/<path>` address. The backend reads `circle_info` and
  `circle_asset` over JSON-RPC, checks the blob hash, inlines the page's
  subresources (scripts, stylesheets, images, CSS `url()`), then materialises it
  exactly as the wallet client does (CSP, bridge prelude, inline scripts lifted
  to `data:` URIs) and frames it in a sandboxed iframe. It rebuilds the frame
  only when the page's blob hash changes. Sealed circles are named but not
  rendered — their bytes need the wallet client's read passphrase. A page that
  calls the circle bridge can only reach the local part: there is no wallet
  behind this frame. Opens the published octrifier circle by default.
- **`/octrifier`** — a fork of octrifier.varrock.sh in this dashboard's design
  language: upload / drop / paste an image, render it as Octra blue-and-white
  artwork (smooth, hard two-tone or dithered) or ASCII, crop a square at a
  chosen size,
  export PNG / GIF / TXT. Downloads stop at 1024 px on the longest side
  (`ARTWORK_MAX_SIDE`): the artwork is rendered at that size in the first place
  (static images and GIF frames are scaled down to it on load, high-quality
  smoothing), so the canvas in the preview *is* the file the button saves and
  nothing is resampled on the way out — a 4000×3000 upload becomes a 1024×768
  artwork, a 1200×3000 one becomes 410×1024, and anything already inside the
  limit is untouched. The preview stage fits that canvas to the window without
  ever upscaling it (CSS `max-width/height:100%`), and while the picture is
  two-tone (dither, hard two-tone) it is scaled with
  `image-rendering: pixelated` (`.preview-stage.two-tone`): a smoothed
  downscale averages blue and white into grey and hides the pattern, nearest
  keeps every screen pixel a real artwork pixel. The caption under `preview`
  names the artwork size (`dither / ordered - 1024 x 768 PNG`) and the loaded
  file's own size is in the caption beside it (`huge.png - 1024 x 768 (from
  4000 x 3000)`). A `reset` button in the controls head puts every control back
  to the value the page shipped with (read from the DOM at load, so the HTML
  stays the single source of defaults) without touching the loaded image; it is
  dimmed while nothing has changed, and auto cell size is not counted as a
  change because it rewrites its own slider from the image. Ticking `octra.forum check`
  (`preview`, under the tone controls; the heading links to octra.forum in a new
  tab) shows what octra.forum would do
  to that artwork: its uploader re-encodes every image in the browser before
  it goes on chain, stepping the longest side 1024 -> 800 -> 640 -> 480 -> 360
  -> 240 px and trying webp then jpeg at quality 0.82 -> 0.70 -> 0.56 -> 0.42
  -> 0.30, storing the first result that fits the circle's payload cap (44,000
  raw bytes for the 60 KB default, base64 included). The page runs that same
  ladder locally and paints the result decoded, so the preview shows the bytes
  the forum would keep (`jpeg q 0.3 - 640 x 480 · octra.forum would store
  this`, with the size, quality and payload in the line below). It is
  read-only: the download still saves the lossless PNG at up to 1024 px, and
  the assumptions (the 60 KB default cap; a post shows media contained in
  560 × 350) are stated in the tooltip and the legend. The `image tone` group
  offers three processors — `smooth` (a blue/white ramp), `hard two-tone` (a
  single cut) and `dither` — and, for the dither, three screens: `ordered` (an
  8 px bayer grid), `halftone dots` (an 8 px radial screen) and `diagonal hatch`
  (lines). They are the three genuinely different patterns; coarser versions
  are not separate styles any more, the `dither cell` slider does that (measured:
  bayer at 2 px differs in 0.2 % of pixels from `ordered` + cell 2 px and only
  makes the PNG bigger, 97.5 KB against 75.5 KB; bayer at 6 px is the same story
  against cell 6 px, 0.7 % of pixels, 47.4 KB against 34.0 KB). A `dither cell`
  slider (1 px-8 px, shown only for the dither processor) sets the size of a
  dither cell: at 2 px or more the source is averaged into blocks of that many
  pixels, the smaller grid is dithered, and each block is filled flat with the
  verdict, so the pattern turns chunky and the PNG shrinks a lot (a 1024×768
  photo dither goes 163 KB at 1 px, 80 KB at 2 px, 57 KB at 3 px, 47 KB at
  4 px and 34 KB at 6 px — from 4 px it fits octra.forum's 60 KB cap and is
  stored at 1024×768 webp q 0.82 instead of jpeg q 0.3 at 640×480). The dither
  controls read pattern first, tone second: `dither cell`, `threshold`
  (0-255), `dither spread` (0-128; 0 is the same picture as hard two-tone, and
  past ~128 the PNG size plateaus while the grain only grows) and `blue fade`
  (1-2.5×, the old flashbang narrowed to its useful range: it lightens the blue
  tone toward white, 10.4:1 contrast against white at 1×, 5.5:1 at 1.5× and a
  washed out 2.6:1 at 2.5×). The caption names the cell size (`dither / ordered
  (2 px cells)`). A `size` select in the export group sets the artwork's
  longest side — 1024 px (full, the cap) down through 800, 640, 480, 360 and 240
  px, the steps octra.forum's uploader itself shrinks to, so a size picked here
  is one the forum keeps instead of one it shrinks down to; the caption shows
  the result (`640 x 480 (from 4000 x 3000)`). GIF frames are kept capped at
  1024 px and re-derived from that when the scale moves, so going down and back
  up does not degrade them. The `crop & scale` button opens a dialog that does
  both for a square: the crop selector picks the region, and the same
  `export size` select sets the exported square's side (400 px by default, the
  twitter avatar size; the apply button and the file name follow — `apply
  640x640`, `name-crop-640.png`).

  The controls column reads top to bottom as one pipeline: the upload target;
  `artwork` (`artwork` / `ascii` mode and `flip palette`); `image tone` or the
  `ascii` group; then `export` anchored at the bottom, holding the `size`
  select, the `octra.forum check` line and the action row. In that row the
  primary action spans the width — `download 1024 x 768 png` (the size is in
  the label, and it reads `download gif` / `download ascii png` /
  `download ascii gif` for the other shapes) — with `crop & scale` under it;
  in ascii mode the text download takes the primary slot and `download ascii
  png` joins `crop & scale` on the second row (`download txt` is hidden
  otherwise). Disabled buttons say why (`load an image first`, `still images
  only`), the sliders show their range beside the value (`threshold 128/255`,
  `blue fade 1.00/2.50`), every control carries a one-line tooltip pointing at
  the legend (16 terms — every control the panel has, from `artwork` and
  `dither style` through `threshold` and `charset` to `crop & scale`),
  and `reset` flashes the panel it resets. Below 1080 px the layout is one column and
  the preview comes first, so a drop is visible without scrolling past the
  controls. Nothing leaves the tab; the only `/api/*`
  request is `/api/snapshot` every 30 s, which feeds the shared OCT/USD ticker and the status pill exactly as it does on the other
  pages — LIVE plus the `local node` badge while the snapshot answers, OFFLINE
  when it does not.
- OCT/USD ticker read from the Arkenstone Labs oracle program on mainnet — no
  off-chain price API in the path.

No validator keys, wallet files, databases or node data are included. The
reference backend (`server.py`) is included; it reads everything from the local
node's RPC and stores only public aggregate caches.

## Files

```text
index.html
performance.html
decentralization.html
octranomics.html
static/
  logo.svg
  base.css                    # font import, colour tokens, html/body, .shell, panels — every page
  common.js                   # helpers shared by all five pages
  script.js                   # node page logic
  style.css                   # node page only: validator strip, host health, gauges, cpu graph
  shared.css                  # rules shared by performance, decentralization and octrifier: statbox, tables, chips, charts
  performance.css             # performance page only
  decentralization.css        # decentralization page only
  octranomics.css             # octranomics page only: supply bar, ladder, chart labels
  header.css                  # topbar, spacing tokens, type scale, charts, glossary, footer
  hero.css                    # hero, sync card and rings
  octrifier.css               # octrifier page: hero, controls, preview stage, crop dialog
  circle-viewer.css           # circle viewer only: the open form and the sandboxed frame
  circle_public_prelude.js    # copy of the wallet client's public-circle bridge prelude (BSD-3-Clause, Octra Labs)
  anim.js                     # animation layer: FLIP rows, tweened numbers, morphing charts
  octrifier/
    app.js                    # octrifier UI and export pipeline (ES module)
    processor.mjs             # image → artwork / ascii pixel work
    omggif.js gif.js gif.worker.js  # GIF encode/decode used by app.js
octrifier.html                # the /octrifier page (loads common.js + static/octrifier/)
circle-viewer.html            # the /circle-viewer page: opens any public circle
server.py                     # reference backend (every /api/* endpoint)
deploy/octra-dashboard.service # systemd unit that runs server.py
docs/schemas.md               # JSON payloads returned by the three endpoints
docs/design-notes.md          # layout rationale, scoring detail, payload notes
```

All pages link the same `header.css`, so their topbars (brand, page
navigation behind a hamburger, price ticker, status pill) are pixel-identical.
Every bordered box in the bar — ticker, status pill and the hamburger — takes
its height from `--top-box` on `.topbar` (34 px; 40 px on phones, where it is
also the button's tap target), so the three line up edge to edge; the pill's
spans stretch to fill it, which keeps the dotted dividers border to border.
The brand is the ring and the wordmark `octra`, vertically centred as one unit
and nothing else: the page name is already in the hero title, the tab title
and the nav, so it is not repeated under the wordmark. With the brand down to
118–127 px the bar keeps the price ticker down to a 760 px viewport.
Every page links `base.css` first and `header.css` and `hero.css` next;
the rules a page does not share with any other live in that page's own
stylesheet, linked last (there is no inline `<style>` in any page).

`common.js` holds the helpers they share: `$`, `REFRESH_MS`, `fmt`, `esc`,
`octShort`/`octCompact`, `usdPrice`/`renderPrice`, `refreshPrice`,
`startPriceTicker`, `startSnapshotTicker`, `renderRelease`, `tick`,
`renderSourceBadge`, `renderConnection` (one state word — `live`, `degraded`,
`stale` or `offline` — sets the pill's label and its dot's colour together).

`anim.js` sits on top of all five pages and animates what each refresh
changes, without touching the page code: it wraps the render functions
(`update`, `render`, `renderTable`, `renderOwners`, `renderComparison`,
`renderCumulative`, `renderLorenz`, `renderTrend`, `drawRankTrend`,
`renderPrice`), snapshots the DOM before the call and animates the difference
after it — rows slide to their new position (FLIP), bars scale from their old
width, numbers count through intermediate values keeping prefix, suffix,
grouping and decimals, and SVG paths morph point by point (a whole-chart
crossfade when the point count changes). It honours
`prefers-reduced-motion: reduce`. Two query parameters: `?anim=0` turns it off,
`?demo=1` jitters the fetched payload so there is something to animate on every
refresh. Both are query parameters only — the pages carry no visible control
(loaded as `static/anim.js?v=2`). On `/octrifier` the only hook that resolves is
`renderPrice`, so there it just animates the ticker.

## Conventions

Spacing is declared once in `static/header.css`:

| what | rule |
| --- | --- |
| page gutter | `--gutter: clamp(14px, 5.8vw, 60px)`; `.shell` is `min(1440px, 100% - 2*gutter)`, centred |
| space between blocks | `--gap-section: clamp(10px, 1.4vh, 20px)`, as a flex `gap` on `.shell` — no block carries its own spacing margin |
| leftover height | collects above the footer (`.shell > footer { margin-top: auto }`) |
| panel header | `min-height: clamp(48px, 6.8vh, 86px)`, `padding: clamp(8px, 1.2vh, 18px) 24px`; `17px` under 680 px |

Type is one scale, also in `header.css`; a role picks a step off the ladder and
nothing else sets a font size:

| token | size | used for |
| --- | --- | --- |
| `--t-micro` | `10px` | captions, table headers, meta labels, footer, strip labels |
| `--t-body` | `11px` | mono body text: table cells, glossary, cell and gauge labels |
| `--t-value` | `clamp(15px, 2vw, 24px)` | the big number in a top strip |
| `--t-metric` | `clamp(17px, 6.2vw, 27px)` | the big number inside a panel cell |
| `--t-head` | `15px` | panel titles |

`--font-mono` (`DM Mono`) and `--font-sans` (`DM Sans`) are named once and every
rule reads one of them.

Rules worth keeping in mind when editing:

- **The ring must hold its label.** `--ring-band: 7%` on `.sync-ring` (gauges
  keep 9 %) and `--ring-min: 116px` as a floor on `--ring-size`; the value type
  is derived from the ring size.
- **Tables fit; they do not scroll sideways.** Header cells wrap, padding scales
  with the viewport, the address column is capped, and under 680 px both tables
  switch to the existing card layout.
- **Long rankings show the top 20.** The performance chart, the ranking table
  and the weight table each render 20 rows and one `.more-btn` bar under the list
  opens the full set; the label carries the total (`show all 42 validators`, then
  `show top 20 only (42 validators in the set)`). `common.js` `syncMore(id, total,
  open, onToggle)` hides the bar when the set already fits and wires the toggle
  to the page's own flag; sorting the performance table keeps the slice.
- **Paired charts get equal columns and one height rule.** `.grid2` is
  `repeat(2, minmax(0, 1fr))`; the cumulative and Lorenz charts both use
  `pairedPlotHeight` (0.46 of width, 200–340 px) with `PAIRED_BREAK` 460, so the
  two plots are the same size and line up inside their panels.
- **One line weight table for every chart.** `common.js` `STROKE_MAIN = 2`,
  `STROKE_DASH = 1.6`, `STROKE_GUIDE = 1`; the rank trend, cpu usage, cumulative
  weight, Lorenz and trend charts all draw at their measured CSS pixel box, so
  these are CSS pixels at every viewport width. Guides and reference lines are
  the only 1 px lines. The legend keys use the same weights and colours: `i.line`
  2 px solid, `i.dash` 1.6 px (4/3 dash), `i.guide` 1 px (4/4 dash), `i` 3 px for
  a bar, `i.mark` 5x14 for the score tick; colours come from `c-*` classes that
  read the chart variables, never inline styles, and `.legend > span` centres
  every key on its label.
- **The octrifier page is a dashboard page, not a widget.** It reuses the shared
  topbar, hero, panel header and glossary; its own `octrifier.css` only styles
  what the dashboard has no vocabulary for (sliders, selects, the preview stage).
  The controls column is `minmax(272px, 300px)` wide and both panels share one
  row height (`align-items: stretch`, the preview stage is `flex: 1` with its
  content laid out inside it) so an image can only scale to fit — it never
  resizes the panel or the page. Above 1080 px the workspace itself grows
  (`.shell > .octrifier-workspace { flex: 1 1 auto }`): when the viewport is
  taller than the page the row takes the leftover height instead of leaving it
  under the legend, so the preview stage — and the artwork inside it — gets the
  whole screen; stacked at ≤ 1080 px the panels keep their content height. In
  the controls the groups stay at the top and the action buttons stay pinned to
  the bottom edge (`margin-top: auto`). `[hidden] { display: none !important }` is
  page-scoped: the grid display rules on `.range-control` would otherwise
  override the `hidden` attribute the tone controls rely on.
- **Glossary entries earn their place.** A term belongs there only when the value
  behind it is on screen, the wording is checked against the code that computes
  it, and each entry stays about as long as its neighbours (one row's height is
  its tallest entry). The glossary is a `<details>` closed by default — one
  summary line and a term count — and `common.js` remembers the open state
  across pages. Entries are alphabetical by term, case-insensitive; terms used
  on more than one page (`active set`, `bond`, `recent cadence`, `bootstrap`,
  `attributed epochs`, `quorum / f`, `seal`) are defined once in
  `SHARED_DEFS` and overwrite the page copy at load.

The reasoning and measurements behind these rules are in
[docs/design-notes.md](docs/design-notes.md).

## Deployment

The site is pure static files; serve this directory with any web server and put
a backend on the same origin at `/api/snapshot`, `/api/performance` and
`/api/decentralization`.

The two sub-pages are linked at extensionless paths (`/performance`,
`/decentralization`), so the server must resolve those to the `.html` files:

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

Expose **only** read-only, aggregated snapshot data:

- Do not expose the node's JSON-RPC (or any write/passthrough endpoint) to the
  public origin; the node's local RPC accepts transactions and validator
  control calls.
- Cache one snapshot per second in the background and serve it from memory —
  never call upstream RPC synchronously per browser request.
- Never return zeros or empty objects on transient upstream errors; keep the
  last good value per field so the UI cannot show a wrong epoch.
- Do not serve wallet files, key material, environment files or node data
  directories.
- Treat third-party inputs (validator labels, chain names, mining-pool names,
  registry addresses) as untrusted text: clamp them to short plain strings and
  escape them in the browser.

## Reference backend

`server.py` is the backend serving the live deployment: a single Python 3 file,
stdlib only, read-only and public-data only.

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

Then serve it behind a TLS-terminating reverse proxy — see
`deploy/octra-dashboard.service`. Bind `OCTRA_DASH_BIND=127.0.0.1` when a proxy
runs on the same host.

**Environment**

| variable | default | meaning |
| --- | --- | --- |
| `OCTRA_DASH_BIND` / `OCTRA_DASH_PORT` | `0.0.0.0` / `8000` | HTTP listen address |
| `OCTRA_DASH_RPC` | `http://127.0.0.1:32010/rpc` | local node RPC |
| `OCTRA_DASH_FALLBACK_RPC` | (none) | public RPC used when the local node is down (read methods only) |
| `OCTRA_DASH_DATA` / `_RELEASE` / `_REPO` | `/var/lib/octra/{data,release}`, `/opt/octra/mainnet` | node paths (read-only) |
| `OCTRA_DASH_WALLET` | `/var/lib/octra/release/wallet.json` | operator wallet (address only, for the `★` row) |
| `OCTRA_DASH_STATE` | `/var/lib/octra-dashboard/epoch-index.json` | epoch cache; history files live beside it (`weight-`, `performance-`, `decentralization-`, `price-history.json`, `node-restarts.json`, `performance-evidence.json`) |
| `OCTRA_DASH_OPENING_ENV` | `<repo>/config/network.env` | source of the `bootstrap` set |
| `OCTRA_DASH_NODE_LABEL` | (empty) | text shown for this node's own row, e.g. `SCHNODE` |
| `OCTRA_DASH_LABELS` | (empty) | `address:NAME,address:NAME` for other rows |
| `OCTRA_DASH_OPERATORS` | (empty) | `address:Operator,…` — validators grouped into the `operators` block of `/api/decentralization`. Not rendered: no operator field exists on chain, so the grouping is a hand-kept claim |
| `OCTRA_DASH_PERF_WINDOW` | `2000` | base scoring window in epochs — the floor for every validator and the span of every set-wide number |
| `OCTRA_DASH_EVIDENCE_SEALS` | `32` | expected seals a score must rest on; thin-evidence validators are measured further back, `0` disables the extension |
| `OCTRA_DASH_EVIDENCE_MAX` | `24000` | longest look-back the extension may use, in epochs |
| `OCTRA_DASH_BONDED_FEED` | `https://octrascan.io/net_state.json` | registry feed for `bonded_epoch` |
| `OCTRA_DASH_NAKAFLOW_URL` | `https://nakaflow.io/` | cross-chain comparison source |
| `OCTRA_DASH_BTC_POOLS_URL` | `https://mempool.space/api/v1/mining/pools/1w` | Bitcoin mining-pool row |
| `OCTRA_DASH_ORACLE_PROGRAM` / `_PAIR` | Arkenstone signature program / `oct-usd` | OCT/USD oracle read by the ticker |

**Endpoints** — `GET /`, `/performance`, `/decentralization` (static pages) and
`GET /api/snapshot`, `/api/performance`, `/api/decentralization` (JSON, rebuilt
in background threads every 1 s / 6 s / 6 s and served from memory). No POST, no
passthrough: `/rpc` is 404 and every POST is 405.

**Security notes**

- Serves read-only public data only. It never reads a private key; it reads
  `wallet.json` for the address only, which is already public on chain.
- Headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: same-origin`, `Cache-Control: no-store`.
- Static paths are resolved and must stay inside `web/`; `..`, backslashes and
  absolute paths are rejected. Error responses never echo exception text.
- Outbound requests are fixed URLs only (node RPC, the oracle program via that
  RPC, octrascan.io, nakaflow.io, mempool.space). No user input reaches a URL, a
  file path or a subprocess argument.
- Run it as an unprivileged user; the shipped unit sets `NoNewPrivileges=yes`,
  `ProtectSystem=full`, `ProtectHome=read-only`, `PrivateTmp=yes` and a private
  `StateDirectory`.

## Data model

Each page polls its endpoint from the same origin with `cache: 'no-store'`
(`/` every 6 s, the sub-pages every 6 s for data and 30 s for the ticker). A
compatible backend must return the JSON described below. Individual fields are
optional — the UI renders `—` for missing values — but responses must stay fast
(a few ms) and must not return zeros or empty objects on transient upstream
errors. To use a separate API origin, update the URL in `refresh()` and
configure CORS there.

### The per-validator scoring window

2,000 epochs is roughly 9 expected seals for the median validator and 3 for
the smallest, so an availability reading there swings by tens of points on
sampling noise alone (measured standard deviation: 28.8 points below 100k OCT
bond, 4.4 above 300k). A validator whose expected seals in the base window
fall under `EVIDENCE_SEALS` (32) is therefore scored over a longer look-back:
its window is the shortest of 2,000 / 4,000 / 8,000 / 12,000 / 16,000 / 24,000
epochs that gives it those seals. Heavy validators clear the bar at 2,000 and
stay there, mid-weight ones reach back a little, the smallest reach 24,000
(~28 h). Set-wide numbers (cadence, tx per epoch, throughput scale, top-5 seal
share, rewards) stay on the base 2,000-epoch window, and the window may never
reach back past the bond scan (`weight-history.json` records `scanned_from`).

The effect on 20 rolling windows: noise drops 5.3× for the smallest validators
(SD 28.8 % → 5.4 %, i.e. ±13 → ±2.4 score points) and low-confidence rows fall
from 31 to 7 of 45 — the remainder are genuine underperformers or newly
bonded. Two consequences are visible in the payload: `measured_epochs` differs
per row, and the half-hourly `performance-history.json` recorded before the
change used the old rule, so `history`, `deltas`, `oldest` and `rank_history`
are filtered to samples taken after `performance-evidence.json`'s `since`
timestamp. The node page's 7-day rank trend is not filtered (this node's own
window did not change) and can show a single step where other validators
re-ranked.

### The `bootstrap` category

The performance and decentralization pages label the chain's **opening
validator set** `bootstrap`: seven addresses read from the official node repo
(`octra-labs/lite_node`, `config/network.env`, field `OCTRA_VALIDATORS`). Two
rules keep the label honest — the config must describe this chain
(`OCTRA_CHAIN_ID=octra-mainnet`), and a marked address must still carry the
pubkey the config names. It marks the operators the chain opened with, not who
controls them today; the provenance and caveat are spelled out in the UI.

## Response schemas

The three payloads are documented field by field in
[docs/schemas.md](docs/schemas.md): `/api/snapshot`, `/api/performance` and
`/api/decentralization`, with the scoring maths and the fields nothing reads
today beside them.

## Upstream RPC used by a compatible backend

A backend reads an Octra mainnet node's JSON-RPC 2.0, server-side only: the
private local node first, `https://octra.network/rpc` as fallback.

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
| OCT/USD price (view call) | `octra_programCall` on the oracle program: `get_price("oct-usd", 60)`, `get_exponent`, `get_last_update_epoch` |

`epoch_summaries` accepts a list of epoch ids (up to 100 per call) and returns
`finalized_by`, `finalized_at` and `reward_recipients[{address, role, amount}]` —
enough to derive rewards, participation and cadence without indexing the chain.
Empty (zero-transaction) epochs have no proposer record but still have a
finalizer, so the UI counts `finalized_by`. Host metrics come from `/proc` and
`statvfs`.

The oracle is an Octra program, not a circle: its ABI is at `octra_contractAbi`
and a read is `octra_programCall[program, method, [args…]]`. `get_price(pair,
ttl)` answers only while the stored quote is no older than `ttl` **epochs**, and
the program caps `ttl` at 60 (about four minutes at the current cadence); a
revert means the stored quote is stale, not that the oracle is gone. The signer
refreshes the quote every ~15 s (it was about once a minute) and the backend
samples it on the same 15 s beat. The pair still runs in `solo_mode` with a
single signer, and the ticker mutes itself (dashed box, tooltip says how long)
once its quote is five minutes old.

For a validator node, the membership and enrollment views
(`octra_validatorEnrollment`, `octra_consensusPeerStates`, and program calls)
are only available from the node's **local** RPC, which must stay private to the
backend process and must never be proxied to the public site.
