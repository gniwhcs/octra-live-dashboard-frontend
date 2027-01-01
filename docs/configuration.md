# Configuration and deployment

How to run `server.py`, what the environment controls, and what it exposes.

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

