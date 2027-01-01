# Octra Live Dashboard

A live dashboard for an [Octra](https://octra.org/) mainnet validator node: this
node's health, the whole active set's performance and stake concentration, and
OCT supply, burn and fee economics. Six static pages, one stdlib-only Python
read API — no build step, no framework, no npm.

**Live:** <https://schnode.exe.xyz/>
**Source:** <https://github.com/gniwhcs/octra-live-dashboard-frontend>

![Octra live dashboard](docs/screenshot.png)

![Validator performance ranking](docs/screenshot-performance.png)

## Pages

| page | what it shows | endpoint |
| --- | --- | --- |
| `/` | this node: epoch and cadence, consensus round, wallet and rewards, host health, 7-day rank trend, oracle price | `/api/snapshot` |
| `/performance` | every validator in the active set, scored (availability, recency, consistency, throughput) and ranked | `/api/performance` |
| `/decentralization` | HHI, Gini, Nakamoto ⅓ ½ ⅔, top-k shares, Lorenz curve, stake histogram, cross-chain comparison | `/api/decentralization` |
| `/octranomics` | OCT supply against the 1B cap, the burn, market cap, bond yield, the fee ladder | `/api/economics` |
| `/circle-viewer` | open any public circle: the backend reads it from chain and frames it sandboxed | `/api/circle/*` |
| `/octrifier` | browser-only image tool: artwork / ASCII out, PNG / GIF / TXT export | none |

No validator keys, wallet files, databases or node data are included — the
backend reads public chain state and keeps only aggregate caches.

## Quick start

Requires Python 3.9+ and a reachable Octra node RPC (and optionally the node's
local data directory for host and enrollment reads):

```sh
OCTRA_DASH_RPC=http://127.0.0.1:32010/rpc \
OCTRA_DASH_FALLBACK_RPC=https://octra.network/rpc \
OCTRA_DASH_WALLET=/var/lib/octra/release/wallet.json \
OCTRA_DASH_STATE=/var/lib/octra-dashboard/epoch-index.json \
python3 -u server.py            # http://localhost:8000
```

`deploy/octra-dashboard.service` is the systemd unit used in production;
serving the directory behind nginx needs one line
(`location / { try_files $uri $uri.html =404; }`). Every setting, the endpoint
list and the hardening notes are in
[docs/configuration.md](docs/configuration.md).

## How it works

```
octra node (private RPC) ──▶ server.py ──▶ /api/{snapshot,performance,
octrascan / oracle program ──▶ (background threads, in-memory cache)   decentralization,economics}
        ▲                                                        │
        └──────────── 6 static pages, polled every 6 s  ◀───────┘
```

`server.py` samples on background threads — 0.9 s for the snapshot, 6 s for
performance and decentralisation, 10 s for economics — and every request is
answered from memory (a few ms). Aggregates that need history (price, scoring,
concentration, bond weights, epoch rewards) live in JSON files next to
`epoch-index.json`, which keeps the last 30,000 epochs and folds the rest into
carried lifetime totals.

Numbers you can check on the page: fees per day and per transaction are what the
chain actually paid over the last 256 epochs (recovered from the proposer's 8%
reward record), not the quoted floor; epochs per day comes from the measured
mean epoch length; a validator's yield uses the measured bond span. How the
score, the inactive test and the evidence window work is written up in
[docs/data-model.md](docs/data-model.md).

## Docs

| file | what |
| --- | --- |
| [docs/schemas.md](docs/schemas.md) | every JSON payload, field by field |
| [docs/data-model.md](docs/data-model.md) | scoring, inactive test, staleness, upstream RPC and the oracle |
| [docs/design-notes.md](docs/design-notes.md) | layout, type, charts, glossary, measurements |
| [docs/configuration.md](docs/configuration.md) | environment, deployment, endpoints, security |
| [docs/files.md](docs/files.md) | the file map |

A note on liveness: every page maps its answer through one function — `error`
or `online: false` is OFFLINE, `stale: true` is CACHED, otherwise LIVE — so the
pill, the connection dot and the footer always agree. Staleness is decided by
the server (15 s snapshot, 60 s performance, 90 s decentralisation and
economics), well above each sampler's cadence.
