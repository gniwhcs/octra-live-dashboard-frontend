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

No validator keys, wallet files, databases, backend code, or node data are included.

## Files

```text
index.html
performance.html
decentralization.html
static/
  logo.svg
  script.js
  style.css
  header.css
```

`static/header.css` holds the shared topbar (brand lockup, page navigation, price
ticker, status pill). All three pages link the same file so their headers are
pixel-identical; `style.css` carries the dashboard-only rules. The two sub-pages
keep their own styles and scripts inline, since they do not share the dashboard's
panels.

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

## Data source

`static/script.js` requests `GET /api/snapshot` from the same origin every two
seconds (`refresh()`), using `cache: 'no-store'`. A compatible backend must
return the JSON snapshot described below. Individual fields are optional — the
UI renders `—` for missing values — but the backend should keep responses fast
(a few ms) and must not return zeros/empty objects on transient upstream
errors, as the UI aborts slow in-flight requests when the next 2 s poll fires.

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
  "generated_at": 1797623995.24,        // unix seconds (informational)
  "source": "local",                    // "local" node RPC or "public" fallback

  "status": {
    "validator": "oct…",                // operator address shown under the hero
    "current_epoch": 2769590,           // chain epoch (top-left counter)
    "head_epoch": 2769589,              // committed head epoch (lag = current - head)
    "state_root": "…64 hex…",
    "timestamp": 1797623995.66,
    "wallet_duty": "waiting",
    "network_version": "v3.0.0-irmin"
  },

  "wallet": { "balance": 0, "nonce": 0 },            // OCT, operator wallet

  "validator": {                        // octra_validatorSetProof
    "validators": [                     // sorted client-side by weight
      { "address": "oct…", "pubkey": "base64", "weight": "250000000000" }
    ],
    "n": 21, "f": 6, "quorum": 15,      // quorum / set shown in the consensus card
    "validator_set_hash": "…",
    "scheduled": { "activate_epoch": "…", "validators": [ … ] }   // optional
  },

  "enrollment": {                       // octra_validatorEnrollment
    "state": "absent|bonded|ready|exiting",
    "bond": 10000000000,                // raw units (1 OCT = 1e6)
    "bonded_epoch": "…", "ready_epoch": "…",
    "exit_epoch": "…", "withdraw_epoch": "…",
    "duty": { "automatic": true, "last_pulse": "…", "max_gap": "8", "required_span": "64" }
  },

  "rewards": {
    "total": 0,                         // lifetime rewards, OCT
    "updated_at": 1797623995029         // unix milliseconds (fresh < 15 s → "live")
  },

  "network": {
    "recent_cadence_seconds": 3.77,     // median epoch spacing, seconds
    "participation_low_epoch": 2769559,
    "participation_high_epoch": 2769590,
    "participation_marks": [2769601],   // epochs signed/finalized by this identity
    "participation_total": 32,
    "participation_count": 0
  },

  "performance": {
    "epochs_proposed": 0,              // epochs sealed by this identity (finalized_by == identity)
    "epochs_since_bonded": 0,          // eligible epochs: bonded_epoch .. head
    "node_uptime_seconds": 0
  },

  "peers": {                            // octra_consensusPeerStates
    "voting": true,
    "voting_reason": null,
    "round_state": { "epoch_id": "…", "round": 0, "step": "propose|prevote|precommit" },
    "round_peers": [ … ],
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
    "cpu_history": [ 4.1, 7.6 ],        // up to 31 samples, oldest first
    "load_1m": 0.52,
    "uptime_seconds": 86000
  },

  "price": {                            // CoinGecko OCT/USD, cached 60 s
    "usd": 0.01358, "change_24h": 1.78, "updated_at": 1797623867
  },

  "release": {
    "repo": "octra-labs/lite_node", "repo_url": "https://github.com/octra-labs/lite_node",
    "branch": "mainnet", "commit": "049f9410…", "commit_at": "2026-12-18T19:04:36Z"
  }
}
```

### Performance schema — `GET /api/performance`

Served to `performance.html`; the page polls every 2 s with `cache: 'no-store'` (the backend rebuilds the payload every 4 s).

```jsonc
{
  "generated_at": 1797951948.82, "source": "local",
  "head_epoch": 2843038,
  "own_address": "oct…",               // highlighted row and ★ marker
  "own_label": "SCHNODE",
  "validator_count": 40, "quorum": 27, "f": 13,
  "total_weight_oct": 5384979.9, "hhi": 783,

  "opening": {                          // the chain's opening validator set
    "label": "bootstrap", "count": 7,   // addresses from the official node config
    "stake_oct": 3450000.0, "share_pct": 62.7,
    "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS"
  },

  "window": {                          // the 2,000-epoch scoring window
    "epochs": 2000, "first": 2841046, "last": 2843045,
    "attributed_epochs": 1968,         // epochs whose finalizer is in the set
    "cadence_median_seconds": 4.53, "cadence_p95_seconds": 8.5,
    "tx_per_epoch_mean": 11.52, "tx_per_epoch_median": 7.0,
    "tx_per_epoch_cap": 12.09,         // p90 of tx/seal used to scale throughput
    "tx_total": 23040
  },

  "summary": {
    "median_score": 94.2, "mean_score": 86.5, "p25_score": 85.4, "p75_score": 96.5,
    "median_efficiency_pct": 99.0,
    "healthy": 32, "degraded": 5, "at_risk": 3, "stale": 5,
    "new_validators": 1, "established_validators": 39
  },

  "validators": [                      // one row per active-set member
    {
      "address": "oct…", "label": "",  // label is operator-set text, escaped client-side
      "category": "",                  // "bootstrap" for the opening set, else ""
      "weight": 10000.0, "share_pct": 0.186,   // weight is OCT, share is % of the set
      "bonded_epoch": 2783048, "epochs_in_window": 2000, "is_new": false,
      "sealed": 4, "expected": 3.7, "efficiency_pct": 109.5,
      "last_sealed_epoch": 2842970, "epochs_since": 75,
      "max_gap": 658, "expected_gap": 538.5,
      "tx": 109, "tx_per_epoch": 27.2, "tx_rate_shrunk": 12.79,
      "rewards_raw": 944,              // raw units (1 OCT = 1e6)
      "rewards_proposer_raw": 944, "rewards_share_raw": 0,
      "availability": 1.0, "recency": 1.0,   // each 0..1, before weighting
      "consistency": 1.0, "throughput": 1.0,
      "consistency_baseline": 0.865,   // 1−e⁻², the random expectation
      "confidence": 0.286,             // sealed ÷ (sealed + 10)
      "score": 100.0, "rank": 1
    }
  ]
}
```

`score` = 100 × (0.45·availability + 0.20·recency + 0.20·consistency +
0.15·throughput). `expected` is integrated over the weight each validator
**actually held in each epoch** of the window: a bond or withdrawal mid-window
changes the share only from that epoch onward, so a bond increase is not scored
as missed seals while the window still contains older epochs (and a late joiner
is not penalised for epochs before it bonded). This needs a small bond history
scanned from `octra_transactionsByEpoch` (`validator_bond` / `validator_withdraw`)
and cached in the backend. `throughput` is tx/seal shrunk toward the network
median and divided by the 90th percentile of the set, capped at 1.

`rewards_raw` is **all** reward the validator received in the window, summed
over every role in `epoch_summaries[].reward_recipients`: the once-a-day
validator-share distribution (`rewards_share_raw`, the large number) plus the
small per-epoch proposer fee (`rewards_proposer_raw`). Counting only the
proposer role understated real income by ~1000× on mainnet.

### Decentralization schema — `GET /api/decentralization`

Served to `decentralization.html`; the page polls every 3 s with `cache: 'no-store'` (the backend rebuilds the payload every 6 s).

```jsonc
{
  "generated_at": 1797951948.82, "source": "local",
  "head_epoch": 2843038,
  "validator_count": 40, "quorum": 27, "f": 13, "weighted": true,
  "total_weight_oct": 5384979.9,

  "opening": {                           // the chain's opening validator set
    "label": "bootstrap", "count": 7,    // addresses from the official node config
    "stake_oct": 3450000.0, "share_pct": 62.7,
    "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS"
  },

  "nakamoto":      { "third": 4, "half": 5, "twothird": 7 },   // by voting weight
  "nakamoto_seals": { "third": 4, "half": 5, "twothird": 7 },  // by epochs finalized
  "hhi": 783, "hhi_min": 250.0,          // sum of squared shares ×10⁴
  "gini": 0.6752,
  "effective_validators": 12.8,          // 1 ÷ Σ share²
  "top_shares": { "one": 10.21, "three": 30.64, "five": 51.07, "seven": 70.57,
                  "ten": 82.08, "fifteen": 91.95, "twenty": 95.59 },

  "owners": [                            // stake ranking, one row per validator
    { "rank": 1, "address": "oct…", "category": "bootstrap",   // "" unless in the opening set
      "weight": 550000.0, "share_pct": 10.21,
      "cumulative_pct": 10.21, "bonded_epoch": 2632988,
      "seals": 197, "seal_share_pct": 10.01 }
  ],

  "cumulative": [ { "k": 1, "pct": 10.207 } ],   // top-k cumulative weight %, chart
  "lorenz":     [ { "x": 0.0, "y": 0.0 } ],      // bottom-x % of validators → weight %
  "buckets":    [ { "label": "< 20k", "lo": 0, "hi": 20000, // stake-size histogram
                    "count": 16, "share_pct": 3.04 } ],

  "seals_window": { "epochs": 2000, "first": 2841048, "last": 2843047, "attributed": 1968 },
  "new_validators": 1, "scheduled": { "activate_epoch": "2843054", "count": 40 },

  "comparison": {                        // other-chain context, cached 30 min
    "metric": "nakamoto 1/3",
    "source": "nakaflow.io (Chainflow Nakamoto Coefficient Tracker)",
    "chains": [ { "name": "Avalanche", "nakamoto": 25, "kind": "major" },
                { "name": "Namada", "nakamoto": 4, "kind": "privacy" },
                { "name": "Bitcoin", "nakamoto": 2, "kind": "pow",
                  "note": "mining pools · 16 pools · 897 blocks" },
                { "name": "Octra", "nakamoto": 4, "kind": "octra" } ],
    "octra_rank": 17, "total": 23, "beats": 7, "median_other": 9
  }
}
```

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
