# Data model and upstream RPC

What the endpoints promise, how staleness and the epoch index work, and which
chain method backs each number.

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
disagree. To use a separate API origin, change the URL in the page and enable
CORS there.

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
