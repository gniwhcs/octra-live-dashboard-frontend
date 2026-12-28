# Octra Live Dashboard Frontend

Static frontend for the live Octra mainnet validator dashboard.

**Live:** <https://schnode.exe.xyz/> (mainnet validator `octra schnode`)

Three pages share one header and link to each other:

| page | what it shows | data endpoint |
| --- | --- | --- |
| `/` | this validator node: status, stake, rewards, consensus, host health, 7-day rank trend | `/api/snapshot` |
| `/performance` | every validator in the active set, scored and ranked | `/api/performance` |
| `/decentralization` | stake concentration, Lorenz curve, Nakamoto coefficient, cross-chain comparison | `/api/decentralization` |

![Octra](static/logo.svg)

## What it shows

- **`/`** — consensus round card (reachability ring, prevote/precommit tallies,
  quorum), epoch counter with recent cadence, validator strip (lifetime rewards,
  bonded stake, epochs proposed, est. APY), host health (memory, disk, 1 m load,
  rolling 60 s CPU chart, node uptime with restart count), rank trend chart
  (half-hourly, last 7 days: rank and its 4 h average), glossary.
- **`/performance`** — composite score per validator (availability, recency,
  consistency, throughput), KPI tiles and tier strip, sortable ranking table
  with per-row component details, set-wide score history chart, glossary.
- **`/decentralization`** — HHI, Gini, effective validators, Nakamoto ⅓ ½ ⅔,
  top-k shares, cumulative voting weight and Lorenz charts, 7-day concentration
  trend, stake-size histogram, cross-chain comparison (nakaflow.io and
  mempool.space), sortable weight table.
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
static/
  logo.svg
  common.js                   # helpers shared by all three pages
  script.js
  style.css                   # dashboard-only rules
  header.css                  # topbar, spacing tokens, type scale, charts, glossary, footer
  hero.css                    # hero, sync card and rings — all three pages
  shared.css                  # rules shared by performance.html + decentralization.html
server.py                     # reference backend (all three /api/* endpoints)
deploy/octra-dashboard.service # systemd unit that runs server.py
docs/design-notes.md          # layout rationale, scoring detail, payload notes
```

All three pages link the same `header.css`, so their topbars (brand, page
navigation behind a hamburger, price ticker, status pill) are pixel-identical.
`common.js` holds the helpers they share: `$`, `REFRESH_MS`, `fmt`, `esc`,
`octShort`/`octCompact`, `usdPrice`/`renderPrice`, `refreshPrice`,
`renderRelease`, `tick`, `renderSourceBadge`, `renderConnection`.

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
- **Glossary entries earn their place.** A term belongs there only when the value
  behind it is on screen, the wording is checked against the code that computes
  it, and each entry stays about as long as its neighbours (one row's height is
  its tallest entry).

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
| `OCTRA_DASH_STATE` | `/var/lib/octra-dashboard/epoch-index.json` | epoch cache; history files live beside it (`weight-`, `performance-`, `decentralization-`, `price-history.json`, `node-restarts.json`) |
| `OCTRA_DASH_OPENING_ENV` | `<repo>/config/network.env` | source of the `bootstrap` set |
| `OCTRA_DASH_NODE_LABEL` | (empty) | text shown for this node's own row, e.g. `SCHNODE` |
| `OCTRA_DASH_LABELS` | (empty) | `address:NAME,address:NAME` for other rows |
| `OCTRA_DASH_OPERATORS` | (empty) | `address:Operator,…` — validators grouped into the `operators` block of `/api/decentralization`. Not rendered: no operator field exists on chain, so the grouping is a hand-kept claim |
| `OCTRA_DASH_PERF_WINDOW` | `2000` | scoring window in epochs |
| `OCTRA_DASH_BONDED_FEED` | `https://octrascan.io/net_state.json` | registry feed for `bonded_epoch` |
| `OCTRA_DASH_NAKAFLOW_URL` | `https://nakaflow.io/` | cross-chain comparison source |
| `OCTRA_DASH_BTC_POOLS_URL` | `https://mempool.space/api/v1/mining/pools/1w` | Bitcoin mining-pool row |
| `OCTRA_DASH_ORACLE_PROGRAM` / `_PAIR` | Arkenstone signature program / `oct-usd` | OCT/USD oracle read by the ticker |

**Endpoints** — `GET /`, `/performance`, `/decentralization` (static pages) and
`GET /api/snapshot`, `/api/performance`, `/api/decentralization` (JSON, rebuilt
in background threads every 1 s / 4 s / 4 s and served from memory). No POST, no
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
(`/` every 4 s, the sub-pages every 4 s for data and 30 s for the ticker). A
compatible backend must return the JSON described below. Individual fields are
optional — the UI renders `—` for missing values — but responses must stay fast
(a few ms) and must not return zeros or empty objects on transient upstream
errors. To use a separate API origin, update the URL in `refresh()` and
configure CORS there.

### The `bootstrap` category

The performance and decentralization pages label the chain's **opening
validator set** `bootstrap`: seven addresses read from the official node repo
(`octra-labs/lite_node`, `config/network.env`, field `OCTRA_VALIDATORS`). Two
rules keep the label honest — the config must describe this chain
(`OCTRA_CHAIN_ID=octra-mainnet`), and a marked address must still carry the
pubkey the config names. It marks the operators the chain opened with, not who
controls them today; the provenance and caveat are spelled out in the UI.

### Snapshot schema — `GET /api/snapshot`

```jsonc
{
  "online": true,                       // drives the LIVE / DEGRADED / OFFLINE pill
  "generated_at": 1797963098.86,
  "source": "local",                    // local node RPC or the public fallback

  "status": {                           // node_status
    "validator": "oct…", "current_epoch": 2845124, "head_epoch": 2845123,
    "state_root": "…64 hex…", "timestamp": 1797963098.86,
    "wallet_duty": "waiting", "network_version": "v3.0.0-irmin"
  },
  "wallet": { "balance": 55.28, "nonce": 15801 },

  "validator": {                        // octra_validatorSetProof
    "validators": [ { "address": "oct…", "weight": "250000000000" } ],
    "n": 40, "f": 13, "quorum": 27, "validator_set_hash": "…",
    "scheduled": { "activate_epoch": "…", "weighted": true, "count": 40,
                   "addresses": [ "oct…", … ] }     // optional, next set
  },
  "enrollment": {                       // octra_validatorEnrollment
    "state": "ready",                   // absent | bonded | ready | exiting
    "bond": 300000000000,               // raw units (1 OCT = 1e6)
    "bonded_epoch": "2771773", "ready_epoch": "2772036",
    "exit_epoch": "…", "withdraw_epoch": "…",
    "duty": { "automatic": true, "last_pulse": "…", "max_gap": "8", "required_span": "64" }
  },
  "rewards": {
    "total": 46.865112, "total_raw": 46865112, "total_oct": "46.865112",
    "updated_at": 1797963096265        // unix ms; fresh < 15 s reads as "live"
  },
  "network": {
    "recent_cadence_seconds": 5.51, "recent_cadence_p95_seconds": 11.1,
    "participation_low_epoch": 2845092, "participation_high_epoch": 2845123,
    "participation_marks": [2845108], "participation_total": 32, "participation_count": 6
  },

  "rank_trend": {                       // this node's own place in /performance
    "address": "oct…",
    "series": [[1797961200, 9, 96.2], [1797963000, 7, 95.8]],   // [t, rank, score]
    "deltas": {                         // places gained/lost, lower rank is better
      "day":  { "rank": 3, "avg_rank": 1.2, "score": 4.2, "hours": 24.1 },
      "week": { "rank": null, "avg_rank": null, "score": null, "hours": null }
    },
    "oldest": { "rank": -11, "avg_rank": 3.1, "score": null, "hours": 15.3, "usable": true },
    "span_seconds": 54997
  },

  "performance": {
    "epochs_proposed": 1989,            // lifetime, finalized_by == this identity
    "epochs_since_bonded": 73351,
    "recent_sealed": 110, "recent_total": 2000,
    "node_uptime_seconds": 330302,
    "node_restarts": { "count_24h": 0, "count_7d": 1, "count_total": 1,
                       "last_start": 1798404680, "tracked_since": 1798404680 }
  },

  "peers": {                            // octra_consensusPeerStates
    "voting": true, "voting_reason": null,
    "round_state": { "epoch_id": "…", "round": 0, "step": "propose|prevote|precommit" },
    "round_peer_count": 0, "round_agreed": false,
    "round_votes": {
      "quorum": 16, "quorum_weight": "3014488666667",
      "prevotes": { "voters": 16, "weight": "3037000000000" },   // or null
      "precommits": null
    },
    "reachable_validators": 0,          // set members heard from in the last 2 min
    "peer_states_known": 0, "p2p_diagnostics": { "connected": 12, "known": 40 }
  },

  "host": {
    "memory_total_bytes": 8900000000, "memory_used_bytes": 1500000000, "memory_used_pct": 17.0,
    "disk_total_bytes": 1000000000000, "disk_used_bytes": 106000000000, "disk_used_pct": 10.6,
    "cpu_used_pct": 7.58,
    "cpu_history": [ 4.1, 7.6 ],        // up to 61 samples at 1 s = the 60 s axis
    "load_1m": 0.52, "cpu_count": 4, "uptime_seconds": 86000
  },

  "price": {                            // OCT/USD from the on-chain oracle
    "usd": 0.01460471, "change_24h": null, "updated_at": 1798476668,
    "quote_epoch": 2934081, "pair": "oct-usd", "source": "oracle"
  },
  "release": {
    "repo": "octra-labs/lite_node", "repo_url": "https://github.com/octra-labs/lite_node",
    "branch": "mainnet", "commit": "049f9410…", "commit_at": "2026-12-18T19:04:36Z"
  }
}
```

`rank_trend.series` is one sample per half hour, up to 336 (a week); the page
draws the rank and a trailing 4 h mean. `price.change_24h` compares the current
quote with the dashboard's own oracle sample from 24 h earlier, so it stays
`null` until a day of samples exists.

### Performance schema — `GET /api/performance`

```jsonc
{
  "generated_at": 1797963100.12, "source": "local",
  "current_epoch": 2845109, "head_epoch": 2845108,
  "release": { …same build stamp as the snapshot… },
  "network_version": "v3.0.0-irmin",
  "recent_cadence": { "median": 3.98, "p95": 6.77 },
  "own_address": "oct…", "own_label": "SCHNODE",
  "validator_count": 40, "quorum": 27, "f": 13,
  "total_weight_oct": 5505118.9, "hhi": 766,
  "opening": {                          // the chain's opening validator set
    "label": "bootstrap", "count": 7, "stake_oct": 3450000.0, "share_pct": 62.7,
    "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS"
  },
  "window": {                           // the 2,000-epoch scoring window
    "epochs": 2000, "first": 2843110, "last": 2845109,
    "hours": 2.52, "seconds": 9068.4, "attributed_epochs": 1958,
    "cadence_median_seconds": 4.4, "cadence_p95_seconds": 12.9,
    "tx_per_epoch_mean": 10.78, "tx_per_epoch_median": 6.0,
    "tx_per_epoch_cap": 12.28, "tx_total": 21558
  },
  "summary": {
    "median_score": 93.6, "mean_score": 85.7, "p25_score": 86.2, "p75_score": 95.3,
    "median_efficiency_pct": 103.6, "median_raw_score": 90.8,
    "healthy": 31, "degraded": 6, "at_risk": 3, "stale": 5,
    "new_validators": 0, "established_validators": 40, "low_confidence": 27,
    "top5_seal_share_pct": 50.4, "share_distribution_seen": false
  },
  "validators": [                       // one row per active-set member
    {
      "address": "oct…", "label": "", "category": "",     // "bootstrap" for the opening set
      "weight": 270000.0, "share_pct": 4.905,
      "bonded_epoch": 2793149, "epochs_in_window": 2000, "is_new": false,
      "sealed": 99, "expected": 97.6, "efficiency_pct": 101.5,
      "last_sealed_epoch": 2845094, "epochs_since": 15,
      "max_gap": 99, "expected_gap": 20.4,
      "tx": 1278, "tx_per_epoch": 12.9, "tx_rate_shrunk": 12.28,
      "rewards_raw": 10536, "rewards_proposer_raw": 10536, "rewards_share_raw": 0,
      "availability": 1.0, "recency": 1.0, "consistency": 1.0, "throughput": 1.0,
      "consistency_baseline": 0.865, "confidence": 0.908, "low_confidence": false,
      "raw_score": 100.0, "score": 99.7, "rank": 1
    }
  ],
  "history": [ { "t": 1797961200, "med": 90.8, "top5": 50.4, "lowconf": 27 } ],
  "deltas": { "day": { "med": 0.4, "top5": -0.7, "lowconf": 0 },
              "week": { "med": null, "top5": null, "lowconf": null } },
  "oldest": { "med": -0.2, "top5": -4.0, "hours": 15.3, "usable": true },
  "rank_history": { "oct…": [[1797961200, 1]] },     // per validator, last 24 h
  "rank_trend": { …same object as the snapshot's… }
}
```

`history` keeps one point per 30 min for 7 days. A `null` delta means the store
has no sample that old yet.

**Scoring.** `raw_score = 100 × (0.45·availability + 0.20·recency + 0.20·consistency + 0.15·throughput)`,
then the optimistic excess over the field median is shrunk by sample size
(`SCORE_PRIOR` = 25 seals):

    score = raw − (1 − sealed / (sealed + 25)) · max(0, raw − median(raw))

Equal scores break by `confidence` (0.75 or below flags `low_confidence`, i.e.
under ~30 seals). `expected` integrates the weight each validator actually held
in each epoch of the window (bond history from `octra_transactionsByEpoch`), so
a mid-window bond is not scored as missed seals. `throughput` is tx/seal shrunk
toward the network median and divided by the 90th percentile, capped at 1.
`consistency` is `pass_rate ÷ (1 − e⁻²)`, the share of inter-seal gaps within 2×
the expected gap normalised so a healthy validator reads 1.0. `rewards_raw`
sums every role in `reward_recipients` (proposer fee plus the periodic
validator share). Details and rationale: [docs/design-notes.md](docs/design-notes.md).

### Decentralization schema — `GET /api/decentralization`

```jsonc
{
  "generated_at": 1797963100.12, "source": "local",
  "current_epoch": 2845109, "head_epoch": 2845108,
  "release": { …same build stamp… },
  "network_version": "v3.0.0-irmin",
  "recent_cadence": { "median": 3.98, "p95": 6.77 }, "cadence_seconds": 3.22,
  "own_address": "oct…", "own_label": "SCHNODE",
  "validator_count": 40, "quorum": 27, "f": 13, "weighted": true,
  "total_weight_oct": 5505118.9,
  "opening": { "label": "bootstrap", "count": 7, "stake_oct": 3450000.0,
               "share_pct": 62.7, "source": "…" },
  "nakamoto":       { "third": 4, "half": 6, "twothird": 7 },   // by voting weight
  "nakamoto_seals": { "third": 4, "half": 5, "twothird": 7 },   // by epochs finalized
  "hhi": 766, "hhi_min": 250.0,         // Σ share² ×10⁴, floor 10⁴/n
  "hhi_norm": 0.052,                    // (hhi − floor) ÷ (10⁴ − floor): 0 equal, 1 one holder
  "gini": 0.6708,
  "effective_validators": 13.1,         // 1 ÷ Σ share²
  "top_shares": { "one": 9.99, "three": 29.97, "five": 49.95, "seven": 69.03,
                  "ten": 82.11, "fifteen": 91.76, "twenty": 95.36 },
  "owners": [                           // stake ranking, one row per validator
    { "rank": 1, "address": "oct…", "label": "", "category": "bootstrap",
      "weight": 550000.0, "share_pct": 9.99, "cumulative_pct": 9.99,
      "bonded_epoch": 2632988, "seals": 187, "seal_share_pct": 9.55 }
  ],
  "cumulative": [ { "k": 1, "pct": 9.991 } ],        // top-k cumulative weight %
  "lorenz":     [ { "x": 0.0, "y": 0.0 } ],          // bottom-x % → weight %
  "buckets":    [ { "label": "< 20k", "lo": 0, "hi": 20000, "count": 16, "share_pct": 2.97 } ],
  "operators": {                        // validators grouped by OCTRA_DASH_OPERATORS
    "mapped": 0, "entities": 41, "merged": 0,
    "nakamoto": { "third": 4, "half": 6, "twothird": 7 },
    "hhi": 753, "gini": 0.6708, "effective": 13.3,
    "top": [ { "name": "oct1W6FTkU…", "weight": 550000.0, "share_pct": 9.9, "validators": 1 } ]
  },
  "history": [ { "t": 1797972974, "hhi": 753, "hhi_norm": 0.05, "nakamoto": 4,
                 "top1": 9.9, "top5": 49.4, "top10": 82.0, "effective": 13.3, "gini": 0.67 } ],
  "deltas": { "day": { "hhi": null, "nakamoto": 0, "top1": null, "top5": null, "effective": null },
              "week": { "hhi": null, "nakamoto": null, "top1": null, "top5": null, "effective": null } },
  "oldest": { "hhi": -33, "nakamoto": 0, "top1": -0.7, "top5": -1.52, "effective": 0.7,
              "hours": 17.0, "usable": true },
  "seals_window": { "epochs": 2000, "first": 2843110, "last": 2845109, "attributed": 1958 },
  "new_validators": 0, "scheduled": { "activate_epoch": "2845110", "count": 40 },
  "comparison": {                       // other-chain context, cached 30 min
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

`kind` is `major`, `privacy`, `pow` or `octra`; chain names and pool notes are
third-party text and must be kept short and plain. `history` keeps one point per
30 min for 7 days; the trend chart hides itself until there are two samples.
Nothing on the page reads `nakamoto_seals`, `scheduled`, `oldest` or `operators`
today — they are shipped for other consumers.

### Upstream RPC used by a compatible backend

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
and a read is `octra_programCall[program, method, [args…]]`. `ttl` (seconds of
accepted staleness) is capped at 60 by the program, and a revert means the
stored quote is stale, not that the oracle is gone.

For a validator node, the membership and enrollment views
(`octra_validatorEnrollment`, `octra_consensusPeerStates`, and program calls)
are only available from the node's **local** RPC, which must stay private to the
backend process and must never be proxied to the public site.
