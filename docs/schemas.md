# Response schemas

The JSON the four `/api/*` endpoints return, as served by `server.py`.
Individual fields are optional — the UI renders `—` for missing values — but
responses must stay fast (a few ms) and must not return zeros or empty objects
on transient upstream errors.

## Liveness, staleness and errors

One mapping serves every page (`connState` in `common.js`), so the pill, the
connection dot and the footer's data cell always agree:

| answer | pill | footer |
| --- | --- | --- |
| `stale: true` (or `status.stale`), no error | CACHED | `cached` |
| `online: false`, or `error` set, or no answer at all | OFFLINE | `offline` |
| anything else | LIVE | `live` |

* `/api/snapshot` always answers 200. With no node it reports `online: false`,
  `stale: true` (the status block is the last good one) and `source: "none"`.
  Before the first sample exists the body is a stub: `online: false`,
  `stub: true`, `source: "none"`, `error` explaining why, zeros only where a
  shape is needed.
* `/api/performance`, `/api/decentralization` and `/api/economics` answer 200
  with `{"error": "the node has not answered yet", "online": false}` until the
  first build succeeds — the same body at cold start and while the node is
  down, never a 500 for missing data.
* Staleness thresholds, all well above the sampler cadence: snapshot 15 s
  (0.9 s sampler), performance 60 s (6 s), decentralisation 90 s (6 s),
  economics 90 s (10 s). A 500 is reserved for a genuine bug.

## Snapshot — `GET /api/snapshot`

```jsonc
{
  "online": true,                       // a node answered this second
  "stale": false,                       // true when the status block is the last good one
  "generated_at": 1797963098.86,
  "source": "local",                    // "local", "public", or "none" when no node answered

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
    "usd": 0.01460471, "change_24h": null,
    "updated_at": 1798476668,           // last successful read, unix seconds
    // quote_epoch is the epoch the price is quoted FOR (what get_price
    // measures staleness against); update_epoch is the epoch it was finalized in
    "quote_epoch": 3016410, "update_epoch": 3016411,
    "quote_age_epochs": 3, "head_epoch": 3016413,   // at the last read
    "ttl_epochs": 60, "pair": "oct-usd", "source": "oracle",
    // ok | stale | paused | suspended | requote | recovering | unknown — see below
    "status": "ok",
    "oracle": {                         // the program's own state, one read
      "program": "oct3y7Bq…SN48", "pair": "oct-usd", "ttl_epochs": 60, "readable": true,
      "source": "oct-usd-dex-1", "source_version": 2, "membership_version": 1, "exponent": -8,
      "signers": ["oct743jh…eNB"], "seats": 1, "quorum": 1, "solo": true,
      "gate": 0, "recovering": false, "visible": true
    }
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

The oracle is the Arkenstone Labs `PriceLedger` program: one quote per pair,
`get_price(pair, ttl)` answers only while `gate ≥ 0`, `quote_epoch ≥ gate`, the
stored quote was priced under the current `source_version`, and `epoch −
quote_epoch ≤ ttl` (the program caps `ttl` at 60, ~3 min at today's cadence).
`quote_epoch` is the epoch the price is quoted for — the one staleness is
measured from — and `update_epoch` the epoch the quote was finalized:
`quote_epoch ≤ update_epoch`. `quote_age_epochs` is `head_epoch − quote_epoch`
at the last read; `ttl_epochs` is the ttl the backend asks for (60). Reading
`get_price` fails silently (bare revert), so the backend also reads
`get_submission_state(pair, address)` every cycle:
`source|exponent|source_version|membership_version|gate|solo|recovering|visible|quote_epoch|quorum|seats|signers…`.
From that, `status` is one of:

| status | meaning |
| --- | --- |
| `ok` | quote readable and inside the ttl |
| `stale` | `get_price` refused and the state looks healthy: the quote is older than the ttl |
| `paused` | `gate < 0`: the owner paused the feed (`set_paused(1)`), every read reverts |
| `suspended` | `gate > 0` and `quote_epoch < gate`: a quote at or after `gate` is still needed — what `set_paused(0)` and a signer-set activation leave behind |
| `requote` | `visible` false with a fresh gate: the source revision changed, a quote under the new source is needed |
| `recovering` | signer recovery in flight (`recovering = 1`; in solo mode `gate = -1` too) |
| `unknown` | the program's state could not be read (node down, or not this pair) |

While `status` is not `ok` the last successful price is kept (`usd`,
`change_24h`, `updated_at` unchanged) and the page dims the ticker; the tooltip
says which state it is in. `updated_at` is when the backend last read a fresh
quote, so a payload without `status` still mutes once `updated_at` is more
than five minutes behind. `oracle.readable` is false when the state read
failed (then only `program`, `pair`, `ttl_epochs` are present). `oracle.solo`
is the 1-of-1 mode the program starts in; a sealed set reports `solo: false`
with `quorum` of `seats` (seats ≤ 5) and the `signers` list.

## Performance — `GET /api/performance`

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
  // every chip a validator row can carry, in display order; a row carries at
  // most one: the opening set first, then the named operators (NAMED_VALIDATORS
  // in server.py). class is the CSS hook, note the tooltip / legend wording.
  "categories": [
    { "key": "bootstrap", "label": "BOOTSTRAP", "class": "boot",
      "note": "opening validator set · listed in octra-labs/lite_node config/network.env (OCTRA_VALIDATORS), pubkey matches",
      "count": 7, "stake_oct": 3450000.0, "share_pct": 62.7 },
    { "key": "octussy", "label": "OCTUSSY", "class": "octussy",
      "note": "Pack's validator", "count": 1, "stake_oct": 200000.0, "share_pct": 3.19 }
  ],
  "window": {                           // the base scoring window (floor per validator)
    "epochs": 2000, "first": 2843110, "last": 2845109,
    "hours": 2.52, "seconds": 9068.4, "attributed_epochs": 1958,
    "cadence_median_seconds": 4.4, "cadence_p95_seconds": 12.9,
    "tx_per_epoch_mean": 10.78, "tx_per_epoch_median": 6.0,
    "tx_per_epoch_cap": 12.28, "tx_total": 21558,
    // per-validator extension: rows below 32 expected seals are measured back
    // over the shortest ladder rung that gives them those seals
    "evidence_min_seals": 32.0, "evidence_max_epochs": 24000,
    "evidence_ladder": [2000, 4000, 8000, 12000, 16000, 24000],
    "extended_validators": 31, "longest_measured_epochs": 24000,
    "median_measured_epochs": 24000,
    "evidence_since": 1798504518         // unix time the rule took effect; null when off
  },
  "window": { "epochs": 2000, "first": 2843110, "last": 2845109, "hours": 2.4,
              "inactive_epochs": 24000,     // cap on the inactive look-back
              "inactive_min_epochs": 2000,  // floor: one base window in the active set
              "inactive_expected_seals": 10.0 },  // expected seals the span must hold
  "summary": {
    "median_score": 93.6, "mean_score": 85.7, "p25_score": 86.2, "p75_score": 95.3,
    "median_efficiency_pct": 103.6, "median_raw_score": 90.8,
    // the score figures describe the validators that are working:
    // healthy + degraded + at_risk == scored_validators
    "scored_validators": 40, "inactive": 0,
    "healthy": 31, "degraded": 6, "at_risk": 3, "stale": 5,
    "new_validators": 0, "established_validators": 40, "low_confidence": 27,
    "extended_validators": 31,
    "top5_seal_share_pct": 50.4, "share_distribution_seen": false
  },
  "validators": [                       // one row per active-set member
    {
      "address": "oct…", "label": "", "category": "",     // chip key: "bootstrap" | a named one | ""
      "weight": 270000.0, "share_pct": 4.905,
      "bonded_epoch": 2793149, "epochs_in_window": 2000, "is_new": false,
      // measured_epochs is this row's own window (2,000 when not extended)
      "measured_epochs": 2000, "measured_hours": 2.52,
      "window_extended": false, "window_first_epoch": 2843110,
      "sealed": 99, "expected": 97.6, "efficiency_pct": 101.5,
      "last_sealed_epoch": 2845094, "epochs_since": 15,
      "max_gap": 99, "expected_gap": 20.4,
      "tx": 1278, "tx_per_epoch": 12.9, "tx_rate_shrunk": 12.28,
      "rewards_raw": 10536, "rewards_proposer_raw": 10536, "rewards_share_raw": 0,
      "availability": 1.0, "recency": 1.0, "consistency": 1.0, "throughput": 1.0,
      "consistency_baseline": 0.865, "confidence": 0.908, "low_confidence": false,
      // inactive: no seal for `inactive_window` epochs, see below
      "inactive": false, "inactive_window": 2000, "tenure_epochs": null,
      "raw_score": 100.0, "score": 99.7, "rank": 1   // rank is null while inactive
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
has no sample that old yet. When the per-validator evidence window is on,
`history`, `deltas`, `oldest` and `rank_history` only carry samples taken at or
after `window.evidence_since`: the stored series before that timestamp was
recorded under the base-window-only rule (median score and low confidence step
at the change), so it is not compared against today's reading. The week delta
returns a day after the change and `rank_history` fills back over 24 h.

**Scoring.** `raw_score = 100 × (0.45·availability + 0.20·recency + 0.20·consistency + 0.15·throughput)`,
then the optimistic excess over the field median is shrunk by sample size
(`SCORE_PRIOR` = 25 seals):

    score = raw − (1 − sealed / (sealed + 25)) · max(0, raw − median(raw))

Equal scores break by `confidence` (0.75 or below flags `low_confidence`, i.e.
under ~30 seals). A row is `inactive` when it is in the active set and has
sealed nothing for far longer than its weight allows: epochs since its last
seal (`last_epoch − last_sealed_epoch`, read from the epoch index over the
24,000-epoch look-back) at or past `inactive_window`, where

    inactive_window = clamp(round(inactive_expected_seals × total_weight ÷ weight),
                            inactive_min_epochs, inactive_epochs)

— 10 expected seals, 2,000 epochs at the floor, 24,000 at the cap. A 550k
validator that has not sealed for 2,000 epochs (~1.9 h, ~160 expected seals)
reads inactive; a 10k one gets ~6,600 (~6 h, 10 expected seals, a zero there is
e^-10 by chance); a validator that sealed once inside its span is slow, not
inactive — the score says how slow. It is not judged for its first
`inactive_min_epochs` in the active set (`tenure_epochs` below that is the
grace period; a validator cannot have sealed before it joined) nor while
`is_new`, and the same test runs on this page and on `/api/decentralization`.
`tenure_epochs` is `last_epoch − admitted + 1` where `admitted` is the epoch
the validator entered the active set (`set-tenure.json`, dated from the chain's
`scheduled.activate_epoch`); it is `null` when unknown, and unknown tenure
passes the gate. Inactive rows keep `score` 0.0, carry `rank: null` and sort to the
bottom, the page prints — for the score and the rank, and they are left out of
the score statistics (`median_score`, `mean_score`, `p25_score`, `p75_score`,
`median_efficiency_pct`, `median_raw_score`, the shrink baseline,
`healthy`/`degraded`/`at_risk`, `stale`, `low_confidence`) and counted in
`summary.inactive` instead. `expected` integrates the weight each validator actually held
in each epoch of its window (bond history from `octra_transactionsByEpoch`), so
a mid-window bond is not scored as missed seals. The window is per validator: a
row whose expected seals over the base 2,000 epochs fall under
`evidence_min_seals` (32) is scored over the shortest of `evidence_ladder`
(2,000 → 24,000 epochs) that gives it those seals, so `sealed`, `expected`,
`max_gap`, `tx_per_epoch` and the four components span `measured_epochs`, not
the base window. `epg` (the expected gap, 1 ÷ share) is unchanged; `exposed`
counts the epochs it was bonded inside its own window. The extension cannot
reach back past the bond scan floor, so `measured_epochs` on a freshly built
`weight-history.json` is shorter than the ladder until the scan catches up. `throughput` is tx/seal shrunk
toward the network median and divided by the 90th percentile, capped at 1.
`consistency` is `pass_rate ÷ (1 − e⁻²)`, the share of inter-seal gaps within 2×
the expected gap normalised so a healthy validator reads 1.0. `rewards_raw`
sums every role in `reward_recipients` (proposer fee plus the periodic
validator share). Details and rationale: [design-notes.md](design-notes.md).

## Decentralization — `GET /api/decentralization`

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
  "categories": [ …same list as /api/performance… ],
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
      "bonded_epoch": 2632988, "seals": 187, "seal_share_pct": 9.55,
      "inactive": false,                 // same rule as /api/performance
      "inactive_window": 2000, "tenure_epochs": null },  // span tested / set age
  ],
  // validators that hold weight but have not sealed for longer than their
  // weight allows (see /api/performance): the weight-based figures (hhi,
  // nakamoto, top_shares, buckets, gini) count their bond, the seal-based
  // ones (nakamoto_seals, seal_share_pct) do not
  "inactive": { "count": 0, "share_pct": 0.0, "seal_share_pct": 0.0, "addresses": [],
                "window_epochs": 24000,     // cap on the look-back (per owner:
                "min_epochs": 2000,         //   owner.inactive_window)
                "expected_seals": 10.0 },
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
    "source": "nakaflow.io (Chainflow, PoS) · mempool.space, litecoinspace.org, zecblock.com (PoW pools)",
    "chains": [ { "name": "Avalanche", "nakamoto": 25, "kind": "major" },
                { "name": "Namada", "nakamoto": 4, "kind": "privacy" },
                { "name": "Bitcoin", "nakamoto": 2, "kind": "pow",
                  "note": "mining pools · 16 pools · 895 blocks" },
                { "name": "Zcash", "nakamoto": 2, "kind": "pow",
                  "note": "mining pools · 18 pools · 26575 blocks" },
                { "name": "Litecoin", "nakamoto": 1, "kind": "pow",
                  "note": "mining pools · 18 pools · 2610 blocks" },
                { "name": "Octra", "nakamoto": 4, "kind": "octra" } ],
    "octra_rank": 15, "total": 25, "beats": 8, "median_other": 8
  }
}
```

`kind` is `major`, `privacy`, `pow` or `octra`; chain names and pool notes are
third-party text and must be kept short and plain. PoW rows count mining pools,
not validators: each is the fewest pools holding >1/3 of the source's 1-week
blocks (`pools[].blockCount` for Bitcoin/Litecoin; Zcash's daily pool-share
series weighted by that day's block count). Sources are polled together and
cached 30 min; a source that fails drops only its own chain. `history` keeps one point per
30 min for 7 days; the trend chart hides itself until there are two samples.
Nothing on the page reads `nakamoto_seals`, `scheduled`, `oldest` or `operators`
today — they are shipped for other consumers.

## Octranomics — `GET /api/economics`

Built by a background thread every 10 s (never in a request) and served from
memory; the page polls it every 30 s. A cached answer older than 90 s carries
`"stale": true`.

```jsonc
{
  "head": 2845123,
  "supply":   { "total", "circulating", "encrypted", "max", "remaining", "retired" },
  "price":    { "usd", "change_24h", "updated_at", "quote_epoch", "status" },  // as in /api/snapshot
  "ath":      { "usd", "ath_usd", "ath_at", "ath_change_pct", "atl_usd", "atl_at", "atl_change_pct" },
  "price_series": [ [ts, usd], … ],                          // our own samples, thinned to 420 points
  "stake":    { "bonded_oct", "validators", "escrow_oct" },
  "bonds":    [ 21436.66, … ],                               // validator weights in OCT, largest first
  "net":      { "per_day_oct", "rewarded_day", "fees_rewarded_day", "apr_pct", "annual_oct", "inflation_pct" },
  "fees":     { "minimum", "recommended", "fast", "base", "limit", "surcharge", "parent_epoch",
                "paid_per_day", "paid_per_tx",
                "paid_window": { "epochs", "tx", "fees_oct", "seconds" } },
              // paid_* is what the chain actually collected, measured from the
              // epoch index over the last 256 epochs: the sum of the epoch
              // reward recipients divided by the proposer share (0.08, or 0.8
              // when validator shares appear). It can sit below the quoted floor
              // because most epochs carry no paying transaction at all.
  "tx":       [ [epoch, tx_count, finalized_at], … ],        // last 256 epochs from the epoch index
  "tx_median": 6.0, "cadence": 2.45, "epochs_day": 35203, "fee_day_oct": 237.6,
  "ep_span": [ 2844700, 2845123 ],   // first and last epoch the measured cadence covers
  "bridge":   { "vault_oct", "woct_supply", "woct_max", "coverage_pct", "eth_source", … },
  "burns":    { "total", "count", "source", "items": [ { "epoch", "amount", "ts", … } ] },
  "measured": { "per_day", "span_s", "delta", "samples" } | null,   // net supply drift, last 30 min
  "flow":     { "issued_day", "returned_day", "net_day", "step_oct", "step_gap_s" } | null
}
```

`flow` splits the sampled supply series (in memory, last 30 min) into
reward-window steps (issuance) and fee returns; until five minutes of samples
exist it is `null` and the page falls back to `net.per_day_oct` and a fee-based
estimate. `burns`, `bridge` and `ath` are cached 10 min / 2 min / 1 h
respectively, and every one of them degrades to a stale or recorded value rather
than an error.

## Circle viewer — `GET /api/circle`

Any public Octra circle, ready to frame. `circle_id` (or `circle`) defaults to
the published octrifier circle, `path` to `/index.html`; both are validated
(`oct` + 44 base58 characters, no `..`, ≤ 1024 bytes). The backend calls
`circle_info` and `circle_asset` over JSON-RPC (local node, then the public
fallback when configured), checks the blob hash, inlines the page's
subresources, and materialises the page the way the wallet client does — CSP
meta, bridge prelude, every inline script as a `data:` URI — then caches the
result 30 s per `(circle_id, path)`.

```jsonc
{
  "circle_id": "octFeRkK396Xs7uYeimz7ueJCUXUwsLKXCZJm3JcSMMVpgX",
  "path": "/index.html",
  "uri": "oct://octFeRkK396Xs7uYeimz7ueJCUXUwsLKXCZJm3JcSMMVpgX/index.html",
  "privacy_class": "public", "resource_mode": "public_resources",
  "runtime": "octb", "browser_mode": "native_sealed", "version": "1",
  "owner": "oct…", "assets_root": "…",
  "content_type": "text/html; charset=utf-8",
  "size_bytes": 153321, "blob_hash": "2162f259…00288a2b",
  "srcdoc": "<!doctype html>…",     // null when the page cannot be shown
  "bridge_token": "80351fb8…",       // the token the framed page expects on its bridge replies
  "note": "",                        // why not, when srcdoc is null
  "subresources": 0,                 // assets inlined into the page
  "checked_at": 1798646081            // unix seconds of the last chain read
}
```

`srcdoc` goes straight into `<iframe sandbox="allow-scripts allow-forms">`; the
page replaces it only when `blob_hash` changes, because a rebuild clears any
state the framed page holds.

Errors: `400 {"error": "not a circle id"}` / `"invalid asset path"`,
`404 {"error": "circle not found"}` / `"circle asset not found"`,
`413 {"error": "asset too large: /path"}` above 4 MiB per asset, and
`502 {"error": "circle unavailable"}` when the node cannot be reached.

### The framed page's bridge

A circle page talks to its parent through `circle_public_prelude.js`: it posts
`{type: "octra.circle.bridge.request", token, id, method, payload}` and waits
for `{type: "octra.circle.bridge.reply", token, id, ok, result, error}`. The
wallet client answers with a wallet behind it; `/circle-viewer` answers the
calls that need no signature and refuses the rest with
`"<method> needs the wallet client: this viewer is read-only"`.

| bridge method | what the viewer does |
| --- | --- |
| `circle.context` | the circle's context (`circle_id`, `path`, `uri`, `privacy_class`, `browser_mode`, `resource_mode`, `bridge_token`, `bridge_methods`) |
| `program.view` | `GET /api/circle/view` → RPC `octra_circleView(circle_id, method, params, "", false)` |
| `program.info` | `GET /api/circle/info` → RPC `octra_circleProgramInfo(circle_id)` |
| `circle.asset` | `GET /api/circle/asset?circle_id=&path=` → the asset with its `body_b64` |
| anything else | refused (deploy, `program.call`, writes, wallet, FHE …) |

A request naming another `circle_id` or an `address` is refused
(`bridge target override denied`); `octra.circle.navigate` opens the target in
the viewer instead.

### Bridge endpoints

`GET /api/circle/view?circle_id=&method=&params=<json array>` — the node runs
one program view at a time and answers `-32005 "Program view busy"` to
overlapping calls, so the backend serialises them behind one lock, retries a
busy answer up to 8 times (0.2 s steps) and caches a result 10 s. `400
{"error": "invalid program method"}` / `"program params must be a JSON array"`
/ `"program params must be JSON"`. `503` if it stays busy.

`GET /api/circle/info?circle_id=` — `octra_circleProgramInfo`, cached 30 s.

`GET /api/circle/asset?circle_id=&path=` — the asset exactly as the wallet
client's `/api/circle/asset` returns it (`circle_id`, `asset_path`,
`content_type`, `encoding`, `size_bytes`, `blob_hash`, `body_b64`), cached 30 s,
hash checked, `413` above 4 MiB.

Not rendered, but answered with `200` and `srcdoc: null`: a sealed circle
(`resource_mode` other than `public_resources` — its bytes need the wallet
client's read passphrase) and a non-HTML asset. Subresources are inlined up to
64 assets and 8 MiB; a subresource that is missing on chain is replaced with an
empty `src`/`url("data:,")` instead of failing the page.
