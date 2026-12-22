# Octra Live Dashboard Frontend

Static frontend for the live Octra mainnet validator dashboard.

**Live:** <https://schnode.exe.xyz/> (mainnet validator `octra schnode`)

![Octra](static/logo.svg)

## Included

- Responsive dashboard markup (`octra schnode`, mainnet labels)
- Live validator, staking, lifetime rewards, account, transaction, host, and consensus UI
- CPU utilization chart (rolling 60-second window)
- OCT/USD price ticker with 24 h change
- Live reward freshness state and deployed source revision metadata
- Participating-epoch marks, cadence, validator quorum / set size
- Official Octra SVG logo and favicon

No validator keys, wallet files, databases, backend code, or node data are included.

## Files

```text
index.html
static/
  logo.svg
  script.js
  style.css
  header.css
```

`static/header.css` holds the shared topbar (brand lockup, page navigation, price
ticker, status pill). The deployed site links the same file from
`/performance` and `/decentralization` so all three headers are pixel-identical;
`style.css` carries the dashboard-only rules.

## Deployment

The site is pure static files; serve this directory with any web server and put
a backend at `/api/snapshot` on the same origin.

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

## Data source

`static/script.js` requests `GET /api/snapshot` from the same origin every two
seconds (`refresh()`), using `cache: 'no-store'`. A compatible backend must
return the JSON snapshot described below. Individual fields are optional — the
UI renders `—` for missing values — but the backend should keep responses fast
(a few ms) and must not return zeros/empty objects on transient upstream
errors, as the UI aborts slow in-flight requests when the next 2 s poll fires.

To use a separate API origin, update the URL in `refresh()` and configure CORS
on that API.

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
