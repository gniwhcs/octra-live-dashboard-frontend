#!/usr/bin/env python3
"""Octra live dashboard backend.

Serves the static frontend from ./web and a live JSON snapshot at
GET /api/snapshot (polled every 2 s by the UI). Data comes from:
  - the local Octra node JSON-RPC (http://127.0.0.1:32010/rpc)
  - host /proc metrics and disk usage
  - the Arkenstone Labs OCT/USD oracle program on mainnet for the ticker
"""
import base64
import concurrent.futures
import copy
import hashlib
import re
import http.client
import bisect
import json
import math
import os
import posixpath
import signal
import statistics
import subprocess
import time
import threading
import urllib.parse
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = Path(__file__).resolve().parent
WEB = BASE / "web"
RPC_URL = os.environ.get("OCTRA_DASH_RPC", "http://127.0.0.1:32010/rpc")
PUBLIC_RPC_FALLBACK = os.environ.get("OCTRA_DASH_FALLBACK_RPC", "")
DATA_DIR = Path(os.environ.get("OCTRA_DASH_DATA", "/var/lib/octra/data"))
RELEASE_DIR = Path(os.environ.get("OCTRA_DASH_RELEASE", "/var/lib/octra/release"))
REPO_DIR = Path(os.environ.get("OCTRA_DASH_REPO", "/opt/octra/mainnet"))
ADDR_FILE = Path(os.environ.get("OCTRA_DASH_WALLET", "/var/lib/octra/release/wallet.json"))
NODE_LABEL = os.environ.get("OCTRA_DASH_NODE_LABEL", "")   # e.g. SCHNODE: label for this node's own row
# optional address -> operator name pairs, e.g. OCTRA_DASH_OPERATORS="oct1...:Labs,oct2...:Labs".
# Validators mapped to the same name are treated as one entity in the operator view.
OPERATORS = {}
for _pair in os.environ.get("OCTRA_DASH_OPERATORS", "").split(","):
    if ":" in _pair:
        _addr, _name = _pair.split(":", 1)
        if _addr.strip() and _name.strip():
            OPERATORS[_addr.strip()] = "".join(ch for ch in _name if ch.isprintable())[:32].strip()
# extra address -> label pairs, e.g. OCTRA_DASH_LABELS="oct1...:SECOND,oct2...:THIRD"
LABELS = {}
for _pair in os.environ.get("OCTRA_DASH_LABELS", "").split(","):
    if ":" in _pair:
        _addr, _name = _pair.split(":", 1)
        if _addr.strip() and _name.strip():
            LABELS[_addr.strip()] = "".join(ch for ch in _name if ch.isprintable())[:32].strip()
# The epoch index is rebuilt from the node on every start, which takes minutes
# for a validator that has been bonded for ~17k epochs, so the derived rows are
# cached here and reloaded at boot. Small: only the fields we aggregate.
STATE_FILE = Path(os.environ.get("OCTRA_DASH_STATE", "/var/lib/octra-dashboard/epoch-index.json"))
HOST_BIND = os.environ.get("OCTRA_DASH_BIND", "0.0.0.0")
HOST_PORT = int(os.environ.get("OCTRA_DASH_PORT", "8000"))
POLL_INTERVAL = 1.0

RELEASE_REPO = "octra-labs/lite_node"
RELEASE_REPO_URL = "https://github.com/octra-labs/lite_node"

# The mainnet opening validator set, read straight from the official node
# repository's config/network.env (OCTRA_VALIDATORS). These are the addresses
# Octra Labs ships so a fresh node can join the chain at all - they hold the
# state-sync exporter role too - so the performance page marks them as a
# distinct category ("bootstrap") rather than as ordinary operators. The file
# is the source of truth; if it is missing or the chain id is not mainnet we
# simply mark nobody. See README for the provenance of this list.
OPENING_ENV = Path(os.environ.get("OCTRA_DASH_OPENING_ENV", str(REPO_DIR / "config" / "network.env")))
OPENING_LABEL = "bootstrap"
_opening = {"value": None, "at": 0.0, "lock": threading.Lock()}
OPENING_TTL = 300.0

# Named validators get a chip of their own the way the opening set does: a
# label, a one-line definition, and a colour that is not the opening set's, the
# own node's, NEW's or low-confidence's. address -> (key, chip text, definition).
NAMED_VALIDATORS = {
    "octCgxCXAU2yMagJjqSZMNUkxPqVoeSxwkz9et9MzhzoQfT": ("octussy", "OCTUSSY", "Pack's validator"),
}
# Every category a validator row can carry: key -> label, chip class, definition.
# The class is the CSS hook; the opening set keeps the "boot" class it had.
CATEGORY_DEFS = {
    OPENING_LABEL: {"label": "BOOTSTRAP", "class": "boot",
                    "note": "opening validator set · listed in octra-labs/lite_node config/network.env (OCTRA_VALIDATORS), pubkey matches"},
}
for _key, _label, _note in NAMED_VALIDATORS.values():
    CATEGORY_DEFS.setdefault(_key, {"label": _label, "class": _key, "note": _note})


def category_of(addr, in_opening):
    """The one chip a validator row carries: the opening set first, then named."""
    if in_opening:
        return OPENING_LABEL
    named = NAMED_VALIDATORS.get(addr)
    return named[0] if named else ""


def category_summary(rows, weight_of, total):
    """Count, stake and share per category present, in CATEGORY_DEFS order."""
    out = []
    for key, spec in CATEGORY_DEFS.items():
        hits = [r for r in rows if r.get("category") == key]
        if not hits:
            continue
        stake = sum(weight_of(r) for r in hits)
        out.append({"key": key, "label": spec["label"], "class": spec["class"],
                    "note": spec["note"], "count": len(hits),
                    "stake_oct": round(stake / 1e6, 2),
                    "share_pct": round(stake / total * 100, 2) if total else None})
    return out


def _opening_from_env(path):
    """Parse OCTRA_VALIDATORS from the node's network.env -> {address: pubkey}."""
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return {}
    fields = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        fields[k.strip()] = v.strip()
    # only trust the file when it describes this chain
    if fields.get("OCTRA_CHAIN_ID") not in (None, "", "octra-mainnet"):
        return {}
    out = {}
    for entry in fields.get("OCTRA_VALIDATORS", "").split(","):
        entry = entry.strip()
        if not entry:
            continue
        addr, _, pubkey = entry.partition(":")
        if addr:
            out[addr.strip()] = pubkey.strip()
    return out


def opening_set():
    """Address -> consensus pubkey for the chain's opening validator set."""
    now = time.monotonic()
    with _opening["lock"]:
        if _opening["value"] is not None and now - _opening["at"] < OPENING_TTL:
            return dict(_opening["value"])
    value = _opening_from_env(OPENING_ENV)
    with _opening["lock"]:
        _opening["value"] = value
        _opening["at"] = now
    return dict(value)


# --------------------------------------------------------------------------- rpc
# Result cache TTL per method (seconds). The local node is on loopback and
# cheap to ask; the public endpoint is a shared, remote service, so we ask it
# far less often. Nothing in the UI needs per-second resolution from it.
RPC_TTL_LOCAL = {"node_status": 1.0, "octra_validatorSetProof": 5.0, "octra_balance": 5.0}
RPC_TTL_PUBLIC = {"node_status": 3.0, "octra_validatorSetProof": 15.0, "octra_balance": 15.0}
RPC_TTL_DEFAULT = 5.0
_RPC_CACHE = {}  # (url, method, params-json) -> (expires_at, result)
_RPC_CACHE_LOCK = threading.Lock()

# Persistent HTTP(S) connections so repeated polls reuse one TLS session
# instead of paying a new handshake per call.
_HTTP_POOL = {}   # (scheme, host, port) -> (connection, lock)
_POOL_LOCK = threading.Lock()


def _pooled(url, timeout):
    parts = urllib.parse.urlsplit(url)
    scheme = parts.scheme or "http"
    host = parts.hostname or "localhost"
    port = parts.port or (443 if scheme == "https" else 80)
    key = (scheme, host, port)
    with _POOL_LOCK:
        entry = _HTTP_POOL.get(key)
        if entry is None:
            cls = http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
            conn = cls(host, port, timeout=timeout)
            entry = (conn, threading.Lock())
            _HTTP_POOL[key] = entry
    return entry[0], entry[1], parts.path or "/"


def _http_post(url, body, timeout):
    for attempt in (0, 1):
        conn, lock, path = _pooled(url, timeout)
        try:
            with lock:
                # conn.timeout only applies to a NEW connection: on a pooled
                # keep-alive socket the per-call timeout was ignored, so one
                # slow node could block a sampler for as long as its own
                # default timeout (30 s+) instead of the timeout asked for
                conn.timeout = timeout
                if conn.sock is not None:
                    try:
                        conn.sock.settimeout(timeout)
                    except OSError:
                        pass
                conn.request("POST", path, body=body,
                             headers={"Content-Type": "application/json",
                                      "Connection": "keep-alive"})
                resp = conn.getresponse()
                raw = resp.read()
            return resp.status, raw
        except Exception:  # noqa: BLE001
            # drop the (probably dead) connection and retry once on a new one
            with _POOL_LOCK:
                _HTTP_POOL.pop((urllib.parse.urlsplit(url).scheme or "http",
                                urllib.parse.urlsplit(url).hostname or "localhost",
                                urllib.parse.urlsplit(url).port or
                                (443 if urllib.parse.urlsplit(url).scheme == "https" else 80)), None)
            if attempt:
                raise
    raise RuntimeError("unreachable")


def _cache_get(key):
    with _RPC_CACHE_LOCK:
        hit = _RPC_CACHE.get(key)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    return None


RPC_CACHE_MAX = 512


def _cache_put(key, value, ttl):
    with _RPC_CACHE_LOCK:
        _RPC_CACHE[key] = (time.monotonic() + ttl, value)
        if len(_RPC_CACHE) > RPC_CACHE_MAX:
            now = time.monotonic()
            for k in [k for k, v in _RPC_CACHE.items() if v[0] <= now]:
                _RPC_CACHE.pop(k, None)
        if len(_RPC_CACHE) > RPC_CACHE_MAX:
            # nothing had expired: the cache keys the public circle endpoints
            # mint are chosen by whoever asks, so a cap that only ever dropped
            # *expired* entries could be grown without bound. Drop the
            # entries closest to expiry until back under the cap.
            keep = sorted(_RPC_CACHE.items(), key=lambda kv: kv[1][0], reverse=True)
            _RPC_CACHE.clear()
            _RPC_CACHE.update(dict(keep[:RPC_CACHE_MAX]))


def wide_window_seals(idx, last_epoch, span):
    """({address: seals}, {address: last seal epoch}) over the `span` epochs
    ending at last_epoch, read from an epoch-index snapshot ({epoch_id: row}).

    Both pages use it for one question: how long ago did this validator last
    seal an epoch? The count is kept because the inactive test used to be a
    count (no seal at all in the window) and the look-back still proves a
    validator with a seal in it is alive."""
    out = {}
    last = {}
    lo = max(last_epoch - span + 1, 1)
    for eid in range(last_epoch, lo - 1, -1):
        row = idx.get(eid)
        if isinstance(row, dict):
            who = row.get("finalized_by")
            if isinstance(who, str):
                out[who] = out.get(who, 0) + 1
                if who not in last:
                    last[who] = eid
    return out, last


def inactive_span(weight, total_weight):
    """Epochs a validator of this weight may go without a seal before it is
    inactive: long enough that a working one produces INACTIVE_EXPECTED_SEALS
    seals in it, never shorter than one base window and never longer than the
    epoch-index look-back."""
    if INACTIVE_EXPECTED_SEALS <= 0:
        return INACTIVE_WINDOW + 1          # test disabled
    if weight <= 0 or total_weight <= 0:
        return INACTIVE_WINDOW
    span = INACTIVE_EXPECTED_SEALS * total_weight / weight
    return int(max(INACTIVE_MIN_TENURE, min(INACTIVE_WINDOW, round(span))))


def inactive_verdict(since, span, tenure, is_new):
    """True when this validator is in the active set and not working - the one
    rule both pages use.

    The clock is the validator's own: epochs since it last sealed (`since`)
    against the span its weight allows (`span` = inactive_span). A 550k
    validator that has not sealed for 2,000 epochs (~1.9 h, 160 expected seals)
    reads inactive; a 10k one gets ~6,600 epochs (~6 h, 10 expected seals). A
    validator that sealed once inside its span is slow, not inactive - the
    score is what says how slow.

    `tenure` is the epochs it has been a member of the active set (None when
    unknown): a validator just admitted cannot have sealed since it joined, so
    it is not judged for its first base window. `is_new` (bonded inside the
    base window) is the same grace for a brand-new bond."""
    if is_new:
        return False
    if tenure is not None and tenure < INACTIVE_MIN_TENURE:
        return False
    return since >= span


def rpc(method, params=None, url=None, timeout=3.0):
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or []}).encode()
    status, raw = _http_post(url or RPC_URL, payload, timeout)
    if status != 200:
        raise RuntimeError("rpc http %d" % status)
    body = json.loads(raw.decode("utf-8", "replace"))
    if isinstance(body, dict) and "error" in body:
        err = body["error"]
        raise RuntimeError(err.get("message", "rpc error") if isinstance(err, dict) else str(err))
    return body.get("result")


def try_rpc(method, params=None, url=None, timeout=3.0):
    target = url or RPC_URL
    key = (target, method, json.dumps(params or [], sort_keys=True))
    cached = _cache_get(key)
    if cached is not None:
        return cached, None
    try:
        value = rpc(method, params, url=target, timeout=timeout)
    except Exception as exc:  # noqa: BLE001
        return None, str(exc)
    if value is not None:
        table = RPC_TTL_LOCAL if target == RPC_URL else RPC_TTL_PUBLIC
        _cache_put(key, value, table.get(method, RPC_TTL_DEFAULT))
    return value, None


# ------------------------------------------------------------------------ wallet
def load_address():
    for path in (DATA_DIR / "wallet.json", ADDR_FILE, RELEASE_DIR / "wallet.json"):
        try:
            data = json.loads(path.read_text())
            if isinstance(data, dict) and isinstance(data.get("address"), str):
                return data["address"]
        except Exception:  # noqa: BLE001
            continue
    return ""


# ------------------------------------------------------------------- host stats
_cpu = {"prev_idle": None, "prev_total": None, "history": [0.0], "lock": threading.Lock()}


def read_cpu():
    try:
        with open("/proc/stat") as fh:
            parts = [int(x) for x in fh.readline().split()[1:]]
    except Exception:  # noqa: BLE001
        return 0.0
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    total = sum(parts)
    with _cpu["lock"]:
        pi, pt = _cpu["prev_idle"], _cpu["prev_total"]
        _cpu["prev_idle"], _cpu["prev_total"] = idle, total
        if pi is None:
            return 0.0
        dt = total - pt
        di = idle - pi
        if dt <= 0:
            return 0.0
        return max(0.0, min(100.0, 100.0 * (dt - di) / dt))


def cpu_sampler():
    while True:
        pct = read_cpu()
        with _cpu["lock"]:
            hist = _cpu["history"]
            hist.append(pct)
            # 61 samples at POLL_INTERVAL (1 s) = the 60-second window the page
            # draws its axis for; 31 was half of it
            if len(hist) > 61:
                del hist[0]
        time.sleep(POLL_INTERVAL)


def read_mem():
    info = {}
    try:
        with open("/proc/meminfo") as fh:
            for line in fh:
                key, _, rest = line.partition(":")
                info[key.strip()] = int(rest.split()[0]) * 1024
    except Exception:  # noqa: BLE001
        return 0, 0, 0.0
    total = info.get("MemTotal", 0)
    avail = info.get("MemAvailable", info.get("MemFree", 0))
    used = max(0, total - avail)
    return total, used, (100.0 * used / total if total else 0.0)


def read_disk():
    try:
        st = os.statvfs(str(DATA_DIR if DATA_DIR.exists() else "/"))
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        used = total - free
        return total, used, (100.0 * used / total if total else 0.0)
    except Exception:  # noqa: BLE001
        return 0, 0, 0.0


def read_load():
    try:
        return float(open("/proc/loadavg").read().split()[0])
    except Exception:  # noqa: BLE001
        return 0.0


def host_uptime():
    try:
        return float(open("/proc/uptime").read().split()[0])
    except Exception:  # noqa: BLE001
        return 0.0


# ------------------------------------------------------------------ release info
def read_release():
    """Report the deployed build: the binary source commit (SOURCE_COMMIT file),
    matching what the node binary reports in octra_runtimeVersion."""
    commit = branch = commit_at = ""
    try:
        branch = (REPO_DIR / ".git" / "HEAD").read_text().strip().split(":", 1)[1].strip().rsplit("/", 1)[-1]
    except Exception:  # noqa: BLE001
        branch = "mainnet"
    try:
        commit = (REPO_DIR / "SOURCE_COMMIT").read_text().strip()
        mtime = (REPO_DIR / "SOURCE_COMMIT").stat().st_mtime
        commit_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(mtime))
    except Exception:  # noqa: BLE001
        pass
    # Prefer the node's own report when the local node answers.
    try:
        rv, _ = try_rpc("octra_runtimeVersion", timeout=1.5)
        if isinstance(rv, dict) and isinstance(rv.get("source_commit"), str) and rv["source_commit"]:
            commit = rv["source_commit"]
    except Exception:  # noqa: BLE001
        pass
    return {
        "repo": RELEASE_REPO,
        "repo_url": RELEASE_REPO_URL,
        "branch": branch or "mainnet",
        "commit": commit,
        "commit_at": commit_at,
    }


# ----------------------------------------------------------------- price ticker
# OCT/USD is read from the Arkenstone Labs oracle program on mainnet with a
# read-only call. The program is a PriceLedger: one quote per pair ("oct-usd",
# exponent -8), posted by its signer set, and get_price(pair, ttl) answers only
# while the stored quote is no older than ttl epochs and the feed is readable
# (the program caps ttl at 60). A revert therefore means the quote is stale, or
# the feed is paused/suspended - not that the oracle is gone: the last price we
# did read stays on screen with its old timestamp, and the program's own state
# (source, signer set, gate) is read every cycle so the ticker can say which it
# is instead of just dimming.
ORACLE_PROGRAM = os.environ.get("OCTRA_DASH_ORACLE_PROGRAM",
    "oct3y7BqVLAJQ1y8koGdDwEAxkpnRtknh7MZFUrm6h1SN48")
ORACLE_PAIR = os.environ.get("OCTRA_DASH_ORACLE_PAIR", "oct-usd")
ORACLE_TTL = 60      # staleness window asked for, in epochs; the program caps it at 60
ORACLE_SAMPLE_EVERY = 15   # a quote is republished every few epochs (~10 s)
# Our own samples are what the 24 h move is computed from, so it keeps working
# without any off-chain price API once a day of samples has accumulated.
PRICE_HISTORY_FILE = Path(os.environ.get("OCTRA_DASH_PRICE_HISTORY",
    str(STATE_FILE.with_name("price-history.json"))))
PRICE_HISTORY_KEEP = 26 * 3600
_PRICE_HISTORY = {"rows": None, "lock": threading.Lock()}


def _oracle_view(method, args):
    """Read-only call into the oracle program; returns the string result."""
    params = [ORACLE_PROGRAM, method, args]
    value, err = try_rpc("octra_programCall", params, timeout=3.0)
    if value is None and PUBLIC_RPC_FALLBACK:
        value, err = try_rpc("octra_programCall", params, url=PUBLIC_RPC_FALLBACK, timeout=5.0)
    if isinstance(value, dict):
        value = value.get("result")
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return value
    raise RuntimeError(err or "oracle call failed")


def _oracle_state():
    """The program's own account of the pair, in one call.

    get_submission_state(pair, who) returns
        source|exponent|source_version|membership_version|gate|solo|recovering|
        visible|quote_epoch|quorum|seats|signer...:pending_vote
    and get_price only answers while gate >= 0, quote_epoch >= gate,
    source_version is the revision the stored quote was priced under, and the
    quote is inside ttl. gate < 0 is the owner pausing the feed (set_paused);
    gate > 0 means a quote at or after that epoch is still needed - which is
    what set_paused(0) and a signer-set activation leave behind."""
    try:
        who = load_address() or ""
    except Exception:  # noqa: BLE001
        who = ""
    raw = _oracle_view("get_submission_state", [ORACLE_PAIR, who])
    head, _, vote = raw.partition(":")
    f = head.split("|")
    if len(f) < 11:
        raise RuntimeError("unexpected submission state: " + raw[:80])
    try:
        seats = int(f[10])
        state = {
            "source": f[0],
            "exponent": int(f[1]),
            "source_version": int(f[2]),
            "membership_version": int(f[3]),
            "gate": int(f[4]),
            "solo": f[5] == "1",
            "recovering": f[6] == "1",
            "visible": f[7] == "1",
            "quote_epoch": int(f[8]),
            "quorum": int(f[9]),
            "seats": seats,
            "signers": [x for x in f[11:11 + seats] if x],
            "pending_vote": vote or None,
        }
    except ValueError as exc:
        raise RuntimeError("unreadable submission state: " + str(exc))
    return state


def _oracle_price():
    """(usd, quote_epoch, update_epoch, state) from the oracle, raising when
    get_price refuses.

    quote_epoch is the epoch the price is quoted for (what get_price measures
    staleness against); update_epoch is the epoch the quote was finalized in."""
    state = None
    try:
        state = _oracle_state()
    except Exception:  # noqa: BLE001
        pass
    raw = int(_oracle_view("get_price", [ORACLE_PAIR, ORACLE_TTL]))
    if state is not None:
        exponent, quote_epoch = state["exponent"], state["quote_epoch"]
    else:
        exponent = int(_oracle_view("get_exponent", [ORACLE_PAIR]))
        quote_epoch = int(_oracle_view("get_quote_epoch", [ORACLE_PAIR]))
    usd = raw / (10 ** -exponent) if exponent < 0 else raw * (10 ** exponent)
    if usd <= 0:
        raise RuntimeError("oracle returned a non-positive price")
    if quote_epoch is not None and quote_epoch < 0:
        quote_epoch = None
    update_epoch = None
    try:
        update_epoch = int(_oracle_view("get_last_update_epoch", [ORACLE_PAIR]))
    except Exception:  # noqa: BLE001
        pass
    return usd, quote_epoch, update_epoch, state


def _oracle_status(state, quote_epoch, head, priced):
    """One word for what the oracle is doing. Everything but "ok" dims the
    ticker, and the tooltip says which it is rather than a generic stale."""
    if isinstance(state, dict):
        if state["recovering"]:
            return "recovering"
        if state["gate"] < 0:
            return "paused"
        quote = state["quote_epoch"] if state["quote_epoch"] >= 0 else quote_epoch
        if state["gate"] > 0 and (quote is None or quote < state["gate"]):
            return "suspended"
        if not state["visible"] and not priced:
            return "requote"
    if priced:
        if head is None or quote_epoch is None or head - quote_epoch <= ORACLE_TTL:
            return "ok"
        return "stale"
    return "stale" if isinstance(state, dict) else "unknown"


def _oracle_block(state):
    """The public shape of the program's state, for the ticker tooltip."""
    block = {"program": ORACLE_PROGRAM, "pair": ORACLE_PAIR, "ttl_epochs": ORACLE_TTL,
             "readable": False}
    if isinstance(state, dict):
        block.update({
            "readable": True,
            "source": state["source"],
            "source_version": state["source_version"],
            "membership_version": state["membership_version"],
            "exponent": state["exponent"],
            "signers": state["signers"],
            "seats": state["seats"],
            "quorum": state["quorum"],
            "solo": state["solo"],
            "gate": state["gate"],
            "recovering": state["recovering"],
            "visible": state["visible"],
        })
    return block


def _oracle_head():
    """Node head epoch, for how old the quote is in epochs."""
    status, _ = try_rpc("node_status", timeout=1.5)
    if not isinstance(status, dict) and PUBLIC_RPC_FALLBACK:
        status, _ = try_rpc("node_status", url=PUBLIC_RPC_FALLBACK, timeout=2.5)
    if not isinstance(status, dict):
        return None
    head = status.get("head_epoch") or status.get("epoch")
    return int(head) if head else None


_price = {"value": {"usd": None, "change_24h": None, "updated_at": None, "status": "unknown",
                    "oracle": _oracle_block(None)}, "at": 0.0, "lock": threading.Lock()}


def _load_price_history():
    rows = []
    try:
        blob = json.loads(PRICE_HISTORY_FILE.read_text())
    except Exception:  # noqa: BLE001
        return rows
    if isinstance(blob, list):
        for row in blob:
            if isinstance(row, list) and len(row) == 2:
                t, p = row
                if isinstance(t, (int, float)) and isinstance(p, (int, float)) and p > 0:
                    rows.append([int(t), float(p)])
    rows.sort()
    return rows


def _save_price_history(rows):
    try:
        PRICE_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = PRICE_HISTORY_FILE.with_suffix(PRICE_HISTORY_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(rows, separators=(",", ":")))
        tmp.replace(PRICE_HISTORY_FILE)
    except Exception:  # noqa: BLE001
        pass


def _price_change_24h(now, usd, rows):
    """Percent move over 24 h from our own samples; None until we have one
    within three hours of a day old (so the first day after a fresh start
    shows a dash instead of a misleading short-window move)."""
    target = now - 86400
    best = None
    for t, p in rows:
        if best is None or abs(t - target) < abs(best[0] - target):
            best = (t, p)
    if best is None or abs(best[0] - target) > 3 * 3600 or best[1] <= 0:
        return None
    return (usd - best[1]) / best[1] * 100.0


def price_sampler():
    while True:
        head = None
        try:
            head = _oracle_head()
        except Exception:  # noqa: BLE001
            head = None
        try:
            usd, quote_epoch, update_epoch, state = _oracle_price()
        except Exception as exc:  # noqa: BLE001
            # get_price refused (or the node is down): the last price we did
            # read stays, and the program's state says why the read failed
            try:
                state = _oracle_state()
            except Exception:  # noqa: BLE001
                state = None
            with _price["lock"]:
                value = dict(_price["value"])
                quote = value.get("quote_epoch")
                value.update({
                    "status": _oracle_status(state, quote, head, False),
                    "oracle": _oracle_block(state),
                    "error": str(exc)[:160],
                    "ttl_epochs": ORACLE_TTL,
                    "head_epoch": head,
                    "quote_age_epochs": ((head - quote) if (head is not None and isinstance(quote, int))
                                         else value.get("quote_age_epochs")),
                })
                _price["value"] = value
                _price["at"] = time.monotonic()
            time.sleep(ORACLE_SAMPLE_EVERY)
            continue
        now = int(time.time())
        with _PRICE_HISTORY["lock"]:
            rows = _PRICE_HISTORY["rows"]
            if rows is None:
                rows = _load_price_history()
            rows.append([now, usd])
            cutoff = now - PRICE_HISTORY_KEEP
            rows = [r for r in rows if r[0] >= cutoff]
            _PRICE_HISTORY["rows"] = rows
        with _price["lock"]:
            _price["value"] = {
                "usd": usd,
                "change_24h": _price_change_24h(now, usd, rows),
                "updated_at": now,
                "quote_epoch": quote_epoch,        # epoch the quote is for
                "update_epoch": update_epoch,      # epoch it was finalized in
                "quote_age_epochs": ((head - quote_epoch)
                                     if (head is not None and quote_epoch is not None) else None),
                "head_epoch": head,
                "ttl_epochs": ORACLE_TTL,
                "pair": ORACLE_PAIR,
                "source": "oracle",
                "status": _oracle_status(state, quote_epoch, head, True),
                "oracle": _oracle_block(state),
            }
            _price["at"] = time.monotonic()
        _save_price_history(rows)
        time.sleep(ORACLE_SAMPLE_EVERY)


def read_price():
    with _price["lock"]:
        value = dict(_price["value"])
    if value.get("usd") is None:
        value.update({"usd": None, "change_24h": None, "updated_at": None})
    value.setdefault("status", "unknown")
    return value


# ----------------------------------------------------------- epoch reward index
# Only these per-epoch fields are ever used by the aggregates below; keeping the
# slim rows (rather than the whole epoch_summaries payload) makes the on-disk
# cache ~10x smaller.
def _slim_row(row):
    if not isinstance(row, dict):
        return None
    eid = row.get("epoch_id")
    if not isinstance(eid, int):
        return None
    recipients = []
    for rec in (row.get("reward_recipients") or []):
        if not isinstance(rec, dict):
            continue
        try:
            amount = int(rec.get("amount") or 0)
        except (TypeError, ValueError):
            amount = 0
        recipients.append({"address": rec.get("address"), "role": rec.get("role"), "amount": amount})
    try:
        tx_count = int(row.get("tx_count") or 0)
    except (TypeError, ValueError):
        tx_count = 0
    return {
        "epoch_id": eid,
        "finalized_by": row.get("finalized_by"),
        "finalized_at": row.get("finalized_at"),
        "tx_count": tx_count,
        "reward_recipients": recipients,
    }


# The index only needs the widest window the pages measure (24,000 epochs)
# plus a margin; everything older is folded into running lifetime totals and
# dropped. Without this the file grew for ever: 263k rows, 63 MB, rewritten in
# full every 30 s (measured ~4.9 GB/h of writes) and walked on every snapshot.
# the two windows this has to cover are defined further down (the scoring
# section), so the keep length is read from them when first needed rather than
# frozen here
def _epoch_keep():
    return max(EVIDENCE_MAX_WINDOW, PERF_WINDOW) + 6000


EPOCH_INDEX_SAVE_SECONDS = 300.0
ANCHOR_STEP = 5000          # keep one folded epoch's time every N epochs


class EpochIndex:
    """Caches epoch summaries and maintains rewards/participation for our address."""

    def __init__(self, state_file=None):
        self.lock = threading.Lock()
        self.rows = {}  # epoch_id -> slim dict (only the last _epoch_keep())
        self.address = ""
        self.updated_at = None
        self.head = 0
        self._scanned_floor = None   # the oldest epoch known to exist on the node
        self._last_scan = 0.0
        self._last_save = 0.0
        self._gaps = set()  # epochs inside the kept range requested but not returned
        # lifetime totals over the epochs already dropped from `rows`, so the
        # node page's reward total and epochs-proposed count stay lifetime
        self._totals = {"floor": None, "address": "", "reward_total_raw": 0, "epochs_proposed": 0}
        # the oldest epoch the index ever saw (epoch, finalized_at): the anchor
        # span_seconds needs once that epoch is pruned away
        self._origin = None
        # every ANCHOR_STEP epochs below the kept window, its finalisation time:
        # enough to place a bond epoch that has been folded away on the real
        # clock instead of a single straight line from the oldest epoch we saw
        self._anchors = {}
        self._summary_cache = None
        # a Path, always: a str here made save() and load() fail silently
        self.state_file = Path(state_file) if state_file else None

    def load(self):
        """Restore cached rows, so a restart does not re-scan the chain."""
        if not self.state_file:
            return
        try:
            blob = json.loads(self.state_file.read_text())
        except Exception:  # noqa: BLE001
            return
        rows = {}
        for item in blob.get("rows", []) if isinstance(blob, dict) else []:
            row = _slim_row(item)
            if row is not None:
                rows[row["epoch_id"]] = row
        with self.lock:
            # never shrink an index that a concurrent scan already filled
            if len(rows) > len(self.rows):
                self.rows = rows
            floor = blob.get("scanned_floor") if isinstance(blob, dict) else None
            if isinstance(floor, int) and (self._scanned_floor is None or floor < self._scanned_floor):
                self._scanned_floor = floor
            if isinstance(blob, dict) and blob.get("updated_at"):
                self.updated_at = max(self.updated_at or 0.0, float(blob["updated_at"]))
            self.head = max(self.head, int(blob.get("head") or 0) if isinstance(blob, dict) else 0)
            # gaps saved explicitly, plus any hole inside the range we hold
            # (older builds advanced the frontier over a failed batch)
            gaps = blob.get("gaps") if isinstance(blob, dict) else None
            for item in gaps if isinstance(gaps, list) else []:
                if isinstance(item, int) and item not in self.rows:
                    self._gaps.add(item)
            if self.rows:
                ids = self.rows.keys()
                low, high = min(ids), max(ids)
                self._gaps.update(e for e in range(low, high + 1) if e not in self.rows)
                # the floor can only claim what the node actually has: the node
                # keeps its own history floor, and an epoch it cannot answer is
                # not a hole to retry for ever
                if self._scanned_floor is None or self._scanned_floor < low:
                    self._scanned_floor = low
            totals = blob.get("totals") if isinstance(blob, dict) else None
            if isinstance(totals, dict) and isinstance(totals.get("floor"), int):
                self._totals = {
                    "floor": int(totals["floor"]),
                    "address": totals.get("address") or "",
                    "reward_total_raw": int(totals.get("reward_total_raw") or 0),
                    "epochs_proposed": int(totals.get("epochs_proposed") or 0),
                }
            anchors = blob.get("anchors") if isinstance(blob, dict) else None
            for item in anchors if isinstance(anchors, list) else []:
                if (isinstance(item, list) and len(item) == 2
                        and isinstance(item[0], int) and isinstance(item[1], (int, float))):
                    self._anchors[item[0]] = float(item[1])
            origin = blob.get("origin") if isinstance(blob, dict) else None
            if isinstance(origin, dict) and isinstance(origin.get("epoch"), int):
                self._origin = origin
            elif self.rows and self._origin is None:
                low_row = self.rows[min(self.rows)]
                if isinstance(low_row.get("finalized_at"), (int, float)):
                    self._origin = {"epoch": min(self.rows), "at": float(low_row["finalized_at"])}

    def save(self, force=False):
        """Persist the slim index; throttled, and only when it changed."""
        if not self.state_file:
            return
        now = time.time()
        with self.lock:
            if not force and now - self._last_save < EPOCH_INDEX_SAVE_SECONDS:
                return
            self._last_save = now
            rows = list(self.rows.values())
            payload = {
                "head": self.head,
                "updated_at": self.updated_at,
                "scanned_floor": self._scanned_floor,
                "gaps": sorted(self._gaps)[:20000],
                "totals": self._totals,
                "origin": self._origin,
                "anchors": [[e, self._anchors[e]] for e in sorted(self._anchors)],
                "rows": rows,
            }
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(self.state_file.suffix + ".tmp")
            tmp.write_text(json.dumps(payload, separators=(",", ":")))
            tmp.replace(self.state_file)
        except Exception:  # noqa: BLE001
            pass

    def scanned_floor(self):
        with self.lock:
            return self._scanned_floor

    def set_address(self, address):
        # keep cached rows: they are keyed by epoch, not by address, so the
        # rewards/participation are simply recomputed for the new address
        if address and address != self.address:
            with self.lock:
                self.address = address

    def _fetch(self, ids, url=None, attempts=3):
        # The node occasionally answers a valid batch with an empty list, so a
        # short retry here saves a whole 5-second scan cycle (and, before the
        # gap tracking, lost those epochs for good).
        for attempt in range(attempts):
            try:
                result = rpc("epoch_summaries", [ids], url=url, timeout=8.0)
            except Exception:  # noqa: BLE001
                result = None
            if isinstance(result, list) and result:
                return result
            if attempt + 1 < attempts:
                time.sleep(0.4)
        return []

    def scan(self, head, window=96, deep=0, url=None):
        # (deep) is how many epochs below the current floor to backfill this pass
        """Fetch epoch summaries without holding the lock across network I/O."""
        if head <= 0:
            return
        with self.lock:
            if self._scanned_floor is None:
                self._scanned_floor = head
            missing = [e for e in range(head - window + 1, head + 1) if e not in self.rows and e > 0]
            if deep:
                low = max(1, self._scanned_floor - deep)
                missing.extend(e for e in range(low, self._scanned_floor) if e not in self.rows)
                self._scanned_floor = low
            # retry holes from earlier passes first, newest first, but capped so
            # an unreachable node cannot turn one pass into a full re-scan
            missing.extend(sorted(self._gaps, reverse=True)[:300])
            if head - window + 1 > 0 and self._scanned_floor > head - window + 1:
                self._scanned_floor = head - window + 1
            requested = set(missing)
        deep_ids = {e for e in missing if self._scanned_floor is not None
                    and e < head - window + 1} if deep else set()
        fetched = []
        for start in range(0, len(missing), 100):
            chunk = sorted(missing[start:start + 100], reverse=True)
            fetched.extend(self._fetch(chunk, url=url))
        got = set()
        with self.lock:
            for row in fetched:
                slim = _slim_row(row)
                if slim is not None:
                    self.rows[slim["epoch_id"]] = slim
                    got.add(slim["epoch_id"])
            if got:
                self.updated_at = time.time()
            # anything we asked for and did not get is a hole to retry; the
            # frontier must never advance over epochs we never stored
            self._gaps.update(requested - got)
            self._gaps.difference_update(got)
            self.head = max(self.head, head)
            self._prune(head)
            deep_got = len(got & deep_ids)
        if got:
            self.save()
        return deep_got

    def _prune(self, head):
        """Fold rows older than the kept window into the lifetime totals.

        Called with self.lock held. The totals are per address, so a change of
        address (rare: the wallet file is fixed) resets them and they rebuild
        from the kept rows."""
        cutoff = int(head) - _epoch_keep()
        if cutoff <= 0:
            return
        addr = self.address
        totals = self._totals
        if totals.get("address") != (addr or ""):
            totals = {"floor": None, "address": addr or "", "reward_total_raw": 0,
                      "epochs_proposed": 0}
            self._totals = totals
        if self._origin is None and self.rows:
            # remember the oldest epoch the index ever saw, before pruning takes
            # it: it is the one anchor older than anything we keep, and
            # span_seconds needs it to place a bond epoch that has been folded
            low_eid = min(self.rows)
            low_at = (self.rows[low_eid] or {}).get("finalized_at")
            if isinstance(low_at, (int, float)):
                self._origin = {"epoch": low_eid, "at": float(low_at)}
        old = [eid for eid in self.rows if eid < cutoff]
        if not old:
            return
        reward = 0
        proposed = 0
        for eid in old:
            row = self.rows.pop(eid, None)
            if not isinstance(row, dict):
                continue
            at = row.get("finalized_at")
            if isinstance(at, (int, float)) and eid % ANCHOR_STEP == 0:
                self._anchors[eid] = float(at)
            if addr:
                for rec in (row.get("reward_recipients") or []):
                    if isinstance(rec, dict) and rec.get("address") == addr:
                        try:
                            reward += int(rec.get("amount") or 0)
                        except (TypeError, ValueError):
                            pass
                if row.get("finalized_by") == addr:
                    proposed += 1
        totals["reward_total_raw"] = int(totals.get("reward_total_raw") or 0) + reward
        totals["epochs_proposed"] = int(totals.get("epochs_proposed") or 0) + proposed
        totals["floor"] = cutoff
        # gaps only matter inside the window we keep: an epoch the node will
        # not answer any more must not be re-requested every pass for ever
        self._gaps = {g for g in self._gaps if g >= cutoff}
        if len(self._anchors) > 600:
            for eid in sorted(self._anchors)[:len(self._anchors) - 600]:
                self._anchors.pop(eid, None)
        self._summary_cache = None

    def summary(self, participation_total=32):
        with self.lock:
            addr = self.address
            rows = self.rows
            head = self.head
            totals = dict(self._totals)
            cache = self._summary_cache
        # the snapshot asks once a second; the answer only changes when the
        # head or the row count does, so cache it on those two facts
        key = (head, len(rows), addr, totals.get("floor"),
               totals.get("reward_total_raw"), totals.get("epochs_proposed"))
        if cache and cache[0] == key:
            return cache[1]
        # rows older than the kept window have been folded into the carried
        # lifetime totals; what is left is walked in one pass, which is also
        # how the recent-window (2,000 epochs) and participation figures are
        # computed, so a lifetime number and a window number never disagree
        if totals.get("address") == (addr or ""):
            reward_total_raw = int(totals.get("reward_total_raw") or 0)
            epochs_proposed = int(totals.get("epochs_proposed") or 0)
        else:
            reward_total_raw = 0
            epochs_proposed = 0
        recent_sealed = 0
        recent_total = 0
        floor = head - PERF_WINDOW
        for eid in sorted(rows):
            row = rows[eid]
            if eid > floor:
                recent_total += 1
            recipients = row.get("reward_recipients") or []
            if addr:
                for rec in recipients:
                    if isinstance(rec, dict) and rec.get("address") == addr:
                        try:
                            reward_total_raw += int(rec.get("amount") or 0)
                        except (TypeError, ValueError):
                            pass
                # One counter, not two. `finalized_by` is the node that sealed
                # the epoch, and it is also the proposer reward recipient
                # whenever a record is written at all - empty (zero-tx) epochs
                # pay no fee, so they have no proposer record but still have a
                # finalizer. Counting the recipient role undercounted by
                # exactly those epochs.
                if row.get("finalized_by") == addr:
                    epochs_proposed += 1
                    if eid > floor:
                        recent_sealed += 1
        marks = []
        if addr and rows:
            for eid in range(max(1, head - participation_total + 1), head + 1):
                row = rows.get(eid)
                if not row:
                    continue
                recipients = row.get("reward_recipients") or []
                ours = any(isinstance(r, dict) and r.get("address") == addr for r in recipients)
                if ours or row.get("finalized_by") == addr:
                    marks.append(eid)
        cadence, cadence_p95 = cadence_stats(rows)
        result = {
            "reward_total_raw": reward_total_raw,
            "updated_at": self.updated_at,
            "epochs_proposed": epochs_proposed,
            "recent_sealed": recent_sealed,
            "recent_total": recent_total,
            "participation_marks": marks,
            "participation_low_epoch": (head - participation_total + 1) if head else None,
            "participation_high_epoch": head or None,
            "participation_total": participation_total,
            "participation_count": len(marks),
            "recent_cadence_seconds": cadence,
            "recent_cadence_p95_seconds": cadence_p95,
        }
        with self.lock:
            self._summary_cache = (key, result)
        return result

    def span_seconds(self, first_epoch, last_epoch):
        """Wall-clock seconds between two indexed epochs' finalisation.

        Used to annualise the validator's lifetime reward rate: the recent
        24-epoch cadence swings 4.1-4.9 s, which moved an APY estimate derived
        from it between 3.4 % and 4.1 % from one poll to the next. The bonded
        span is the same arithmetic over the whole sample instead.

        Rows older than the kept window are folded away, so the first epoch
        asked for may no longer be stored. The origin (the oldest epoch this
        index ever saw) and the newest row give the long-run line, and an epoch
        in between is placed on it; the answer is then exact for anything still
        held and a whole-span interpolation for anything older."""
        try:
            first = int(first_epoch)
            last = int(last_epoch)
        except (TypeError, ValueError):
            return None
        with self.lock:
            rows = self.rows
            origin = dict(self._origin) if isinstance(self._origin, dict) else None
        if not rows:
            return None
        # the index trails the chain by a few epochs, and the status head can be
        # newer than anything scanned: fall back to the newest row we hold
        if last not in rows:
            last = max(rows)
            if last < first:
                return None
        tb = (rows.get(last) or {}).get("finalized_at")
        if not isinstance(tb, (int, float)):
            return None
        with self.lock:
            row = self.rows.get(first)
            ta = row.get("finalized_at") if isinstance(row, dict) else None
            if not isinstance(ta, (int, float)):
                points = [(e, t) for e, t in self._anchors.items()]
                if (isinstance(origin, dict) and isinstance(origin.get("epoch"), int)
                        and isinstance(origin.get("at"), (int, float))):
                    points.append((origin["epoch"], float(origin["at"])))
                for eid in (min(self.rows), max(self.rows)):
                    at = (self.rows.get(eid) or {}).get("finalized_at")
                    if isinstance(at, (int, float)):
                        points.append((eid, float(at)))
                points = sorted(set(points))
                lo = hi = None
                for e, t in points:
                    if e <= first:
                        lo = (e, t)
                    elif hi is None:
                        hi = (e, t)
                        break
                if lo is None or hi is None or hi[0] == lo[0]:
                    return None
                slope = (hi[1] - lo[1]) / (hi[0] - lo[0])
                ta = lo[1] + (first - lo[0]) * slope
        if isinstance(ta, (int, float)) and tb > ta:
            return float(tb - ta)
        return None

EPOCHS = EpochIndex(STATE_FILE)
EPOCHS.load()



def epoch_sampler():
    """Refresh the epoch reward index.

    The validator can only be paid from its bonded epoch onward, so backfill
    from there (bounded) rather than from a fixed offset below the head; the
    head moves every few seconds and a fixed window misses our own early
    epochs once they fall out of it."""
    deep_left = None
    deep_empty = 0
    while True:
        try:
            addr = load_address()
            if addr:
                EPOCHS.set_address(addr)
            status, err = try_rpc("node_status", timeout=4.0)
            url = None
            if status is None and PUBLIC_RPC_FALLBACK:
                status, err = try_rpc("node_status", url=PUBLIC_RPC_FALLBACK, timeout=6.0)
                url = PUBLIC_RPC_FALLBACK if status is not None else None
            head = 0
            if isinstance(status, dict):
                head = status.get("head_epoch") or status.get("epoch") or 0
            if head:
                if deep_left is None:
                    # the backfill floor comes from the validator's bonded
                    # epoch, but only from a call that actually answered: one
                    # failed or timed-out enrollment used to pin the floor at 0
                    # and turn the sampler into a full-chain scan (256 epochs
                    # every 5 s, ~15 h of RPC) that also re-queued every epoch
                    # below the node's own history floor for ever
                    enrollment, _ = try_rpc("octra_validatorEnrollment",
                                            url=url or RPC_URL, timeout=3.0)
                    floor = None
                    if isinstance(enrollment, dict):
                        try:
                            bonded = int(enrollment.get("bonded_epoch"))
                            floor = max(1, min(int(head), bonded))
                        except (TypeError, ValueError):
                            floor = None
                    if floor is not None:
                        # a restored index may already cover most of the range,
                        # so only backfill below what is actually on disk
                        cached_floor = EPOCHS.scanned_floor()
                        deep_left = max(0, (cached_floor if cached_floor is not None
                                            else int(head)) - floor)
                step = min(deep_left, 256) if deep_left and deep_left > 0 else 0
                if step:
                    got_deep = EPOCHS.scan(int(head), deep=step, url=url)
                    # a batch below the node's own retention returns nothing:
                    # after three such batches in a row, stop walking down
                    # instead of asking again every five seconds
                    deep_empty = 0 if got_deep else deep_empty + 1
                    if deep_empty >= 3:
                        deep_left = 0
                    elif got_deep:
                        deep_left = max(0, deep_left - step)
                else:
                    EPOCHS.scan(int(head), url=url)
            else:
                time.sleep(5)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(5)


# --------------------------------------------------------------- snapshot header
_UPTIME = {"value": 0.0, "at": 0.0, "lock": threading.Lock()}
UPTIME_CACHE_SECONDS = 30   # the service start time does not move between calls


def node_uptime():
    """Seconds the node service has been up, asked of systemd at most every 30 s.

    The snapshot calls this once a second, and it used to fork a shell +
    systemctl for each call (~4.4 ms of CPU and a process every second)."""
    now = time.monotonic()
    with _UPTIME["lock"]:
        if _UPTIME["value"] and now - _UPTIME["at"] < UPTIME_CACHE_SECONDS:
            return _UPTIME["value"]
    value = 0.0
    try:
        out = subprocess.run(
            ["systemctl", "show", "-p", "ActiveEnterTimestampMonotonic", "--value",
             "octra-node.service"],
            capture_output=True, text=True, timeout=3).stdout.strip()
        mono = int(out)
        if mono > 0:
            boot = time.clock_gettime(time.CLOCK_BOOTTIME)
            value = max(0.0, boot - mono / 1_000_000)
    except Exception:  # noqa: BLE001
        value = 0.0
    with _UPTIME["lock"]:
        if value:
            _UPTIME["value"] = value
            _UPTIME["at"] = now
    return value or _UPTIME["value"]


# How many times octra-node has been started (i.e. restarted) lately. The
# service restarts are not in any RPC the node exposes and the journal is 4 GB,
# so the dashboard watches the thing it already samples once a second: the
# service's uptime. A start time (now - uptime) that is not the one seen before
# is a new start; the events are kept for a month so "restarts in 7 d" is a real
# count and not "since the dashboard was last restarted".
NODE_RESTART_FILE = Path(os.environ.get("OCTRA_DASH_RESTARTS",
    str(STATE_FILE.with_name("node-restarts.json"))))
NODE_RESTART_KEEP = 30 * 86400
NODE_RESTART_DEDUPE = 90   # a start time recomputed with jitter is the same start
_NODE_RESTARTS = {"rows": None, "lock": threading.Lock()}


def _load_node_restarts():
    try:
        blob = json.loads(NODE_RESTART_FILE.read_text())
        if isinstance(blob, list):
            return sorted(int(t) for t in blob if isinstance(t, (int, float)) and t > 0)
    except Exception:  # noqa: BLE001
        pass
    return []


def _save_node_restarts(rows):
    try:
        NODE_RESTART_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = NODE_RESTART_FILE.with_suffix(NODE_RESTART_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(rows, separators=(",", ":")))
        tmp.replace(NODE_RESTART_FILE)
    except Exception:  # noqa: BLE001
        pass


def note_node_start(uptime_seconds):
    """Record the octra-node start implied by the uptime we just read.

    Called from the sampler that already asks for node_uptime(); an uptime that
    keeps growing maps to the same start second and is a no-op."""
    try:
        up = float(uptime_seconds)
    except (TypeError, ValueError):
        return
    if up <= 0:
        return
    started = int(time.time() - up)
    now = int(time.time())
    with _NODE_RESTARTS["lock"]:
        rows = _NODE_RESTARTS["rows"]
        if rows is None:
            rows = _load_node_restarts()
        changed = False
        if not rows or started > rows[-1] + NODE_RESTART_DEDUPE or started < rows[0] - NODE_RESTART_DEDUPE:
            if not any(abs(started - t) <= NODE_RESTART_DEDUPE for t in rows):
                rows.append(started)
                rows.sort()
                changed = True
        keep = [t for t in rows if now - t <= NODE_RESTART_KEEP]
        if len(keep) != len(rows):
            rows = keep
            changed = True
        _NODE_RESTARTS["rows"] = rows
        if changed:
            _save_node_restarts(rows)


def node_restarts_summary():
    """Start events in the windows the node page prints, plus the last one."""
    now = int(time.time())
    with _NODE_RESTARTS["lock"]:
        rows = _NODE_RESTARTS["rows"]
        if rows is None:
            rows = _load_node_restarts()
            _NODE_RESTARTS["rows"] = rows
        rows = list(rows)
    return {
        "count_24h": sum(1 for t in rows if now - t <= 86400),
        "count_7d": sum(1 for t in rows if now - t <= 7 * 86400),
        "count_total": len(rows),
        "last_start": rows[-1] if rows else None,
        "tracked_since": rows[0] if rows else None,
    }


# Fields that must never regress to "empty" because one RPC call failed:
# every entry here keeps its last good value from the previous second.
_STICKY = {
    "status": {"validator": "", "current_epoch": 0, "head_epoch": 0, "state_root": None,
               "timestamp": None, "wallet_duty": None, "network_version": None, "epoch": 0},
    "validator": {},
    "wallet": {},
    "enrollment": {},
    "peers": {"voting": False, "p2p_diagnostics": {"connected": 0, "known": 0}},
}

_LAST = copy.deepcopy(_STICKY)  # last successful values
_SNAP = {"value": None, "at": 0.0, "lock": threading.Lock()}
_RPC_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=6, thread_name_prefix="rpc")


def call_all(calls, timeout=2.0):
    """Run independent RPC calls concurrently; return {name: result_or_None}."""
    futures = {}
    for name, fn in calls.items():
        futures[name] = _RPC_POOL.submit(fn)
    out = {}
    deadline = time.monotonic() + timeout
    for name, fut in futures.items():
        try:
            out[name] = fut.result(timeout=max(0.05, deadline - time.monotonic()))
        except Exception:  # noqa: BLE001
            out[name] = None
    return out


def _sticky(key, value):
    """Remember the newest good value; return the fallback if value is empty."""
    if value:
        _LAST[key] = value
        return value
    return copy.deepcopy(_LAST.get(key) or _STICKY[key])



def build_snapshot():
    now = time.time()
    address = load_address()

    # --- node RPCs: probe local first, fall back to the public endpoint ---
    status, _ = try_rpc("node_status", timeout=1.2)
    source_url = RPC_URL
    if not isinstance(status, dict) and PUBLIC_RPC_FALLBACK:
        status, _ = try_rpc("node_status", url=PUBLIC_RPC_FALLBACK, timeout=2.5)
        if isinstance(status, dict):
            source_url = PUBLIC_RPC_FALLBACK
    online = isinstance(status, dict)

    local = source_url == RPC_URL
    calls = {
        "validator": lambda: try_rpc("octra_validatorSetProof", url=source_url, timeout=2.0)[0],
    }
    if online:
        if local:
            calls["enrollment"] = lambda: try_rpc("octra_validatorEnrollment", timeout=2.0)[0]
            calls["peers"] = lambda: try_rpc("octra_consensusPeerStates", timeout=2.0)[0]
        if address:
            calls["wallet"] = lambda: try_rpc("octra_balance", [address], url=source_url, timeout=2.0)[0]
    results = call_all(calls) if calls else {}
    validator = results.get("validator")
    enrollment = results.get("enrollment")
    peers = results.get("peers")
    bal = results.get("wallet")

    # Fallback: if the validator set proof failed on the functioning endpoint,
    # try the other one (once) so a single slow node never blanks the UI.
    if not isinstance(validator, dict):
        alt = RPC_URL if source_url != RPC_URL else PUBLIC_RPC_FALLBACK
        if alt:
            validator = try_rpc("octra_validatorSetProof", url=alt, timeout=2.5)[0]

    status = status if isinstance(status, dict) else {}

    # --- carry forward last good values for anything that failed this second ---
    if status:
        head_epoch = status.get("head_epoch") or status.get("epoch") or 0
        current_epoch = status.get("current_epoch") or status.get("epoch") or head_epoch
        status_obj = {
            "validator": address or status.get("validator") or "",
            "current_epoch": current_epoch,
            "head_epoch": head_epoch,
            "state_root": status.get("state_root"),
            "timestamp": status.get("timestamp"),
            "wallet_duty": status.get("wallet_duty"),
            "network_version": status.get("network_version"),
        }
        _LAST["status"] = status_obj
        status_obj = dict(status_obj)
    else:
        # transient RPC failure: serve the previous second's status instead of zeros
        status_obj = dict(_LAST["status"])
        status_obj["stale"] = True
    if not status_obj.get("validator") and address:
        status_obj["validator"] = address

    validator_obj = {}
    if isinstance(validator, dict):
        # The page only needs address + weight per validator: it sorts the set
        # by weight, sums it, and looks up the local address. `pubkey` was
        # ~1.9 KB of base64 that never reached the DOM, and the scheduled set
        # was a second full copy of the same 40 rows (~6 KB) read only to test
        # whether our address is in it - so it is reduced to a membership flag
        # plus the activation epoch.
        validators = [
            {"address": v.get("address"), "weight": v.get("weight")}
            for v in (validator.get("validators") or []) if isinstance(v, dict)
        ]
        scheduled = validator.get("scheduled")
        scheduled_obj = None
        if isinstance(scheduled, dict):
            members = scheduled.get("validators") or []
            scheduled_obj = {
                "activate_epoch": scheduled.get("activate_epoch"),
                "weighted": scheduled.get("weighted"),
                "count": len(members),
                "addresses": [m.get("address") for m in members if isinstance(m, dict)],
            }
        validator_obj = {
            "validators": validators,
            "n": validator.get("n"),
            "f": validator.get("f"),
            "quorum": validator.get("quorum"),
            "validator_set_hash": validator.get("validator_set_hash"),
            "scheduled": scheduled_obj,
        }
    validator_obj = _sticky("validator", validator_obj)

    wallet = {}
    if isinstance(bal, dict):
        try:
            wallet = {
                "balance": float(int(bal.get("balance_raw") or "0")) / 1e6,
                "nonce": bal.get("nonce"),
            }
        except Exception:  # noqa: BLE001
            wallet = {}
    wallet = _sticky("wallet", wallet)

    if isinstance(peers, dict):
        peer_diag = peers.get("p2p_diagnostics") or {}
        # Which members of the active set this node has heard from recently.
        # `connected` counts P2P sockets - a different population from the
        # validator set, and routinely above quorum - so the UI uses this for
        # its "reachable validators" ring instead. Live peers answer an epoch
        # root query about every 40s; a 2-minute window keeps them in and the
        # genuinely stale ones (20+ minutes) out, with nothing in between.
        PEER_FRESH_SECONDS = 120.0
        set_addrs = {v.get("address") for v in (validator_obj.get("validators") or [])
                     if isinstance(v, dict)}
        peer_rows = [p for p in (peers.get("peers") or []) if isinstance(p, dict)]
        reachable = 0
        for row in peer_rows:
            if row.get("responder_addr") not in set_addrs:
                continue
            age = row.get("age_sec")
            if isinstance(age, (int, float)) and age <= PEER_FRESH_SECONDS:
                reachable += 1
        # the node's peer list never includes itself; count it when it is in the
        # active set, since it is by definition reachable to itself
        if address and address in set_addrs:
            reachable += 1
        votes = peers.get("round_votes") or {}
        def _tally(rows):
            best = None
            for row in rows if isinstance(rows, list) else []:
                if not isinstance(row, dict):
                    continue
                try:
                    weight = int(row.get("weight") or 0)
                except (TypeError, ValueError):
                    continue
                if best is None or weight > best[1]:
                    best = (int(row.get("voters") or 0), weight)
            return {"voters": best[0], "weight": best[1]} if best else None
        peer_obj = {
            "voting": bool(peers.get("voting")),
            "voting_reason": peers.get("voting_reason"),
            "round_state": peers.get("round_state") or {},
            # 38 rows of per-validator round state (~4.7 KB per poll) that the
            # page never reads; only the count is shown, via round_peer_count
            "round_peer_count": len(peers.get("round_peers") or []),
            "round_agreed": bool(peers.get("round_agreed")),
            "round_votes": {
                "quorum": votes.get("quorum"),
                "quorum_weight": votes.get("quorum_weight"),
                "prevotes": _tally(votes.get("prevotes")),
                "precommits": _tally(votes.get("precommits")),
            },
            "reachable_validators": reachable,
            "peer_states_known": len(peer_rows),
            "p2p_diagnostics": {
                "connected": int(peer_diag.get("connected") or 0) if isinstance(peer_diag, dict) else 0,
                "known": int(peer_diag.get("known") or 0) if isinstance(peer_diag, dict) else 0,
            },
        }
    else:
        peer_obj = {}
    peer_obj = _sticky("peers", peer_obj)

    enrollment_obj = {}
    if isinstance(enrollment, dict):
        state = enrollment.get("state")
        bond = enrollment.get("bond")
        enrollment_obj = {
            "state": state,
            "bond": int(bond) if isinstance(bond, str) and bond.isdigit() else bond,
            "bonded_epoch": enrollment.get("bonded_epoch"),
            "ready_epoch": enrollment.get("ready_epoch"),
            "exit_epoch": enrollment.get("exit_epoch"),
            "withdraw_epoch": enrollment.get("withdraw_epoch"),
            "duty": enrollment.get("duty"),
        }
    if local:
        enrollment_obj = _sticky("enrollment", enrollment_obj)
    else:
        enrollment_obj = copy.deepcopy(_LAST.get("enrollment") or {})

    # --- host metrics (cheap, local) ---
    mem_total, mem_used, mem_pct = read_mem()
    disk_total, disk_used, disk_pct = read_disk()
    with _cpu["lock"]:
        cpu_history = list(_cpu["history"])
    cpu = cpu_history[-1] if cpu_history else 0.0

    epoch = EPOCHS.summary()
    head_epoch = status_obj.get("head_epoch") or 0
    current_epoch = status_obj.get("current_epoch") or head_epoch
    # Epochs this validator could have been picked to seal: everything from the
    # epoch it bonded in up to the head. The proposal share is only meaningful
    # against this denominator.
    epochs_since_bonded = 0
    try:
        bonded_epoch = int(enrollment_obj.get("bonded_epoch"))
        if bonded_epoch > 0 and head_epoch >= bonded_epoch:
            epochs_since_bonded = head_epoch - bonded_epoch + 1
    except (TypeError, ValueError):
        epochs_since_bonded = 0

    # Wall time the bond has been in place, from the epoch index: the
    # denominator for the node page's estimated APY (see EpochIndex.span_seconds)
    bonded_seconds = EPOCHS.span_seconds(bonded_epoch, head_epoch) if epochs_since_bonded else None

    release = read_release()

    node_up = node_uptime()
    note_node_start(node_up)
    snapshot = {
        "online": bool(online),
        # the status block may be the previous good one: say so at the top
        # level so a page does not have to know where the flag lives
        "stale": bool(status_obj.get("stale")),
        "source": "none" if not online else ("local" if source_url == RPC_URL else "public"),
        "generated_at": now,
        "status": status_obj,
        "root": {"validator": status_obj.get("validator") or address, "epoch": current_epoch},
        "host": {
            "memory_total_bytes": mem_total,
            "memory_used_bytes": mem_used,
            "memory_used_pct": mem_pct,
            "disk_total_bytes": disk_total,
            "disk_used_bytes": disk_used,
            "disk_used_pct": disk_pct,
            "cpu_used_pct": cpu,
            "cpu_history": cpu_history,
            "load_1m": read_load(),
            "cpu_count": os.cpu_count() or 0,
            "uptime_seconds": host_uptime(),
        },
        "validator": validator_obj,
        "enrollment": enrollment_obj,
        "wallet": wallet,
        "rewards": {
            "total": epoch["reward_total_raw"] / 1e6 if epoch["reward_total_raw"] else 0,
            "total_raw": epoch["reward_total_raw"],
            "total_oct": f"{epoch['reward_total_raw'] / 1e6:.6f}",
            "updated_at": epoch["updated_at"] * 1000 if epoch["updated_at"] else None,
        },
        "price": read_price(),
        "network": {
            "recent_cadence_seconds": epoch["recent_cadence_seconds"],
            "recent_cadence_p95_seconds": epoch.get("recent_cadence_p95_seconds"),
            "participation_low_epoch": epoch["participation_low_epoch"],
            "participation_high_epoch": epoch["participation_high_epoch"],
            "participation_marks": epoch["participation_marks"],
            "participation_total": epoch["participation_total"],
            "participation_count": epoch["participation_count"],
        },
        "performance": {
            "epochs_proposed": epoch["epochs_proposed"],
            "epochs_since_bonded": epochs_since_bonded,
            "bonded_seconds": bonded_seconds,
            "bonded_cadence_seconds": (round(bonded_seconds / epochs_since_bonded, 3)
                                       if bonded_seconds and epochs_since_bonded else None),
            # last-2000-epoch window, so the node page and the performance page
            # quote the same efficiency instead of 0.5x vs 104%
            "recent_sealed": epoch["recent_sealed"],
            "recent_total": epoch["recent_total"],
            "node_uptime_seconds": node_up,
            # service starts the sampler has seen (see note_node_start)
            "node_restarts": node_restarts_summary(),
        },
        "peers": peer_obj,
        "release": release,
        # the node's own rank/score series (see snapshot_rank_trend): the
        # snapshot sampler runs once a second, so this reads the in-memory
        # history rather than the ranking itself — the performance sampler owns
        # the sampling and the two therefore cannot disagree
        "rank_trend": snapshot_rank_trend(),
    }
    return snapshot


# --------------------------------------------------------------- performance
PERF_WINDOW = int(os.environ.get("OCTRA_DASH_PERF_WINDOW", "2000"))
# Thin-evidence extension. 2,000 epochs is ~9 expected seals for the median
# validator and ~3 for the smallest: an availability reading there swings by
# tens of points on sampling noise alone (measured: SD 26.7 pts for bonds
# under 100k, 3.5 pts above 300k). A validator whose base-window expectation
# is below EVIDENCE_SEALS is measured over a longer window instead, reaching
# back at most EVIDENCE_MAX_WINDOW epochs, so every score rests on a
# comparable amount of evidence. Set EVIDENCE_SEALS=0 to score everyone on
# the base window.
EVIDENCE_SEALS = float(os.environ.get("OCTRA_DASH_EVIDENCE_SEALS", "32"))
EVIDENCE_MAX_WINDOW = int(os.environ.get("OCTRA_DASH_EVIDENCE_MAX", "24000"))
# The span the inactive test looks back over: the widest window the evidence
# extension can use, and the longest look-back the epoch index can answer for.
# It is the ceiling of a per-validator window, not the window itself: see
# inactive_span().
INACTIVE_WINDOW = max(EVIDENCE_MAX_WINDOW, PERF_WINDOW)
# Inactive = in the set and sealed nothing for this many expected intervals.
# e^-10 is one chance in 22026, so a working validator of any weight is not
# called inactive by luck; the look-back that holds 10 expected seals is
# ~6,600 epochs (6 h) for a 10k validator and ~2,000 (the floor, 1.9 h) for a
# 550k one. Set 0 to disable the test.
INACTIVE_EXPECTED_SEALS = float(os.environ.get("OCTRA_DASH_INACTIVE_SEALS", "10"))
# Grace after entering the active set: a validator that has just been admitted
# cannot have sealed since it joined, so it is not judged for its first base
# window (about two hours).
INACTIVE_MIN_TENURE = PERF_WINDOW
# Allowed measured spans, in epochs back from head. The evidence cut snaps up
# to the next rung, so a row's window is a stable span with a readable label
# (2,000 / 4,000 / 8,000 ...) rather than a boundary that creeps by an epoch or
# two on every poll and makes the score wobble with it.
EVIDENCE_LADDER = tuple(sorted({PERF_WINDOW * m for m in (1, 2, 4, 6, 8, 12)
                                if PERF_WINDOW * m <= max(EVIDENCE_MAX_WINDOW, PERF_WINDOW)}))
TX_PRIOR = 10.0   # seals of prior weight when shrinking a validator's tx rate
SCORE_PRIOR = 25.0  # seals of prior weight when shrinking a validator's score
LOW_CONFIDENCE = 0.75  # confidence below this = the score rests on a thin sample
_PERF = {"value": None, "at": 0.0, "lock": threading.Lock()}

PERF_HISTORY_FILE = Path(os.environ.get("OCTRA_DASH_PERF_HISTORY",
    str(STATE_FILE.with_name("performance-history.json"))))
PERF_HISTORY_BUCKET = 1800        # one point per 30 minutes
PERF_HISTORY_KEEP = 7 * 86400     # one week of history
RANK_HISTORY_POINTS = 48         # per-validator ranks shipped to /performance: 24 h
RANK_TREND_POINTS = 336          # own rank trend shipped to the node page: a week
RANK_AVG_WINDOW = 8              # trailing average of the rank: 8 samples = 4 h
_PERF_HISTORY = {"rows": None, "saved_at": 0.0, "lock": threading.Lock()}
# When the per-validator evidence window took effect. Recorded once, on disk,
# because the stored performance history predates it: median score, low
# confidence and every validator's rank step at the change (small validators
# stop being scored on 2,000 epochs), so day/week deltas and the rank-movement
# baseline may only use samples taken after it.
EVIDENCE_SINCE_FILE = PERF_HISTORY_FILE.with_name("performance-evidence.json")


def evidence_since():
    """Unix time the evidence window took effect (0 when it is switched off)."""
    if EVIDENCE_SEALS <= 0:
        return 0
    try:
        blob = json.loads(EVIDENCE_SINCE_FILE.read_text())
        ts = int(blob.get("since") or 0)
        if ts > 0:
            return ts
    except Exception:  # noqa: BLE001
        pass
    ts = int(time.time())
    try:
        EVIDENCE_SINCE_FILE.parent.mkdir(parents=True, exist_ok=True)
        EVIDENCE_SINCE_FILE.write_text(json.dumps({
            "since": ts, "evidence_seals": EVIDENCE_SEALS,
            "evidence_max_window": EVIDENCE_MAX_WINDOW}))
    except Exception:  # noqa: BLE001
        pass
    return ts


def _load_perf_history():
    try:
        blob = json.loads(PERF_HISTORY_FILE.read_text())
        if isinstance(blob, list):
            return [r for r in blob if isinstance(r, dict) and isinstance(r.get("t"), (int, float))]
    except Exception:  # noqa: BLE001
        pass
    return []


def _save_perf_history(rows):
    try:
        PERF_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = PERF_HISTORY_FILE.with_suffix(PERF_HISTORY_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(rows, separators=(",", ":")))
        tmp.replace(PERF_HISTORY_FILE)
    except Exception:  # noqa: BLE001
        pass


def perf_history():
    with _PERF_HISTORY["lock"]:
        rows = _PERF_HISTORY["rows"]
        if rows is None:
            rows = _load_perf_history()
            _PERF_HISTORY["rows"] = rows
        return list(rows)


def record_perf_history(point):
    """Half-hourly series of the ranking: median score, top-5 seal share and
    every validator's rank and score, so the page can show movement over time.

    The file is rewritten at most once every two minutes: the sampler runs
    every four seconds and the blob holds one entry per validator per sample."""
    now = int(point["t"])
    with _PERF_HISTORY["lock"]:
        rows = _PERF_HISTORY["rows"]
        if rows is None:
            rows = _load_perf_history()
        # Bucket on the half-hour INDEX, not on the previous row's timestamp.
        # The old test was `now - rows[-1]["t"] < BUCKET`, but replacing the
        # row also replaces its "t" with `now`, so the difference was always
        # ~0 and every sample overwrote the same row: the series could never
        # grow past one point and the trend / rank-movement / delta views
        # stayed empty forever.
        if rows and int(rows[-1]["t"]) // PERF_HISTORY_BUCKET == now // PERF_HISTORY_BUCKET:
            rows[-1] = point
        else:
            rows.append(point)
        cutoff = now - PERF_HISTORY_KEEP
        rows[:] = [r for r in rows if int(r["t"]) >= cutoff]
        # the per-row ranks used to be pruned against the CURRENT active set,
        # which erased a validator's rank history the moment it left the set
        # (and left nothing to come back to). Retention is the only prune now.
        _PERF_HISTORY["rows"] = rows
        if now - _PERF_HISTORY["saved_at"] >= 120:
            _save_perf_history(rows)
            _PERF_HISTORY["saved_at"] = now
        return rows


def perf_history_at(rows, seconds):
    """The stored point closest to `seconds` ago, or None when the history
    does not reach that far back yet."""
    if not rows:
        return None
    newest = int(rows[-1]["t"])
    target = newest - int(seconds)
    older = [r for r in rows if int(r["t"]) <= target]
    if not older:
        return None
    return older[-1]


def cadence_stats(rows, count=24):
    """Cadence of the chain over the last `count` finalized epochs.

    One definition for all three pages: the node page printed a 24-epoch median
    ("recent cadence") while /performance printed a 2,000-epoch median plus a
    p95, so the same chain read 4.5 s on one page and 4.43 s on another. Every
    page now shows this same pair.
    """
    recent = [rows[e] for e in sorted(rows, reverse=True)[:count]
              if isinstance(rows.get(e), dict)]
    times = sorted((float(r["finalized_at"]) for r in recent
                    if isinstance(r.get("finalized_at"), (int, float))), reverse=True)
    diffs = sorted(a - b for a, b in zip(times, times[1:]) if a > b)
    if not diffs:
        return None, None
    median = statistics.median(diffs)
    k = math.ceil(0.95 * len(diffs)) - 1
    return median, diffs[max(0, min(len(diffs) - 1, k))]


def _median(seq):
    if not seq:
        return None
    seq = sorted(seq)
    mid = len(seq) // 2
    return seq[mid] if len(seq) % 2 else (seq[mid - 1] + seq[mid]) / 2


BONDED_EPOCH_URL = os.environ.get("OCTRA_DASH_BONDED_FEED", "https://octrascan.io/net_state.json")
_BONDED = {"value": {}, "at": 0.0, "lock": threading.Lock()}


def bonded_epochs():
    """validator address -> bonded epoch (registration age), from the public
    octrascan network feed. The node's own RPC does not expose the registry,
    and a validator's expected seals should only count epochs it has actually
    been in the set for, so newer validators need this to be comparable."""
    now = time.monotonic()
    with _BONDED["lock"]:
        if _BONDED["value"] and now - _BONDED["at"] < 300:
            return _BONDED["value"]
    values = {}
    try:
        req = urllib.request.Request(BONDED_EPOCH_URL, headers={"User-Agent": "octra-dashboard/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            feed = json.loads(resp.read().decode("utf-8", "replace"))
        for row in ((feed.get("registry") or {}).get("candidates") or []):
            if not isinstance(row, dict):
                continue
            addr = row.get("address")
            try:
                bonded = int(row.get("bonded_epoch"))
            except (TypeError, ValueError):
                continue
            if isinstance(addr, str) and bonded > 0:
                values[addr] = bonded
    except Exception:  # noqa: BLE001
        values = {}
    if values:
        with _BONDED["lock"]:
            _BONDED["value"] = values
            _BONDED["at"] = now
        return values
    with _BONDED["lock"]:
        return _BONDED["value"]


SET_TENURE_FILE = Path(os.environ.get("OCTRA_DASH_SET_TENURE",
    str(STATE_FILE.with_name("set-tenure.json"))))
_TENURE = {"value": None, "lock": threading.Lock()}


def _save_tenure(state):
    try:
        SET_TENURE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SET_TENURE_FILE.with_suffix(SET_TENURE_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(state, separators=(",", ":")))
        tmp.replace(SET_TENURE_FILE)
    except Exception:  # noqa: BLE001
        pass


def active_set_tenure(proof, head):
    """address -> epoch it entered the active set (None = it was already a
    member when this file started, so its age is unknown).

    The chain replaces the active set on a schedule of its own (a new snapshot
    activates every 16 epochs, about a minute, and the set has been growing
    validator by validator), and it reports the *next* one in
    `scheduled.activate_epoch`. Dating the entry from that is what keeps a
    freshly admitted validator from being called inactive for the epochs it
    spent outside the set: only epochs as a member count towards its tenure.
    """
    addrs = [str(v.get("address")) for v in (proof.get("validators") or [])
             if isinstance(v, dict) and v.get("address")]
    sched = proof.get("scheduled") if isinstance(proof.get("scheduled"), dict) else {}
    sched_addrs = sorted(str(v.get("address")) for v in (sched.get("validators") or [])
                         if isinstance(v, dict) and v.get("address"))
    try:
        sched_at = int(sched.get("activate_epoch"))
    except (TypeError, ValueError):
        sched_at = None
    pending = ({"activate": sched_at, "addresses": sched_addrs}
               if sched_at is not None and sched_addrs else None)
    hash_ = proof.get("validator_set_hash")
    with _TENURE["lock"]:
        state = _TENURE["value"]
        if not isinstance(state, dict):
            try:
                loaded = json.loads(SET_TENURE_FILE.read_text())
                state = loaded if isinstance(loaded, dict) else {}
            except Exception:  # noqa: BLE001
                state = {}
        members = state.get("members") if isinstance(state.get("members"), dict) else {}
        if not members or state.get("hash") != hash_:
            if not members:
                # first run: everyone here predates the file, age unknown
                current = {a: None for a in addrs}
            else:
                prev = state.get("scheduled") if isinstance(state.get("scheduled"), dict) else {}
                when = None
                if prev and set(prev.get("addresses") or []) == set(addrs):
                    when = prev.get("activate")
                if not isinstance(when, int) or when <= 0 or when > head + 64:
                    when = head
                current = {a: members.get(a, when) for a in addrs}
            members = current
            state = {"hash": hash_, "members": current, "head": head,
                     "scheduled": pending, "updated": time.time()}
            _TENURE["value"] = state
            _save_tenure(state)
        elif state.get("head") != head or state.get("scheduled") != pending:
            state = dict(state, head=head, scheduled=pending, updated=time.time())
            _TENURE["value"] = state
            _save_tenure(state)
        return dict(state.get("members") or members)


_SET_SNAPSHOT = {"value": None, "at": 0.0, "lock": threading.Lock()}


def validator_set_snapshot(fresh=False):
    """head + the validator-set proof (weights, n, f, quorum, scheduled set),
    fetched once per sampler cycle and shared by the performance and the
    decentralisation builders.

    They used to read the set independently every six seconds; the chain
    activates a new set every 16 epochs (~a minute), so for a few seconds the
    two pages listed different validators, different n and different quorum.
    One read per cycle, both payloads."""
    now = time.monotonic()
    with _SET_SNAPSHOT["lock"]:
        value = _SET_SNAPSHOT["value"]
        if value is not None and not fresh and now - _SET_SNAPSHOT["at"] < 12.0:
            return value
    status, _ = try_rpc("node_status", timeout=1.5)
    source_url = RPC_URL
    if not isinstance(status, dict) and PUBLIC_RPC_FALLBACK:
        status, _ = try_rpc("node_status", url=PUBLIC_RPC_FALLBACK, timeout=2.5)
        if isinstance(status, dict):
            source_url = PUBLIC_RPC_FALLBACK
    status = status if isinstance(status, dict) else {}
    head = status.get("head_epoch") or status.get("epoch") or 0
    proof = try_rpc("octra_validatorSetProof", url=source_url, timeout=2.0)[0]
    if not isinstance(proof, dict) or not head:
        return None
    value = {"head": head, "proof": proof, "status": status, "source_url": source_url}
    with _SET_SNAPSHOT["lock"]:
        _SET_SNAPSHOT["value"] = value
        _SET_SNAPSHOT["at"] = time.monotonic()
    return value


WEIGHT_HISTORY_FILE = Path(os.environ.get("OCTRA_DASH_WEIGHT_HISTORY",
    str(STATE_FILE.with_name("weight-history.json"))))
_WEIGHT_HISTORY = {"value": None, "at": 0.0, "lock": threading.Lock()}


def _load_bond_history():
    try:
        blob = json.loads(WEIGHT_HISTORY_FILE.read_text())
        if isinstance(blob, dict) and isinstance(blob.get("bonds"), list):
            return blob
    except Exception:  # noqa: BLE001
        pass
    return {"scanned_to": 0, "scanned_from": 0, "bonds": []}


def _save_bond_history(blob):
    try:
        WEIGHT_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = WEIGHT_HISTORY_FILE.with_suffix(WEIGHT_HISTORY_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(blob, separators=(",", ":")))
        tmp.replace(WEIGHT_HISTORY_FILE)
    except Exception:  # noqa: BLE001
        pass


def _bond_floor(blob, scanned_from):
    """Oldest epoch the bond scan reaches. The per-validator evidence window
    may never reach back past it: before that epoch we do not know what the
    validator's weight was, and using today's weight would read a past bond
    increase as missed seals."""
    prev = int(blob.get("scanned_from") or 0)
    earliest = min((int(b[0]) for b in (blob.get("bonds") or [])), default=0)
    candidates = [v for v in (prev, earliest, int(scanned_from or 0)) if v > 0]
    return min(candidates) if candidates else 0


def bond_history(head):
    """Every validator_bond transaction up to `head`, scanned once and extended
    incrementally. Lets us reconstruct a validator's weight at any past epoch:
    weight_at(e) = current weight minus the bonds that happened after e.

    Without this, `expected` applied today's weight across the whole 2,000-epoch
    window, so a bond increase looked like missed seals (availability fell until
    the window rolled over) and a bond decrease looked like over-performance."""
    now = time.monotonic()
    with _WEIGHT_HISTORY["lock"]:
        cached = _WEIGHT_HISTORY["value"]
        if cached is not None and cached.get("scanned_to") == int(head) and now - _WEIGHT_HISTORY["at"] < 30:
            return cached
    blob = _load_bond_history()
    scanned = int(blob.get("scanned_to") or 0)
    lookback_floor = int(head) - PERF_WINDOW - 50
    from_epoch = max(scanned + 1, lookback_floor)
    # epochs the node failed to answer: retried until they land, never skipped.
    # Advancing scanned_to over a failed epoch used to drop its bond for good,
    # which then read as missed seals (a missed increase) or as over-performance
    # (a missed withdrawal) for ever.
    pending = sorted({int(e) for e in (blob.get("pending") or [])
                      if isinstance(e, int) and e > lookback_floor})
    if from_epoch > scanned + 1:
        # an outage longer than the look-back: those epochs are already outside
        # every window the pages measure, so the frontier may move past them
        scanned = from_epoch - 1
    if from_epoch <= int(head) or pending:
        to_scan = sorted(set(range(from_epoch, int(head) + 1)) | set(pending))
        found = []
        failed = []
        for e in to_scan:
            try:
                page = rpc("octra_transactionsByEpoch", [e], timeout=4.0)
            except Exception:  # noqa: BLE001
                failed.append(e)
                continue
            for tx in ((page or {}).get("transactions") or []):
                if tx.get("op_type") not in ("validator_bond", "validator_withdraw"):
                    continue
                try:
                    amt = int(tx.get("amount") or 0)
                except (TypeError, ValueError):
                    continue
                if amt > 0 and isinstance(tx.get("from"), str):
                    found.append([e, tx["from"], amt, tx.get("op_type")])
        ok = set(to_scan) - set(failed)
        advanced = scanned
        while (advanced + 1) in ok:
            advanced += 1
        blob["bonds"] = (blob.get("bonds") or []) + found
        blob["scanned_to"] = min(int(head), advanced)
        blob["pending"] = [e for e in failed if e > lookback_floor]
        blob["scanned_from"] = _bond_floor(blob, from_epoch)
        _save_bond_history(blob)
    elif int(blob.get("scanned_from") or 0) <= 0:
        # a blob written before the floor was recorded: the earliest bond it
        # holds is the latest the scan can have started, so clamp there
        floor = _bond_floor(blob, 0)
        if floor > 0:
            blob["scanned_from"] = floor
            _save_bond_history(blob)
    with _WEIGHT_HISTORY["lock"]:
        _WEIGHT_HISTORY["value"] = blob
        _WEIGHT_HISTORY["at"] = time.monotonic()
    return blob


def weight_segments(bonds, current_weights, first_epoch, last_epoch):
    """[(lo, hi, shares)] for each span of [first_epoch, last_epoch] over which
    the voting weights did not change. `shares` is address -> weight / total
    weight for that span, reconstructed backwards from the current weights and
    the bond/withdraw transactions after it.

    Every expected-seals calculation goes through this, so a validator's
    expected count is the integral of the share it actually held - a bond
    increase mid-window does not read as missed seals."""
    boundaries = sorted({b[0] for b in (bonds or ()) if first_epoch <= b[0] <= last_epoch})
    spans = []
    start = first_epoch
    for b in boundaries:
        if b > start:
            spans.append((start, b - 1))
        start = b
    spans.append((start, last_epoch))
    out = []
    for lo, hi in spans:
        span = hi - lo + 1
        if span <= 0:
            continue
        weights = dict(current_weights)
        for be, addr, amt, op in (bonds or ()):
            if be > lo and addr in weights:
                if op == "validator_withdraw":
                    weights[addr] = weights[addr] + amt  # withdrawn after this point
                else:
                    weights[addr] = max(0, weights[addr] - amt)
        total = sum(weights.values()) or 1
        out.append((lo, hi, {a: w / total for a, w in weights.items()}))
    return out


def expected_over_window(bonds, current_weights, epochs, first_epoch, last_epoch):
    """Integrate each validator's share of the total weight over the window.

    Returns {address: expected_seals} where expected sums to the number of
    epochs that were actually sealed in the window."""
    out = {a: 0.0 for a in current_weights}
    for lo, hi, shares in weight_segments(bonds, current_weights, first_epoch, last_epoch):
        span = hi - lo + 1
        for a, share in shares.items():
            out[a] += span * share
    return out


def build_performance():
    """Set-wide validator performance ranking from the epoch index.

    Four independent signals, each normalised to 0..1 and combined into a
    0..100 score:

      availability   sealed epochs / expected epochs (expected = sealed-total
                     x voting-weight share) - capped at 1 so over-proposing
                     does not buy a better score
      recency        exponential decay of the gap since the validator last
                     sealed an epoch, relative to its expected interval
      consistency    pass rate of inter-seal gaps <= 2x the expected interval,
                     divided by the random baseline (1 - e^-2 ~ 0.865), so a
                     healthy validator reads 1.0 regardless of how many seals
                     it has
      throughput     transactions per sealed epoch vs the 90th percentile of
                     the set (only the top ~10 % reach 1.0)

    The optimistic side of the composite is then shrunk toward the field
    median with an empirical-Bayes step, k = SCORE_PRIOR seals of prior:

        score = raw - (1 - sealed/(sealed + k)) * max(0, raw - median)

    so a validator that reads 100 on 4 lucky seals loses most of its excess
    over the field, a 200-seal validator keeps its reading, and a below-median
    score (including a validator with no seals at all) is left as measured.

    Equal scores are broken by `confidence` (sealed / (sealed + 10)), so
    better-measured validators rank above lucky small samples; rows whose
    confidence is below LOW_CONFIDENCE are flagged `low_confidence`.
    """
    snap = validator_set_snapshot()
    if snap is None:
        return None
    status = snap["status"]
    source_url = snap["source_url"]
    head = snap["head"]
    proof = snap["proof"]
    own_address = load_address()
    weights = {}
    pubkeys = {}
    for v in (proof.get("validators") or []):
        if not isinstance(v, dict):
            continue
        try:
            weights[str(v.get("address"))] = int(v.get("weight") or 0)
        except (TypeError, ValueError):
            continue
        pk = v.get("pubkey")
        if isinstance(pk, str):
            pubkeys[str(v.get("address"))] = pk
    total = sum(weights.values())
    if not weights or total <= 0:
        return None
    with EPOCHS.lock:
        rows = dict(EPOCHS.rows)
    # Two nested windows over the same epoch index. The base window
    # (PERF_WINDOW epochs) carries every set-wide number - cadence, tx per
    # epoch, the throughput scale, the top-five seal share, the rewards column.
    # Each validator is scored over the shortest suffix of the longer load that
    # gives it EVIDENCE_SEALS expected seals: the base window when that is
    # already enough (the heavy validators), a longer look-back otherwise.
    load = max(PERF_WINDOW, EVIDENCE_MAX_WINDOW if EVIDENCE_SEALS > 0 else PERF_WINDOW)
    window_all = []
    cursor = int(head)
    missing = 0
    while len(window_all) < load and cursor > 0:
        row = rows.get(cursor)
        if row is None:
            missing += 1
            if missing > 200:
                break
        else:
            missing = 0
            window_all.append(row)
        cursor -= 1
    window_all.reverse()
    if not window_all:
        return None
    window = window_all[-PERF_WINDOW:]
    epochs = len(window)
    base_first = window[0]["epoch_id"]
    last_epoch = window[-1]["epoch_id"]
    ext_first = window_all[0]["epoch_id"]
    all_epochs = [row["epoch_id"] for row in window_all]
    all_times = [row.get("finalized_at") for row in window_all]
    sealed_at = {a: [] for a in weights}      # every seal in the loaded range
    tx_by_seal = {a: {} for a in weights}     # epoch -> tx_count of the sealed epoch
    rewards = {a: 0 for a in weights}
    rewards_proposer = {a: 0 for a in weights}
    rewards_share = {a: 0 for a in weights}
    network_tx = []
    attributed_ids = []
    for row in window_all:
        fb = row.get("finalized_by")
        eid = row["epoch_id"]
        if fb in sealed_at:
            sealed_at[fb].append(eid)
            tx_by_seal[fb][eid] = int(row.get("tx_count") or 0)
            attributed_ids.append(eid)
        if eid < base_first:
            continue
        network_tx.append(int(row.get("tx_count") or 0))
        for rec in (row.get("reward_recipients") or []):
            addr = rec.get("address")
            if addr not in rewards:
                continue
            try:
                amount = int(rec.get("amount") or 0)
            except (TypeError, ValueError):
                continue
            # all roles count toward lifetime rewards in the window: proposer
            # fees paid every sealed epoch, plus validator-share distributions
            # (a once-a-day settlement paying out the reward pool pro-rata)
            rewards[addr] += amount
            if rec.get("role") == "proposer":
                rewards_proposer[addr] += amount
            else:
                rewards_share[addr] += amount
    sealed_base = {a: [e for e in eps if e >= base_first] for a, eps in sealed_at.items()}
    txs_base = {a: sum(tx_by_seal[a].get(e, 0) for e in sealed_base[a]) for a in weights}
    _med_tx = _median(network_tx)
    # a median of 0 is a real answer (quiet epochs), not a missing one
    net_median_tx = float(_med_tx) if _med_tx is not None else 1.0
    # Throughput is scored per-validator (tx per sealed epoch) against the 90th
    # percentile of the set, not the network median: most validators clear the
    # median, so capping there would read as a constant full-width block. Each
    # rate is first shrunk toward the network median (prior weight TX_PRIOR
    # seals) so a validator with 5-6 seals cannot set the top of the scale on
    # luck. Only the top ~10 % then reach 1.0. The cap is set on the base
    # window so the scale means the same thing for every validator's own window.
    shrunk_all = []
    for _addr in weights:
        _n = len(sealed_base[_addr])
        if _n:
            shrunk_all.append((txs_base[_addr] + net_median_tx * TX_PRIOR) / (_n + TX_PRIOR))
    shrunk_all.sort()
    tx_cap = shrunk_all[int(len(shrunk_all) * 0.9)] if shrunk_all else net_median_tx
    tx_cap = max(1.0, tx_cap)
    bonded = bonded_epochs()
    opening = opening_set()
    bond_blob = bond_history(head)
    bonds = bond_blob.get("bonds") or []
    scan_from = int(bond_blob.get("scanned_from") or 0)
    segments = weight_segments(bonds, weights, ext_first, last_epoch)
    # the evidence window may not reach back past the bond scan, and never
    # past the base window's own floor
    floor_epoch = min(base_first, max(ext_first, scan_from) if scan_from > 0 else ext_first)
    attributed_sorted = sorted(attributed_ids)

    def count_in(ids, lo, hi):
        return bisect.bisect_right(ids, hi) - bisect.bisect_left(ids, lo)

    def attribution_ratio(lo, hi):
        """Sealed-by-a-current-member share of the epochs in [lo, hi]. Epochs
        nobody in the set sealed (gaps, departed validators) must not count as
        missed seals, so expected is scaled down by this."""
        span = count_in(all_epochs, lo, hi)
        if span <= 0:
            return 1.0
        return max(count_in(attributed_sorted, lo, hi), 1) / span

    def expected_in(addr, lo, hi):
        total_share = 0.0
        for slo, shi, shares in segments:
            a, b = max(slo, lo), min(shi, hi)
            if b >= a:
                total_share += (b - a + 1) * shares.get(addr, 0.0)
        return total_share * attribution_ratio(lo, hi)

    def evidence_cut(addr):
        """Oldest epoch this validator has to be measured from to rest on
        EVIDENCE_SEALS expected seals. The base window is the floor: nobody is
        scored on less than PERF_WINDOW epochs, and heavy validators clear the
        bar there and stay on it."""
        if EVIDENCE_SEALS <= 0:
            return base_first
        acc = expected_in(addr, base_first, last_epoch)
        if acc >= EVIDENCE_SEALS:
            return base_first
        raw = None
        for slo, shi, shares in reversed(segments):   # newest span first
            if shi >= base_first:
                continue                              # already counted above
            share_seg = shares.get(addr, 0.0)
            if share_seg <= 0:
                continue
            per_epoch = share_seg * attribution_ratio(slo, shi)
            if per_epoch <= 0:
                continue
            needed = (EVIDENCE_SEALS - acc) / per_epoch
            span = shi - slo + 1
            if span >= needed:
                raw = max(slo, shi - int(math.ceil(needed)) + 1)
                break
            acc += per_epoch * span
        if raw is None:
            raw = floor_epoch
        # snap the span up to a rung of the ladder: a stable, readable window
        length = last_epoch - raw + 1
        rung = EVIDENCE_MAX_WINDOW
        for step in EVIDENCE_LADDER:
            if step >= length:
                rung = step
                break
        return max(last_epoch - rung + 1, floor_epoch)

    out = []
    for addr, w in weights.items():
        share = w / total
        cut = evidence_cut(addr)
        # only count epochs this validator could have sealed (it may have
        # bonded part-way through its window)
        since_epoch = bonded.get(addr)
        start = max(cut, since_epoch) if since_epoch else cut
        exposed = max(0, last_epoch - start + 1)
        if exposed <= 0:
            exposed = 1
        # expected seals integrated over the weight this validator actually held
        # in each epoch of ITS window (bond changes accounted for, so a bond
        # increase does not read as missed seals); the attribution ratio
        # normalises to the epochs actually sealed by current members
        exp = expected_in(addr, cut, last_epoch)
        eps = [e for e in sealed_at[addr] if e >= cut]
        sealed = len(eps)
        egap = (1.0 / share) if share > 0 else epochs
        gaps = [b - a for a, b in zip(eps, eps[1:])]
        if len(eps) < 2 and exposed < epochs:
            # too new to judge consistency: don't penalise the missing history
            gaps = []
        since = (int(head) - eps[-1]) if eps else exposed
        maxgap = max(gaps) if gaps else (since if eps else exposed)
        availability = min(1.0, sealed / exp) if exp > 0 else 0.0
        recency = math.exp(-max(0.0, since - egap) / (2 * egap)) if egap > 0 else 0.0
        # Gaps between seals are geometric with mean `egap`, so even a perfect
        # validator has P(gap > 2*egap) = e^-2 (~13.5 %) of its gaps long.
        # Score consistency against that random baseline, not against 1.0:
        # a validator at (or better than) expected randomness reads 1.0, and
        # sample size no longer changes how hard the test is.
        consistency_baseline = 1.0 - math.exp(-2.0)
        if gaps:
            passed = sum(1 for g in gaps if g <= 2 * egap) / len(gaps)
            consistency = min(1.0, passed / consistency_baseline)
        elif exposed < epochs and sealed >= 1:
            consistency = 1.0          # too new to judge; neutral weight
        else:
            consistency = 1.0 if sealed >= exp else 0.0
        txs_win = sum(tx_by_seal[addr].get(e, 0) for e in eps)
        my_tx = (txs_win / sealed) if sealed else 0.0
        # shrink the per-validator rate toward the network mean (prior weight 10
        # seals) so a lucky handful of seals cannot set the throughput scale
        prior_rate = net_median_tx
        shrunk = ((txs_win + prior_rate * TX_PRIOR) / (sealed + TX_PRIOR)) if sealed else 0.0
        throughput = min(1.0, shrunk / tx_cap) if sealed else 0.0
        raw_score = 100 * (0.45 * availability + 0.20 * recency + 0.20 * consistency + 0.15 * throughput)
        # How much evidence backs the score: a validator with 250 seals has a
        # well-measured record; one with 6 seals could be lucky. Used to shrink
        # the score toward the field median, to break ties, and shown in the UI.
        confidence = sealed / (sealed + 10.0) if sealed else 0.0
        label = LABELS.get(addr) or (NODE_LABEL if addr == own_address else "")
        # opening validator set: address listed in the official node config, and
        # the key still on chain matches the one the config names (so an address
        # handed to a different operator no longer counts)
        in_opening = addr in opening and (not opening[addr] or pubkeys.get(addr) == opening[addr])
        measured_epochs = last_epoch - cut + 1
        ci = bisect.bisect_left(all_epochs, cut)
        t_end = all_times[-1] if all_times else None
        t_start = all_times[ci] if ci < len(all_times) else None
        measured_hours = (round((float(t_end) - float(t_start)) / 3600.0, 2)
                          if isinstance(t_end, (int, float)) and isinstance(t_start, (int, float))
                          and t_end > t_start else None)
        out.append({
            "address": addr,
            "label": label,
            "category": category_of(addr, in_opening),
            "weight": round(w / 1e6, 2),
            "share_pct": round(share * 100, 3),
            "bonded_epoch": bonded.get(addr),
            "epochs_in_window": exposed,
            "is_new": exposed < epochs,
            # the window this row was measured over: the base window for the
            # heavy validators, a longer look-back for the thin-evidence ones
            "measured_epochs": measured_epochs,
            "measured_hours": measured_hours,
            "window_extended": cut < base_first,
            "window_first_epoch": cut,
            "sealed": sealed,
            "expected": round(exp, 1),
            "efficiency_pct": round(sealed / exp * 100, 1) if exp > 0 else 0.0,
            "last_sealed_epoch": eps[-1] if eps else None,
            "epochs_since": since,
            "max_gap": maxgap,
            "expected_gap": round(egap, 1),
            "tx": txs_win,
            "tx_per_epoch": round(my_tx, 1),
            "tx_rate_shrunk": round(shrunk, 2),
            "rewards_raw": rewards[addr],
            "rewards_proposer_raw": rewards_proposer[addr],
            "rewards_share_raw": rewards_share[addr],
            "availability": round(availability, 3),
            "recency": round(recency, 3),
            "consistency": round(consistency, 3),
            "throughput": round(throughput, 3),
            "consistency_baseline": round(consistency_baseline, 3),
            "confidence": round(confidence, 3),
            "raw_score": round(raw_score, 1),
            "score": round(raw_score, 1),
        })
    # Empirical-Bayes shrinkage of the optimistic side of the composite toward
    # the field median:
    #
    #   score = raw - (1 - sealed/(sealed + k)) * max(0, raw - median),  k = 25
    #
    # A validator with 4 seals that happens to read 100 is evidence for "fine,
    # maybe", not for "best in the set": its excess over the field median is
    # discounted by 4/29, so 100 becomes ~98 and a 250-seal 98 stays 98 - 0.1.
    # The shrink is one-sided on purpose. Below the median the raw reading is
    # kept as measured, so a validator with 0 seals in the window still scores
    # ~5 rather than being floated up to the median by the prior.
    # Both numbers are kept so the UI can show the raw measurement too.
    # in the active set (bonded, holding weight) but not working: no seal for
    # longer than its weight allows (see inactive_verdict, the one rule both
    # pages apply). Such a row is overdue, not slow, so it is kept out of the
    # score distribution below.
    _wide_seals, wide_last_seal = wide_window_seals(rows, last_epoch, INACTIVE_WINDOW)
    tenure_map = active_set_tenure(proof, head)
    for r in out:
        span = inactive_span(weights.get(r["address"], 0), total)
        last_seal = wide_last_seal.get(r["address"])
        since_index = (last_epoch - last_seal) if last_seal is not None else INACTIVE_WINDOW
        admitted = tenure_map.get(r["address"])
        tenure = max(0, last_epoch - admitted + 1) if isinstance(admitted, int) else None
        r["inactive_window"] = span
        r["tenure_epochs"] = tenure
        r["inactive"] = inactive_verdict(since_index, span, tenure, r["is_new"])
    scored = [r for r in out if not r["inactive"]]
    field_median = _median([r["raw_score"] for r in scored]) or 0.0
    for r in out:
        n = r["sealed"]
        excess = max(0.0, r["raw_score"] - field_median)
        shrunk = r["raw_score"] - (1.0 - n / (n + SCORE_PRIOR)) * excess if n else r["raw_score"]
        # an inactive row has no score: it is kept for its weight, seals and
        # window facts, but there is nothing to rank (docs/schemas.md)
        r["score"] = 0.0 if r["inactive"] else round(shrunk, 1)
        r["low_confidence"] = r["confidence"] < LOW_CONFIDENCE
    # inactive rows go last whatever their raw numbers say; the rest break
    # equal scores by evidence strength (more seals = better measured), so a
    # 550k validator with 250 seals ranks above a 10k validator with 6 seals
    # that happened to hit the same score
    out.sort(key=lambda r: (bool(r["inactive"]), -r["score"], -r["confidence"],
                            r["sealed"], r["address"]))
    # inactive rows are listed last and carry no rank: a rank is a place in
    # the score ranking and they have no score
    rank_i = 0
    for r in out:
        if r["inactive"]:
            r["rank"] = None
        else:
            rank_i += 1
            r["rank"] = rank_i
    # the score statistics describe the validators that are working; inactive
    # rows are counted and shown on their own (they would otherwise drag the
    # mean down and push the median and quartiles up)
    scores = sorted(r["score"] for r in scored)
    effs = sorted(r["efficiency_pct"] for r in scored)
    times = sorted(float(r["finalized_at"]) for r in window
                   if isinstance(r.get("finalized_at"), (int, float)))
    cad = sorted(b - a for a, b in zip(times, times[1:]) if b > a)

    def q(seq, p):
        """Nearest-rank percentile of an already-sorted sequence: the smallest
        element with at least p of the sample at or below it. The old version
        indexed seq[int(p*(n-1))] assuming sorted input, so p95 on the unsorted
        gap list picked an arbitrary element (and read below the median)."""
        if not seq:
            return None
        k = math.ceil(p * len(seq)) - 1
        return seq[max(0, min(len(seq) - 1, k))]

    window_seconds = None
    if len(times) >= 2:
        window_seconds = round(times[-1] - times[0], 1)
    elif cad:
        window_seconds = round(sum(cad), 1)
    # seal share of the top five by weight, straight from the epoch index and
    # over the base window (the per-validator `sealed` counts span different
    # windows, so summing those would not be a share of anything)
    by_weight = sorted(out, key=lambda r: -r["weight"])
    attributed_base = sum(len(v) for v in sealed_base.values()) or epochs
    top5_seals = sum(len(sealed_base.get(r["address"], [])) for r in by_weight[:5])
    top5_share_pct = round(top5_seals / attributed_base * 100, 1) if attributed_base else None

    payload = {
        "generated_at": time.time(),
        "source": ("none" if not head else
                   ("local" if source_url == RPC_URL else "public")),
        "head_epoch": head,
        # the epoch the chain is on now (one ahead of the last finalized one).
        # The node page has always shown this; the other two pages showed
        # head_epoch under the same "epoch" label, so the three heroes gave
        # three different numbers for the same thing.
        "current_epoch": status.get("current_epoch") or head,
        # the same build stamp the node page's footer shows, so all three
        # footers can print one identical node line
        "release": read_release(),
        "network_version": status.get("network_version"),
        "own_address": own_address,
        "own_label": NODE_LABEL,
        "validator_count": len(out),
        "quorum": proof.get("quorum"),
        "f": proof.get("f"),
        "total_weight_oct": round(total / 1e6, 2),
        "hhi": round(sum((w / total) ** 2 for w in weights.values()) * 10000),
        "opening": {
            "label": OPENING_LABEL,
            "count": sum(1 for r in out if r["category"] == OPENING_LABEL),
            "stake_oct": round(sum(weights[r["address"]] for r in out
                                   if r["category"] == OPENING_LABEL) / 1e6, 2),
            "share_pct": round(sum(weights[r["address"]] for r in out
                                   if r["category"] == OPENING_LABEL) / total * 100, 1),
            "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS",
        },
        # every chip the rows can carry, with its count and stake (panel key)
        "categories": category_summary(out, lambda r: weights[r["address"]], total),
        "window": {
            "epochs": epochs,
            "first": window[0]["epoch_id"],
            "last": window[-1]["epoch_id"],
            "hours": round(window_seconds / 3600.0, 2) if window_seconds else None,
            "seconds": window_seconds,
            "attributed_epochs": attributed_base,
            # thin-evidence extension: how far back a low-weight validator was
            # measured, so the page can say the window is per-validator
            "evidence_min_seals": EVIDENCE_SEALS,
            "evidence_max_epochs": EVIDENCE_MAX_WINDOW,
            # the inactive test looks back over each validator's own span
            # (row.inactive_window): never less than one base window, never
            # more than this cap, and long enough for 10 expected seals
            "inactive_epochs": INACTIVE_WINDOW,
            "inactive_min_epochs": INACTIVE_MIN_TENURE,
            "inactive_expected_seals": INACTIVE_EXPECTED_SEALS,
            "extended_validators": sum(1 for r in out if r["window_extended"]),
            "longest_measured_epochs": max((r["measured_epochs"] for r in out), default=None),
            "median_measured_epochs": int(_median([r["measured_epochs"] for r in out])) if out else None,
            "evidence_ladder": list(EVIDENCE_LADDER),
            "cadence_median_seconds": round(_median(cad), 2) if cad else None,
            "cadence_p95_seconds": round(q(cad, 0.95), 2) if cad else None,
            "tx_per_epoch_mean": round(sum(network_tx) / len(network_tx), 2) if network_tx else None,
            "tx_per_epoch_median": net_median_tx,
            "tx_per_epoch_cap": round(tx_cap, 2),
            "tx_total": sum(network_tx),
        },
        "summary": {
            "median_score": round(_median(scores), 1) if scores else None,
            "mean_score": round(sum(scores) / len(scores), 1) if scores else None,
            "p25_score": round(q(scores, 0.25), 1) if scores else None,
            "p75_score": round(q(scores, 0.75), 1) if scores else None,
            "median_efficiency_pct": round(_median(effs), 1) if effs else None,
            # the three buckets add up to scored_validators; the inactive rows
            # are counted on their own, because they have no score at all
            "scored_validators": len(scored),
            "healthy": sum(1 for r in scored if r["score"] >= 80),
            "degraded": sum(1 for r in scored if 60 <= r["score"] < 80),
            "at_risk": sum(1 for r in scored if r["score"] < 60),
            "stale": sum(1 for r in scored if r["epochs_since"] > 2 * r["expected_gap"]),
            "new_validators": sum(1 for r in out if r["is_new"]),
            "established_validators": sum(1 for r in out if not r["is_new"]),
            "low_confidence": sum(1 for r in scored if r["low_confidence"]),
            "inactive": sum(1 for r in out if r["inactive"]),
            "extended_validators": sum(1 for r in out if r["window_extended"]),
            "top5_seal_share_pct": top5_share_pct,
            "median_raw_score": round(field_median, 1) if scored else None,
            "share_distribution_seen": any(r["rewards_share_raw"] for r in out),
        },
        "validators": out,
    }
    return _with_perf_history(payload)


def _with_perf_history(payload):
    """Attach the half-hourly ranking history + the deltas the page shows.

    Kept in the same shape as the decentralisation history: one point per 30
    minutes for a week, holding the set median score, the top-5 seal share and
    each validator's rank/score so a validator's movement over time is visible.
    """
    if payload is None:
        return None
    rows_now = payload["validators"]
    point = {
        "t": int(time.time()),
        "head": payload["head_epoch"],
        "med": payload["summary"]["median_score"],
        "top5": payload["summary"]["top5_seal_share_pct"],
        "lowconf": payload["summary"]["low_confidence"],
        "r": {r["address"]: r["rank"] for r in rows_now},
    }
    # The node's own row, kept whole (address, rank, score): the rank of every
    # validator is already in `r`, but the score is not stored per sample, and
    # the main page plots this one node's rank against its score. Three fields
    # for one address costs ~60 bytes per half hour.
    own_address = payload.get("own_address")
    own_row = next((r for r in rows_now if r["address"] == own_address), None)
    if own_row is not None and own_row.get("rank") is not None:
        point["own"] = [own_address, own_row["rank"], round(float(own_row["score"]), 1)]
    rows = record_perf_history(point)
    since = evidence_since()
    if since:
        # samples from before the evidence window used a different scoring rule
        rows = [r for r in rows if int(r.get("t") or 0) >= since]
    if isinstance(payload.get("window"), dict):
        payload["window"]["evidence_since"] = since or None
    keep = ("t", "med", "top5", "lowconf")
    payload["history"] = [{k: r.get(k) for k in keep} for r in rows]
    deltas = {}
    for label, secs in (("day", 86400), ("week", 7 * 86400)):
        back = perf_history_at(rows, secs)
        if back is None:
            deltas[label] = {k: None for k in ("med", "top5", "lowconf")}
            continue
        deltas[label] = {
            k: (round((point[k] - back[k]), 2) if isinstance(point.get(k), (int, float))
                and isinstance(back.get(k), (int, float)) else None)
            for k in ("med", "top5", "lowconf")
        }
    payload["deltas"] = deltas
    # Same idea as the day/week deltas, but against the oldest sample there is:
    # a store younger than a day has no day baseline, so both pages used to
    # print a placeholder for their first 24 h while holding 15 h of data. The
    # footer quotes this baseline with its real age instead.
    oldest = rows[0] if rows else None
    usable = bool(oldest) and point["t"] - int(oldest["t"]) >= 3600
    payload["oldest"] = {
        "med": (round(point["med"] - oldest["med"], 1)
                if usable and isinstance(point.get("med"), (int, float))
                and isinstance(oldest.get("med"), (int, float)) else None),
        "top5": (round(point["top5"] - oldest["top5"], 1)
                 if usable and isinstance(point.get("top5"), (int, float))
                 and isinstance(oldest.get("top5"), (int, float)) else None),
        "hours": round((point["t"] - int(oldest["t"])) / 3600.0, 1) if usable else None,
        "usable": usable,
    }
    # Per-validator rank history, for addresses still in the set. The page only
    # needs a few hours of it (rank movement since a baseline sample), so the
    # series is truncated to the last RANK_HISTORY_POINTS samples: the full
    # week lives on disk but is not shipped on a 2 s poll.
    hist = {}
    for r in rows[-RANK_HISTORY_POINTS:]:
        for addr, rank in (r.get("r") or {}).items():
            hist.setdefault(addr, []).append([int(r["t"]), rank])
    payload["rank_history"] = hist
    # rank_trend is not included: it is the node page's own series (snapshot
    # carries it). /performance charts the set's medians instead.
    return payload


def backfill_tx_counts(limit=None):
    """Rows written before tx_count was part of the slim index have tx_count 0.

    Fetch the raw summaries for the most recent rows that lack it (bounded to
    the performance window) and merge the counts back into the index."""
    with EPOCHS.lock:
        head = EPOCHS.head
        rows = EPOCHS.rows
    if not head:
        return 0
    limit = limit or PERF_WINDOW
    need = [e for e in range(max(1, int(head) - limit + 1), int(head) + 1)
            if e not in rows or not rows[e].get("tx_count")]
    if not need:
        return 0
    filled = 0
    for start in range(0, len(need), 100):
        chunk = sorted(need[start:start + 100])
        try:
            raw = rpc("epoch_summaries", [chunk], timeout=10.0)
        except Exception:  # noqa: BLE001
            raw = None
        if not isinstance(raw, list) or not raw:
            continue
        with EPOCHS.lock:
            for item in raw:
                slim = _slim_row(item)
                if slim is None:
                    continue
                prev = EPOCHS.rows.get(slim["epoch_id"])
                if prev is not None:
                    prev = dict(prev)
                    prev["tx_count"] = slim["tx_count"]
                    EPOCHS.rows[slim["epoch_id"]] = prev
                else:
                    EPOCHS.rows[slim["epoch_id"]] = slim
                filled += 1
    if filled:
        EPOCHS.save(force=True)
    return filled


def rank_sampler():
    """Build the performance and decentralisation payloads from ONE validator
    set snapshot per cycle.

    The chain activates a new validator set every 16 epochs (~a minute) and the
    two builders used to read it on their own, so for a few seconds the two
    pages disagreed: 51 validators on one, 50 on the other, different n and
    quorum. One read, two payloads, then sleep to the next client poll (all
    three pages poll at REFRESH_MS, 6 s, common.js) - a shorter loop would only
    re-serve a payload the browser already rendered."""
    while True:
        try:
            validator_set_snapshot(fresh=True)
        except Exception:  # noqa: BLE001
            pass
        try:
            value = build_performance()
            if value is not None:
                with _PERF["lock"]:
                    _PERF["value"] = value
                    _PERF["at"] = time.monotonic()
        except Exception:  # noqa: BLE001
            pass
        try:
            value = _with_history(build_decentralization())
            if value is not None:
                with _DEC["lock"]:
                    _DEC["value"] = value
                    _DEC["at"] = time.monotonic()
        except Exception:  # noqa: BLE001
            pass
        time.sleep(6.0)


def snapshot_cadence():
    """The recent-cadence pair the node page prints (median, p95 over the last
    24 epochs). The sub-pages used a 2,000-epoch median instead, so the same
    chain read 4.5 s on the node page and 4.43 s on /performance. One number
    everywhere; the scoring window stays a separate fact."""
    with _SNAP["lock"]:
        value = _SNAP["value"]
    if not isinstance(value, dict):
        return None
    network = value.get("network") or {}
    median = network.get("recent_cadence_seconds")
    if not median:
        return None
    return {"median": round(median, 2),
            "p95": round(network.get("recent_cadence_p95_seconds") or 0, 2) or None}


def snapshot_current_epoch():
    """The epoch the node page is showing right now.

    The snapshot sampler runs every second and the other two samplers every
    four, so each page was printing its own reading of the same chain: the
    node page 2,849,309 while /performance still held 2,849,308. The two
    sub-pages now take the epoch from this single source so the three heroes
    cannot disagree.
    """
    with _SNAP["lock"]:
        value = _SNAP["value"]
    if not isinstance(value, dict):
        return None
    status = value.get("status") or {}
    epoch = status.get("current_epoch") or status.get("head_epoch")
    return int(epoch) if epoch else None


def snapshot_rank_trend():
    """This validator's own position in the /performance ranking, over the same
    half-hourly history that page plots, back to the full week the store keeps
    (RANK_TREND_POINTS). The per-validator history shipped to /performance stays
    at RANK_HISTORY_POINTS: that page only compares against six hours ago, while
    the node page's trend chart is the one read across days.

    The node page shows one node, so it needs one series rather than the set
    median: this address's rank and score per sample. Ranks come from the
    per-sample `r` map (kept for every validator); the score is only stored for
    the node's own address (`own`), so the score line starts at the first
    sample taken after that field was added and the chart simply draws it from
    there. Returns None until there are two samples to join."""
    address = load_address()
    if not address:
        return None
    rows = perf_history()
    since = evidence_since()
    if since:
        # the same floor _with_perf_history applies to `history`: without it
        # this one series reached back before the evidence window and was
        # scored under the old rule, so the two charts on the node page
        # covered different spans of time
        rows = [r for r in rows if int(r.get("t") or 0) >= since]
    rows = rows[-RANK_TREND_POINTS:]
    series = []
    for r in rows:
        rank = score = None
        own = r.get("own")
        if isinstance(own, list) and len(own) >= 3 and own[0] == address:
            rank, score = own[1], own[2]
        elif isinstance(r.get("r"), dict):
            # samples written before `own` existed still carry the rank
            rank = r["r"].get(address)
        if isinstance(rank, (int, float)):
            series.append([int(r["t"]), int(rank),
                           round(float(score), 1) if isinstance(score, (int, float)) else None])
    if len(series) < 2:
        return None

    newest = series[-1]

    # The page draws the raw rank solid and a trailing 8-sample (4 h) average
    # dashed, so the footer quotes both. The average is computed here with the
    # same window and alignment the client uses, so the two never disagree.
    def rolling(rows_, width=RANK_AVG_WINDOW):
        out = []
        for i in range(len(rows_)):
            seg = [p[1] for p in rows_[max(0, i - width + 1):i + 1]
                   if isinstance(p[1], (int, float))]
            out.append(round(sum(seg) / width, 1) if len(seg) == width else None)
        return out

    avgs = rolling(series)
    newest_avg = avgs[-1]

    def at(seconds):
        target = newest[0] - seconds
        older = [(i, p) for i, p in enumerate(series) if p[0] <= target]
        return older[-1] if older else None

    deltas = {}
    for label, secs in (("day", 86400), ("week", 7 * 86400)):
        back = at(secs)
        # a baseline less than an hour old is the same reading, not movement
        # (back is (index, point); the point's own timestamp is back[1][0] —
        # the old code dereferenced the index as if it were the point, which
        # only ever ran once the series reached back a day)
        if back is None or newest[0] - back[1][0] < 3600:
            deltas[label] = {"rank": None, "avg_rank": None, "score": None, "hours": None}
            continue
        bi, b = back
        back_avg = avgs[bi]
        deltas[label] = {
            # a lower rank is a better one, so the delta is places gained
            "rank": int(b[1] - newest[1]),
            "avg_rank": (round(back_avg - newest_avg, 1)
                         if isinstance(back_avg, (int, float))
                         and isinstance(newest_avg, (int, float)) else None),
            "score": (round(newest[2] - b[2], 1)
                      if isinstance(newest[2], (int, float)) and isinstance(b[2], (int, float))
                      else None),
            "hours": round((newest[0] - b[0]) / 3600.0, 1),
        }
    return {
        "address": address,
        "series": series,
        "deltas": deltas,
        # when the store is younger than a day (a fresh deployment) the day and
        # week deltas are both None; the oldest sample is the only baseline
        # there is, and the footer names its real age rather than printing a
        # placeholder for the first 24 hours the dashboard is up
        "oldest": {
            "rank": int(series[0][1] - newest[1]),
            # the first 7 samples have no full trailing window, so the oldest
            # baseline for the average is the first one that does
            "avg_rank": (round(next((a for a in avgs if isinstance(a, (int, float))), 0) - newest_avg, 1)
                         if isinstance(newest_avg, (int, float))
                         and any(isinstance(a, (int, float)) for a in avgs) else None),
            "score": (round(newest[2] - series[0][2], 1)
                      if isinstance(newest[2], (int, float)) and isinstance(series[0][2], (int, float))
                      else None),
            "hours": round((newest[0] - series[0][0]) / 3600.0, 1),
            "usable": newest[0] - series[0][0] >= 3600,
        },
        "span_seconds": newest[0] - series[0][0],
    }


def cached_performance():
    with _PERF["lock"]:
        value = _PERF["value"]
        at = _PERF["at"]
    if value is None:
        return {"error": UNAVAILABLE_MSG, "online": False}
    if time.monotonic() - at > 60:
        value = dict(value, stale=True)
    epoch = snapshot_current_epoch()
    if epoch:
        value = dict(value, current_epoch=epoch)
    recent = snapshot_cadence()
    if recent:
        value = dict(value, recent_cadence=recent)
    return value


UNAVAILABLE_MSG = "the node has not answered yet"

# ----------------------------------------------------------- decentralization
_DEC = {"value": None, "at": 0.0, "lock": threading.Lock()}


def _gini(weights):
    vals = sorted(weights)
    n = len(vals)
    total = sum(vals)
    if n == 0 or total <= 0:
        return None
    return sum((2 * (i + 1) - n - 1) * w for i, w in enumerate(vals)) / (n * total)


COMPARISON_URL = os.environ.get("OCTRA_DASH_NAKAFLOW_URL", "https://nakaflow.io/")
_COMPARE = {"value": None, "at": 0.0, "lock": threading.Lock()}
# Fallback snapshot (nakaflow.io, Chainflow tracker) used if the page cannot be
# fetched: Nakamoto coefficient (validators needed for >1/3 of stake).
_COMPARE_FALLBACK = [
    ("Avalanche", 26), ("Thorchain", 25), ("Monad", 17), ("Sui", 17), ("Cardano", 14),
    ("Aptos", 13), ("MultiversX", 13), ("Algorand", 12), ("Hedera", 10), ("Near", 9),
    ("Sei", 9), ("Binance", 7), ("Celestia", 6), ("Solana", 5), ("Polygon", 4),
    ("Namada", 4), ("Cosmos", 3), ("Hyperliquid", 3), ("Osmosis", 2), ("Base", 1),
]

# Only major PoS chains and privacy chains are shown in the comparison. Names are
# matched case-insensitively against the nakaflow chain names.
def _clean_text(value, limit=64):
    """Third-party text (chain names, mining-pool names, labels) is untrusted:
    keep it short, single-line and printable before it reaches the browser."""
    if not isinstance(value, str):
        return ""
    text = "".join(ch for ch in value if ch.isprintable())[:limit].strip()
    return text


_COMPARE_MAJORS = {
    "avalanche", "cardano", "solana", "polygon", "cosmos", "near", "sui", "aptos",
    "algorand", "hedera", "binance", "bnb", "celestia", "monad", "thorchain",
    "hyperliquid", "base", "osmosis", "sei", "multiversx", "avail",
}
_COMPARE_PRIVACY = {"namada", "penumbra", "secret network", "aztec", "aleo", "monero", "zcash"}


def _compare_kind(name):
    key = (name or "").strip().lower()
    if key in _COMPARE_PRIVACY:
        return "privacy"
    if key in _COMPARE_MAJORS:
        return "major"
    return None


# PoW chains in the comparison chart: mining-pool concentration, from public
# block or pool APIs. Each row counts pools, not validators, so the chart
# labels it "mining pools". Add a chain here to add a row.
POW_SOURCES = (
    {"name": "Bitcoin",
     "url": os.environ.get("OCTRA_DASH_BTC_POOLS_URL", "https://mempool.space/api/v1/mining/pools/1w"),
     "shape": "pools"},
    {"name": "Litecoin",
     "url": os.environ.get("OCTRA_DASH_LTC_POOLS_URL", "https://litecoinspace.org/api/v1/mining/pools/1w"),
     "shape": "pools"},
    {"name": "Zcash",
     "url": os.environ.get("OCTRA_DASH_ZEC_POOLS_URL", "https://api.zecblock.com/v1/mining/hashrate-share?period=7d"),
     "shape": "series"},
)
_POW = {"value": None, "at": 0.0, "lock": threading.Lock()}


def _pool_counts(shape, data):
    """[(blocks, pool name)] for one chain, from its source's answer.

    "pools" is mempool.space's shape: pools[].blockCount blocks in the window.
    "series" is a daily pool-share series (Zcash): each day's shares are
    weighted by that day's block count, so a quiet day does not weigh as much
    as a busy one."""
    if shape == "pools":
        counts = []
        for p in (data.get("pools") or []):
            if not isinstance(p, dict):
                continue
            try:
                counts.append((int(p.get("blockCount") or 0), _clean_text(p.get("name") or "unknown", 40)))
            except (TypeError, ValueError):
                continue
    else:
        agg = {}
        series = (data.get("data") or {}).get("series") or [] if isinstance(data, dict) else []
        for day in series:
            if not isinstance(day, dict):
                continue
            total = day.get("totalBlocks") or 0
            for name, share in (day.get("pools") or {}).items():
                if isinstance(share, (int, float)):
                    agg[name] = agg.get(name, 0.0) + share * total
        counts = [(c, _clean_text(n or "unknown", 40)) for n, c in agg.items()]
    return [(c, n) for c, n in counts if c > 0 and n]


def pow_rows():
    """Nakamoto coefficients for the PoW chains in the comparison, counted by
    mining pool over the source's window (1 week for both shapes), cached 30
    minutes. A source that fails is left out for the round; the rest stay."""
    now = time.monotonic()
    with _POW["lock"]:
        if _POW["value"] is not None and now - _POW["at"] < 1800:
            return _POW["value"]
    rows = []
    for src in POW_SOURCES:
        try:
            req = urllib.request.Request(src["url"], headers={"User-Agent": "octra-dashboard/1.0"})
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
            pools = sorted(_pool_counts(src["shape"], data), reverse=True)
            total = sum(c for c, _ in pools)
            if total <= 0:
                continue
            acc = 0.0
            need = total / 3.0
            nak = len(pools)
            for i, (c, _) in enumerate(pools, 1):
                acc += c
                if acc > need:
                    nak = i
                    break
            rows.append({"name": src["name"], "nakamoto": nak, "kind": "pow",
                         "note": _clean_text("mining pools · " + str(len(pools)) + " pools · "
                                             + str(int(round(total))) + " blocks", 80)})
        except Exception:  # noqa: BLE001
            continue
    with _POW["lock"]:
        if rows:
            _POW["value"] = rows
        elif _POW["value"]:
            # every source failed this round: serve the previous rows instead of
            # caching an empty list for the full half-hour ttl
            return _POW["value"]
        _POW["at"] = now
    return rows


def other_chains():
    """Nakamoto coefficients for other PoS chains, from nakaflow.io (cached 30 min)."""
    now = time.monotonic()
    with _COMPARE["lock"]:
        if _COMPARE["value"] and now - _COMPARE["at"] < 1800:
            return _COMPARE["value"]
    rows = []
    try:
        req = urllib.request.Request(COMPARISON_URL, headers={"User-Agent": "octra-dashboard/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            html = resp.read().decode("utf-8", "replace")
        start = html.find('"chains":[')
        if start >= 0:
            j = start + len('"chains":')
            depth = 0
            end = None
            for k in range(j, len(html)):
                ch = html[k]
                if ch == "[":
                    depth += 1
                elif ch == "]":
                    depth -= 1
                    if depth == 0:
                        end = k
                        break
            if end is not None:
                for c in json.loads(html[j:end + 1]):
                    r = c.get("results") or {}
                    name = r.get("name") or (r.get("metadata") or {}).get("blockchain")
                    val = r.get("currVal")
                    if isinstance(name, str) and isinstance(val, (int, float)) and val > 0:
                        clean = _clean_text(name, 64)
                        if clean:
                            rows.append({"name": clean, "nakamoto": int(val)})
    except Exception:  # noqa: BLE001
        rows = []
    if not rows:
        rows = [{"name": n, "nakamoto": v} for n, v in _COMPARE_FALLBACK]
    # keep only majors and privacy chains
    rows = [r for r in rows if _compare_kind(r["name"])]
    for r in rows:
        r["kind"] = _compare_kind(r["name"])
    rows.sort(key=lambda r: (-r["nakamoto"], r["name"]))
    with _COMPARE["lock"]:
        _COMPARE["value"] = rows
        _COMPARE["at"] = now
    return rows


DEC_HISTORY_FILE = Path(os.environ.get("OCTRA_DASH_DEC_HISTORY",
    str(STATE_FILE.with_name("decentralization-history.json"))))
_DEC_HISTORY_LOCK = threading.Lock()
HISTORY_BUCKET_SECONDS = 1800        # one point per 30 minutes
HISTORY_KEEP_SECONDS = 7 * 86400     # one week of history
_DEC_HISTORY = {"rows": None, "saved_at": 0.0}


def _load_dec_history():
    try:
        blob = json.loads(DEC_HISTORY_FILE.read_text())
        if isinstance(blob, list):
            return [row for row in blob if isinstance(row, dict) and isinstance(row.get("t"), (int, float))]
    except Exception:  # noqa: BLE001
        pass
    return []


def _save_dec_history(rows):
    try:
        DEC_HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = DEC_HISTORY_FILE.with_suffix(DEC_HISTORY_FILE.suffix + ".tmp")
        tmp.write_text(json.dumps(rows, separators=(",", ":")))
        tmp.replace(DEC_HISTORY_FILE)
    except Exception:  # noqa: BLE001
        pass


def record_dec_history(point):
    """Keep a half-hourly series of the concentration numbers so the page can
    show whether decentralisation is improving (and compare with yesterday)."""
    now = int(point["t"])
    with _DEC_HISTORY_LOCK:
        rows = _DEC_HISTORY["rows"]
        if rows is None:
            rows = _load_dec_history()
        # bucket on the half-hour index, not the previous row's timestamp -
        # see the note in record_perf_history: the old form always looked
        # "within the bucket" because replacing a row rewrote its timestamp
        if rows and int(rows[-1]["t"]) // HISTORY_BUCKET_SECONDS == now // HISTORY_BUCKET_SECONDS:
            rows[-1] = point
        else:
            rows.append(point)
        cutoff = now - HISTORY_KEEP_SECONDS
        rows[:] = [r for r in rows if int(r["t"]) >= cutoff]
        _DEC_HISTORY["rows"] = rows
        # the page rebuilds every 6 s; the file only needs to keep up with the
        # half-hour bucket, so write it at most every two minutes (it used to
        # be re-read and rewritten on every build)
        if now - _DEC_HISTORY["saved_at"] >= 120:
            _save_dec_history(rows)
            _DEC_HISTORY["saved_at"] = now
        return rows


def dec_history():
    with _DEC_HISTORY_LOCK:
        if _DEC_HISTORY["rows"] is None:
            _DEC_HISTORY["rows"] = _load_dec_history()
        return list(_DEC_HISTORY["rows"])


def history_delta(rows, current, key, seconds):
    """Change in `key` over the last `seconds`, measured against the stored
    sample closest to that horizon (None if there is no usable earlier point)."""
    if not rows:
        return None
    target = current["t"] - seconds
    older = [r for r in rows if int(r["t"]) <= target]
    # No sample that old yet -> no comparison. This used to fall back to the
    # oldest stored row, which made a 30-second-old dashboard claim "0.00 vs
    # yesterday" on every metric (the two samples were seconds apart). Matches
    # perf_history_at(), which already returned None in this case.
    if not older:
        return None
    pick = older[-1]
    if key not in pick or pick.get(key) is None:
        return None
    return round(current[key] - pick[key], 2)


def build_decentralization():
    """Concentration / decentralization metrics for the active validator set."""
    snap = validator_set_snapshot()
    if snap is None:
        return None
    status = snap["status"]
    source_url = snap["source_url"]
    head = snap["head"]
    proof = snap["proof"]
    rows = []
    pubkeys = {}
    for v in (proof.get("validators") or []):
        if not isinstance(v, dict):
            continue
        try:
            w = int(v.get("weight") or 0)
        except (TypeError, ValueError):
            continue
        if w <= 0:
            continue
        rows.append({"address": str(v.get("address")), "weight": w})
        if isinstance(v.get("pubkey"), str):
            pubkeys[str(v.get("address"))] = v["pubkey"]
    if not rows:
        return None
    rows.sort(key=lambda r: -r["weight"])
    total = sum(r["weight"] for r in rows)
    n = len(rows)
    shares = [r["weight"] / total for r in rows]

    def nakamoto(fraction):
        acc = 0.0
        for i, sh in enumerate(shares, 1):
            acc += sh
            if acc > fraction:
                return i
        return n

    cumulative = []
    acc = 0.0
    for i, sh in enumerate(shares, 1):
        acc += sh
        cumulative.append({"k": i, "pct": round(acc * 100, 3)})

    # Lorenz curve (share of weight held by bottom x % of validators)
    asc = list(reversed(shares))
    acc = 0.0
    lorenz = [{"x": 0.0, "y": 0.0}]
    for i, sh in enumerate(asc, 1):
        acc += sh
        lorenz.append({"x": round(i / n * 100, 2), "y": round(acc * 100, 2)})

    buckets = [
        {"label": "< 20k", "lo": 0, "hi": 20_000},
        {"label": "20k – 50k", "lo": 20_000, "hi": 50_000},
        {"label": "50k – 150k", "lo": 50_000, "hi": 150_000},
        {"label": "150k – 300k", "lo": 150_000, "hi": 300_000},
        {"label": "300k+", "lo": 300_000, "hi": None},
    ]
    for b in buckets:
        members = [r for r in rows if r["weight"] / 1e6 >= b["lo"] and (b["hi"] is None or r["weight"] / 1e6 < b["hi"])]
        b["count"] = len(members)
        b["share_pct"] = round(sum(r["weight"] for r in members) / total * 100, 2)

    bonded = bonded_epochs()
    with EPOCHS.lock:
        idx = dict(EPOCHS.rows)
    window = []
    cursor = int(head)
    missing = 0
    while len(window) < PERF_WINDOW and cursor > 0:
        row = idx.get(cursor)
        if row is None:
            missing += 1
            if missing > 200:
                break
        else:
            missing = 0
            window.append(row)
        cursor -= 1
    window.reverse()
    seals = {r["address"]: 0 for r in rows}
    for row in window:
        fb = row.get("finalized_by")
        if fb in seals:
            seals[fb] += 1
    wide_last = window[-1]["epoch_id"] if window else head
    _wide_seals, wide_last_seal = wide_window_seals(idx, wide_last, INACTIVE_WINDOW)
    tenure_map = active_set_tenure(proof, head)
    sealed_total = sum(seals.values()) or 1
    seal_rows = sorted(((seals[r["address"]], r["address"]) for r in rows), reverse=True)
    seal_shares = [c / sealed_total for c, _ in seal_rows]

    def seal_nakamoto(fraction):
        acc = 0.0
        for i, sh in enumerate(seal_shares, 1):
            acc += sh
            if acc > fraction:
                return i
        return n

    opening = opening_set()
    own_address = load_address()
    owners = []
    for i, r in enumerate(rows, 1):
        assigned = bonded.get(r["address"])
        owner_addr = r["address"]
        in_opening = owner_addr in opening and (
            not opening[owner_addr] or pubkeys.get(owner_addr) == opening[owner_addr])
        owner_seals = seals.get(r["address"], 0)
        # the same rule build_performance applies (see inactive_verdict)
        owner_new = bool(assigned and window and assigned > window[0]["epoch_id"])
        span = inactive_span(r["weight"], total)
        last_seal = wide_last_seal.get(owner_addr)
        since_index = (wide_last - last_seal) if last_seal is not None else INACTIVE_WINDOW
        admitted = tenure_map.get(owner_addr)
        tenure = max(0, wide_last - admitted + 1) if isinstance(admitted, int) else None
        owner_inactive = inactive_verdict(since_index, span, tenure, owner_new)
        owners.append({
            "rank": i,
            "address": owner_addr,
            "category": category_of(owner_addr, in_opening),
            "weight": round(r["weight"] / 1e6, 2),
            "share_pct": round(r["weight"] / total * 100, 2),
            "cumulative_pct": round(sum(x["weight"] for x in rows[:i]) / total * 100, 2),
            "bonded_epoch": assigned,
            "seals": owner_seals,
            "seal_share_pct": round(owner_seals / sealed_total * 100, 2),
            "inactive": owner_inactive,
            "inactive_window": span,
            "tenure_epochs": tenure,
            "label": LABELS.get(r["address"]) or (NODE_LABEL if r["address"] == own_address else ""),
        })

    # same pubkey-verified test the owners loop used, so count and stake agree
    marked_opening = {o["address"] for o in owners if o["category"] == OPENING_LABEL}
    raw_weights = {r["address"]: r["weight"] for r in rows}

    # operator grouping (optional): validators mapped to the same operator name
    # in OCTRA_DASH_OPERATORS are counted as one entity; unmapped validators are
    # their own entity. Without mappings this is identical to the address view.
    entity_weights = {}
    for r in rows:
        name = OPERATORS.get(r["address"]) or r["address"]
        entity_weights[name] = entity_weights.get(name, 0) + r["weight"]
    entity_rows = sorted(entity_weights.items(), key=lambda kv: -kv[1])
    entity_total = sum(w for _, w in entity_rows) or 1
    entity_shares = [w / entity_total for _, w in entity_rows]
    entity_n = len(entity_rows)

    def entity_nakamoto(fraction):
        acc = 0.0
        for i, sh in enumerate(entity_shares, 1):
            acc += sh
            if acc > fraction:
                return i
        return entity_n

    entity_hhi = sum(sh * sh for sh in entity_shares) * 10000
    operators = {
        "mapped": len(OPERATORS),
        "entities": entity_n,
        "merged": sum(1 for name in entity_weights if name in OPERATORS.values()),
        "nakamoto": {"third": entity_nakamoto(1 / 3), "half": entity_nakamoto(1 / 2), "twothird": entity_nakamoto(2 / 3)},
        "hhi": round(entity_hhi),
        "gini": round(_gini(entity_shares), 4),
        "effective": round(1 / sum(sh * sh for sh in entity_shares), 1),
        "top": [{"name": (name if name in OPERATORS.values() else name[:10] + "…"),
                 "weight": round(w / 1e6, 2),
                 "share_pct": round(w / entity_total * 100, 2),
                 "validators": sum(1 for r in rows if (OPERATORS.get(r["address"]) or r["address"]) == name)}
                for name, w in entity_rows[:10]],
    }

    # median gap between consecutive epochs in the window (falls back to the
    # mainnet ~4.4 s cadence when the window holds no timestamps yet)
    _times = sorted(float(r["finalized_at"]) for r in window
                    if isinstance(r.get("finalized_at"), (int, float)))
    cadence_seconds = round(_median([b - a for a, b in zip(_times, _times[1:]) if b > a]) or 4.4, 2)

    top = lambda count: round(sum(shares[:count]) * 100, 2)
    others = other_chains() + pow_rows()
    mine = nakamoto(1 / 3)
    combined = sorted(others + [{"name": "Octra", "nakamoto": mine, "octra": True, "kind": "octra"}],
                      key=lambda r: (-r["nakamoto"], r["name"]))
    better = sum(1 for r in others if r["nakamoto"] <= mine)
    return {
        "comparison": {
            "metric": "nakamoto 1/3",
            "source": "nakaflow.io (Chainflow, PoS) · mempool.space, litecoinspace.org, zecblock.com (PoW pools)",
            "chains": combined,
            "octra_rank": next(i for i, r in enumerate(combined, 1) if r.get("octra")),
            "total": len(combined),
            "beats": better,
            "median_other": _median([r["nakamoto"] for r in others]) if others else None,
        },
        "generated_at": time.time(),
        "source": ("none" if not head else
                   ("local" if source_url == RPC_URL else "public")),
        "head_epoch": head,
        # see build_performance: the hero "epoch" is the epoch in progress, the
        # same number the node page prints; head_epoch stays for the window math
        "current_epoch": status.get("current_epoch") or head,
        # the same build stamp the node page's footer shows, so all three
        # footers can print one identical node line
        "release": read_release(),
        "network_version": status.get("network_version"),
        "own_address": own_address,
        "own_label": NODE_LABEL,
        "validator_count": n,
        "quorum": proof.get("quorum"),
        "f": proof.get("f"),
        "weighted": bool(proof.get("weighted")),
        "total_weight_oct": round(total / 1e6, 2),
        "opening": {
            "label": OPENING_LABEL,
            "count": sum(1 for o in owners if o["category"] == OPENING_LABEL),
            "stake_oct": round(sum(r["weight"] for r in rows if r["address"] in marked_opening) / 1e6, 2),
            "share_pct": round(sum(r["weight"] for r in rows if r["address"] in marked_opening) / total * 100, 1),
            "source": "octra-labs/lite_node config/network.env · OCTRA_VALIDATORS",
        },
        "categories": category_summary(owners, lambda o: raw_weights.get(o["address"], 0), total),
        "scheduled": {"activate_epoch": (proof.get("scheduled") or {}).get("activate_epoch"),
                       "count": len((proof.get("scheduled") or {}).get("validators") or [])},
        # epoch cadence over the same 2,000-epoch window, so an epoch ETA (the
        # scheduled set change) can be shown in seconds instead of bare epochs
        "cadence_seconds": cadence_seconds,
        "nakamoto": {"third": nakamoto(1 / 3), "half": nakamoto(1 / 2), "twothird": nakamoto(2 / 3)},
        "nakamoto_seals": {"third": seal_nakamoto(1 / 3), "half": seal_nakamoto(1 / 2), "twothird": seal_nakamoto(2 / 3)},
        "hhi": round(sum(sh * sh for sh in shares) * 10000),
        "hhi_min": round(10000 / n, 1),
        # normalised concentration: 0 = all weights equal, 1 = one holder owns all.
        # HHI's absolute bands ("< 1500 competitive") come from market-share usage
        # and mislead for a 40-validator set whose floor is already 10,000/n.
        "hhi_norm": round((sum(sh * sh for sh in shares) * 10000 - 10000 / n) / (10000 - 10000 / n), 3) if n > 1 else 0.0,
        "gini": round(_gini(shares), 4),
        "top_shares": {
            "one": top(1), "three": top(3), "five": top(5), "seven": top(7),
            "ten": top(10), "fifteen": top(15), "twenty": top(20),
        },
        "effective_validators": round(1 / sum(sh * sh for sh in shares), 1),
        "operators": operators,
        "cumulative": cumulative,
        "lorenz": lorenz,
        "buckets": buckets,
        "owners": owners,
        # validators that hold weight but sealed nothing in the window: the
        # weight-based figures (hhi, nakamoto, effective) count their bonds,
        # the seal-based ones do not
        "inactive": {
            "count": sum(1 for o in owners if o["inactive"]),
            "share_pct": round(sum(o["share_pct"] for o in owners if o["inactive"]), 2),
            "seal_share_pct": round(sum(o["seal_share_pct"] for o in owners if o["inactive"]), 2),
            "addresses": [o["address"] for o in owners if o["inactive"]],
            # the inactive test looks back over each owner's own span
            # (owner.inactive_window): at least one base window, at most this
            # cap, and long enough for `expected_seals` expected seals
            "window_epochs": INACTIVE_WINDOW,
            "min_epochs": INACTIVE_MIN_TENURE,
            "expected_seals": INACTIVE_EXPECTED_SEALS,
        },
        "seals_window": {"epochs": len(window), "first": window[0]["epoch_id"] if window else None,
                          "last": window[-1]["epoch_id"] if window else None,
                          "attributed": sealed_total},
        "new_validators": sum(1 for r in rows if bonded.get(r["address"]) and window and bonded[r["address"]] > window[0]["epoch_id"]),
    }


def _with_history(payload):
    """Attach the half-hourly concentration series and day/week deltas."""
    if payload is None:
        return None
    point = {
        "t": int(time.time()),
        "hhi": payload["hhi"],
        "hhi_norm": payload.get("hhi_norm"),
        "nakamoto": payload["nakamoto"]["third"],
        "top1": payload["top_shares"]["one"],
        "top5": payload["top_shares"]["five"],
        "top10": payload["top_shares"]["ten"],
        "effective": payload["effective_validators"],
        "gini": payload["gini"],
    }
    rows = record_dec_history(point)
    payload["history"] = [{k: r.get(k) for k in ("t", "hhi", "hhi_norm", "nakamoto", "top1", "top5", "top10", "effective", "gini")} for r in rows]
    keys = ("hhi", "nakamoto", "top1", "top5", "effective")
    payload["deltas"] = {
        "day": {k: history_delta(rows, point, k, 86400) for k in keys},
        "week": {k: history_delta(rows, point, k, 7 * 86400) for k in keys},
    }
    # Same fallback the other two charts carry: a store younger than a day has
    # no day baseline, so the four trend tiles used to print "no 24 h comparison
    # yet" while holding 17 h of data. Quote the oldest sample and its real age
    # instead, and leave the placeholder for a store that really is < 1 h old.
    oldest = rows[0] if rows else None
    usable = bool(oldest) and point["t"] - int(oldest["t"]) >= 3600
    payload["oldest"] = {
        k: (round(point[k] - oldest[k], 2)
            if usable and isinstance(point.get(k), (int, float))
            and isinstance(oldest.get(k), (int, float)) else None)
        for k in keys
    }
    payload["oldest"]["hours"] = round((point["t"] - int(oldest["t"])) / 3600.0, 1) if usable else None
    payload["oldest"]["usable"] = usable
    return payload


def cached_decentralization():
    with _DEC["lock"]:
        value = _DEC["value"]
        at = _DEC["at"]
    if value is None:
        return {"error": UNAVAILABLE_MSG, "online": False}
    if time.monotonic() - at > 90:
        value = dict(value, stale=True)
    epoch = snapshot_current_epoch()
    if epoch:
        value = dict(value, current_epoch=epoch)
    recent = snapshot_cadence()
    if recent:
        value = dict(value, recent_cadence=recent)
    return value


def snapshot_sampler():
    """Build the snapshot once per second in the background so requests are instant."""
    last_good = None
    while True:
        try:
            value = build_snapshot()
            with _SNAP["lock"]:
                _SNAP["value"] = value
                _SNAP["at"] = time.monotonic()
            last_good = value
        except Exception as exc:  # noqa: BLE001
            with _SNAP["lock"]:
                if _SNAP["value"] is None:
                    _SNAP["value"] = snapshot_stub(str(exc))
                else:
                    _SNAP["value"] = dict(_SNAP["value"], stale=True)
        time.sleep(0.9)


def snapshot_stub(reason):
    return {
        "online": False, "source": "none", "stub": True, "generated_at": time.time(),
        "status": {"validator": "", "current_epoch": 0, "head_epoch": 0},
        "root": {"validator": "", "epoch": 0},
        "host": {}, "validator": {}, "enrollment": {}, "wallet": {},
        "rewards": {"total": 0, "updated_at": None},
        "price": read_price(),
        "network": {}, "performance": {}, "peers": {},
        "release": read_release(), "error": reason,
    }


def cached_snapshot():
    with _SNAP["lock"]:
        value = _SNAP["value"]
        at = _SNAP["at"]
    if value is None:
        return snapshot_stub("warming up")
    if time.monotonic() - at > 15:
        # background sampler stalled; flag rather than serve zeros
        value = dict(value, stale=True)
    return value


# ------------------------------------------------------------------ octranomics
# /octranomics: the 1B cap and the burn outside it, what the bonded stake earns,
# and the fee ladder the node quotes. Everything reads the gear the other pages
# already use (octra_supply, octra_recommendedFee, octra_balance, the epoch
# index, the oracle price history) plus three off-chain reads: CoinGecko's
# all-time extremes, the wOCT bridge on ethereum, and the one-shot consensus
# burn from the archive scanner. All public chain data.
WOCT_TOKEN = "0x4647e1fE715c9e23959022C2416C71867F5a6E80"
ETH_BRIDGE = "0xE7eD69b852fd2a1406080B26A37e8E04e7dA4caE"
OCTRA_VAULT = "oct5MrNfjiXFNRDLwsodn8Zm9hDKNGAYt3eQDCQ52bSpCHq"
# Address.address_from_pubkey (Base64.encode (sha256 "octra:validator_bond:escrow"))
BOND_ESCROW = "octFhATZxdF1DYZLW7WDUbFt1h6dczPyw5ZrgxdxoogYQTw"
ETH_RPCS = ["https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com",
            "https://eth.merkle.io", "https://cloudflare-eth.com", "https://rpc.ankr.com/eth"]
SCAN_RPC = "https://octrascan.io/scanner/rpc"
BURN_TX = "2392669b9a28bffbb8918b6e1ff83832a23899bd44f0ac5a3f885ee2c01a9b7a"   # op01_burn
BURN_RECORDED = {"total": 351548510.984, "count": 1, "source": "recorded", "items": [{
    "hash": BURN_TX, "epoch": 729169, "amount": 351548510.984, "ts": 1777510590.381935,
    "op_type": "op01_burn", "from": "oct7xCozDD9JEsbeVpo5C7HXp2BJbKqfmNUHmDDCCTtWcGb"}]}
ECON_COINGECKO_FILE = Path(os.environ.get("OCTRA_DASH_COINGECKO",
    str(STATE_FILE.with_name("coingecko.json"))))
ECON_CACHE_TTL = 30          # a read-only aggregate; 30 s is plenty

_ETH_KRC = [0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
            0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
            0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
            0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
            0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
            0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008]
_ETH_KROT = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61],
             [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]]
_M64 = (1 << 64) - 1


def _rot64(x, n):
    return ((x << n) | (x >> (64 - n))) & _M64 if n else x


def keccak256(data):
    """Keccak-256 (the pre-NIST padding ethereum uses) for the 4-byte selectors."""
    rate = 136
    buf = bytearray(data) + b"\x01"
    while len(buf) % rate:
        buf += b"\x00"
    buf[-1] ^= 0x80
    A = [[0] * 5 for _ in range(5)]
    for off in range(0, len(buf), rate):
        for i in range(rate // 8):
            A[i % 5][i // 5] ^= int.from_bytes(buf[off + 8 * i:off + 8 * i + 8], "little")
        for rnd in range(24):
            C = [A[x][0] ^ A[x][1] ^ A[x][2] ^ A[x][3] ^ A[x][4] for x in range(5)]
            D = [C[(x - 1) % 5] ^ _rot64(C[(x + 1) % 5], 1) for x in range(5)]
            for x in range(5):
                for y in range(5):
                    A[x][y] ^= D[x]
            B = [[0] * 5 for _ in range(5)]
            for x in range(5):
                for y in range(5):
                    B[y][(2 * x + 3 * y) % 5] = _rot64(A[x][y], _ETH_KROT[x][y])
            for x in range(5):
                for y in range(5):
                    A[x][y] = B[x][y] ^ ((~B[(x + 1) % 5][y]) & B[(x + 2) % 5][y])
            A[0][0] ^= _ETH_KRC[rnd]
    return b"".join(A[i % 5][i // 5].to_bytes(8, "little") for i in range(4))


def _eth_post(url, method, params, timeout=6.0):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers={
        "Content-Type": "application/json", "User-Agent": "octra-dashboard/1"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        out = json.load(resp)
    if "error" in out:
        raise RuntimeError(out["error"].get("message", "eth error"))
    return out["result"]


def _eth_call(url, to, sig, timeout=6.0):
    data = "0x" + keccak256(sig.encode()).hex()[:8]
    return int(_eth_post(url, "eth_call", [{"to": to, "data": data}, "latest"], timeout), 16)


def _econ_cached(key, ttl, fn):
    hit = _cache_get("econ:" + key)
    if hit is not None:
        return hit
    val = fn()
    _cache_put("econ:" + key, val, ttl)
    return val


def build_bridge():
    """wOCT on ethereum plus the OCTRA vault that backs it; read live, cached 2 min."""
    def read():
        out = None
        last = None
        # one deadline for the whole walk, not per call: five RPCs x nine
        # sequential calls x a 6 s timeout was minutes of blocked build
        deadline = time.monotonic() + 20.0
        for url in ETH_RPCS:
            try:
                def left():
                    rem = deadline - time.monotonic()
                    if rem <= 0.5:
                        raise TimeoutError("ethereum read deadline exceeded")
                    return min(6.0, rem)

                out = {
                    "woct_supply": _eth_call(url, WOCT_TOKEN, "totalSupply()", left()) / 1e6,
                    "woct_max": _eth_call(url, WOCT_TOKEN, "MAX_SUPPLY()", left()) / 1e6,
                    "woct_paused": bool(_eth_call(url, WOCT_TOKEN, "paused()", left())),
                    "bridge_paused": bool(_eth_call(url, ETH_BRIDGE, "paused()", left())),
                    "burn_cap_tx": _eth_call(url, ETH_BRIDGE, "burnCapPerTx()", left()) / 1e6,
                    "burn_cap_day": _eth_call(url, ETH_BRIDGE, "burnCapDaily()", left()) / 1e6,
                    "burned_today": _eth_call(url, ETH_BRIDGE, "burnedToday()", left()) / 1e6,
                    "last_burn_day": _eth_call(url, ETH_BRIDGE, "lastBurnDay()", left()),
                    "eth_block": int(_eth_post(url, "eth_blockNumber", [], left()), 16),
                    "eth_source": url.split("//", 1)[1],
                }
                break
            except Exception as exc:                  # noqa: BLE001
                last = exc
        if out is None:
            out = {"eth_error": str(last)}            # the vault read still matters on its own
        bal = rpc("octra_balance", [OCTRA_VAULT], timeout=6.0)
        out["vault_oct"] = float(bal["balance"])
        out["vault"] = OCTRA_VAULT
        out["woct_token"] = WOCT_TOKEN
        out["eth_bridge"] = ETH_BRIDGE
        out["surplus"] = out["vault_oct"] - out.get("woct_supply", 0) if "woct_supply" in out else None
        out["coverage_pct"] = (out["vault_oct"] / out["woct_supply"] * 100) if out.get("woct_supply") else None
        out["updated"] = time.time()
        return out
    return _econ_cached("bridge", 120, read)


def _scan_rpc(method, params, timeout=12.0):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params,
                       "source": "web"}).encode()
    req = urllib.request.Request(SCAN_RPC, data=body, headers={
        "Content-Type": "application/json", "Origin": "https://octrascan.io",
        "Referer": "https://octrascan.io/", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        out = json.load(resp)
    if "error" in out:
        raise RuntimeError(out["error"].get("message", "scan error"))
    return out["result"]


def build_burns():
    """the one-shot consensus burn: amount and epoch straight from the transaction"""
    def read():
        try:
            tx = _scan_rpc("octra_transaction", [BURN_TX])
            if not str(tx.get("op_type", "")).endswith("burn"):
                raise RuntimeError("not a burn tx")
            amt = float(tx["amount"])
            return {"total": amt, "count": 1, "source": "octrascan.io",
                    "items": [{"hash": tx["tx_hash"], "epoch": tx["epoch"], "amount": amt,
                               "ts": tx.get("timestamp"), "op_type": tx.get("op_type"),
                               "from": tx.get("from")}]}
        except Exception:                             # noqa: BLE001
            return BURN_RECORDED
    return _econ_cached("burns", 600, read)


_CG_STATE = {"failed_at": 0.0}


def coingecko_octra():
    """OCT/USD all-time high and low from CoinGecko, refreshed hourly, cached on disk."""
    cached = None
    try:
        cached = json.loads(ECON_COINGECKO_FILE.read_text())
    except Exception:                                 # noqa: BLE001
        pass
    if cached and time.time() - float(cached.get("at") or 0) < 3600:
        return cached
    if time.time() - _CG_STATE["failed_at"] < 300:
        # a failed fetch is remembered for five minutes: this runs inside the
        # economics build, and an 8 s timeout per call was paid on every
        # request while CoinGecko was down
        return cached
    try:
        req = urllib.request.Request(
            "https://api.coingecko.com/api/v3/coins/octra?localization=false&tickers=false"
            "&community_data=false&developer_data=false&sparkline=false",
            headers={"User-Agent": "octra-dashboard/1", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            m = (json.load(resp) or {}).get("market_data") or {}
        row = {"at": time.time(),
               "usd": (m.get("current_price") or {}).get("usd"),
               "ath_usd": (m.get("ath") or {}).get("usd"),
               "ath_at": (m.get("ath_date") or {}).get("usd"),
               "ath_change_pct": (m.get("ath_change_percentage") or {}).get("usd"),
               "atl_usd": (m.get("atl") or {}).get("usd"),
               "atl_at": (m.get("atl_date") or {}).get("usd"),
               "atl_change_pct": (m.get("atl_change_percentage") or {}).get("usd")}
        if row["ath_usd"] and row["atl_usd"]:
            try:
                ECON_COINGECKO_FILE.parent.mkdir(parents=True, exist_ok=True)
                tmp = ECON_COINGECKO_FILE.with_name(ECON_COINGECKO_FILE.name + ".tmp")
                tmp.write_text(json.dumps(row))
                tmp.replace(ECON_COINGECKO_FILE)
            except Exception:                         # noqa: BLE001
                pass
            _CG_STATE["failed_at"] = 0.0
            return row
        _CG_STATE["failed_at"] = time.time()
    except Exception:                                 # noqa: BLE001
        _CG_STATE["failed_at"] = time.time()
    return cached


def _econ_median(vals):
    vals = sorted(v for v in vals if v is not None)
    if not vals:
        return None
    n = len(vals)
    return vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2


_ECON_SAMPLES = []      # (ts, total_supply) over the last half hour
_ECON_LOCK = threading.Lock()


def econ_supply_rate(total):
    """Net drift of total_supply over the last half hour (fallback for the flow split)."""
    now = time.time()
    with _ECON_LOCK:
        _ECON_SAMPLES.append((now, total))
        _ECON_SAMPLES[:] = [x for x in _ECON_SAMPLES if now - x[0] <= 1800]
        if len(_ECON_SAMPLES) < 2:
            return None
        t0, v0 = _ECON_SAMPLES[0]
        span = now - t0
        if span < 300:
            return None
        delta = total - v0
    return {"per_day": delta / span * 86400, "per_min": delta / span * 60,
            "span_s": span, "delta": delta, "samples": len(_ECON_SAMPLES)}


def econ_flow():
    """Split the sampled supply series into issuance steps and fee returns."""
    with _ECON_LOCK:
        rows = list(_ECON_SAMPLES)
    if len(rows) < 3:
        return None
    span = rows[-1][0] - rows[0][0]
    if span < 300:
        return None
    issued = returned = 0.0
    steps, step_at = [], []
    prev_t, prev_v = rows[0]
    for t, v in rows[1:]:
        d = v - prev_v
        if d > 0.05:                                  # a reward window quota landing
            issued += d
            steps.append(d)
            step_at.append(t)
        elif d < 0:
            returned -= d
        prev_t, prev_v = t, v
    if len(steps) < 2:
        return None
    gaps = [step_at[i + 1] - step_at[i] for i in range(len(step_at) - 1)]
    steps.sort(); gaps.sort()
    return {"span_s": span, "samples": len(rows),
            "issued_day": issued / span * 86400,
            "returned_day": returned / span * 86400,
            "net_day": (issued - returned) / span * 86400,
            "step_oct": _econ_median(steps), "step_gap_s": _econ_median(gaps), "steps": len(steps),
            "last_step_at": step_at[-1] if step_at else None}


def econ_sampler():
    """octra_supply every 5 s: issuance lands in reward-window steps, fees drift it down."""
    while True:
        try:
            sup = rpc("octra_supply", timeout=6.0)
            now = time.time()
            total = float(sup.get("total_supply") or 0)
            # a response without a supply figure must not enter the series: a
            # 0 in it reads as the whole supply having been returned in one
            # sample and corrupts the flow/measured block for half an hour
            if total > 0:
                with _ECON_LOCK:
                    _ECON_SAMPLES.append((now, total))
                    _ECON_SAMPLES[:] = [x for x in _ECON_SAMPLES if now - x[0] <= 1800]
        except Exception:                             # noqa: BLE001
            pass
        time.sleep(5)


def _econ_thin(pairs, n=420):
    if len(pairs) <= n:
        return pairs
    step = (len(pairs) - 1) / (n - 1)
    return [pairs[int(round(i * step))] for i in range(n)]


def _epoch_fees_ou(row):
    """Fees paid in one epoch, in OU (1 OCT = 1,000,000 OU), from the reward
    records the epoch index keeps.

    epoch_summaries also reports fees_total and fees_burned, but the slim index
    does not carry them. What it does keep is reward_recipients: the proposer is
    paid 8% of fees_total and the validators 72% (a fifth returns to the
    reserve), and issuance (base_reward) is never paid through those records -
    so fees_total is the recipients' sum divided by the share they got, 0.08
    while only a proposer is paid and 0.80 once validator shares appear."""
    recips = [r for r in (row.get("reward_recipients") or []) if isinstance(r, dict)]
    total = 0.0
    roles = set()
    for rec in recips:
        try:
            total += float(rec.get("amount") or 0)
        except (TypeError, ValueError):
            continue
        roles.add(rec.get("role") or "")
    if total <= 0:
        return 0.0
    share = 0.8 if any(role and role != "proposer" for role in roles) else 0.08
    return total / share


def _paid_fees_window(ids, rows):
    """What the epochs actually paid: fees, transactions and their span.

    Same 256-epoch window as the tx series, so fee per transaction, fees per
    day and tx per day all come from one measurement instead of the tariff
    estimate being compared against a supply drift."""
    fees_ou = 0.0
    txs = 0
    times = []
    seen = 0
    for eid in ids:
        row = rows.get(eid)
        if not isinstance(row, dict):
            continue
        seen += 1
        fees_ou += _epoch_fees_ou(row)
        txs += int(row.get("tx_count") or 0)
        t = row.get("finalized_at")
        if isinstance(t, (int, float)) and t > 0:
            times.append(float(t))
    seconds = (max(times) - min(times)) if len(times) >= 2 else 0.0
    if seen < 2 or seconds <= 0:
        return None
    fees_oct = fees_ou / 1e6
    return {"epochs": seen, "tx": txs, "fees_oct": fees_oct, "seconds": seconds,
            "per_day": fees_oct / seconds * 86400,
            "per_tx": (fees_oct / txs) if txs else None,
            "tx_per_day": txs / seconds * 86400,
            "seconds_per_epoch": seconds / seen}


def build_economics():
    snap = cached_snapshot()
    sup = rpc("octra_supply", timeout=6.0)
    fee = rpc("octra_recommendedFee", timeout=6.0)
    status = snap.get("status") or {}
    head = int(status.get("head_epoch") or 0)
    perf = snap.get("performance") or {}
    rew = snap.get("rewards") or {}
    enroll = snap.get("enrollment") or {}
    vals = (snap.get("validator") or {}).get("validators") or []
    net = snap.get("network") or {}
    price = snap.get("price") or {}

    total_weight_raw = sum(int(v.get("weight") or 0) for v in vals)
    bond_raw = int(enroll.get("bond") or 0)
    bonded_seconds = perf.get("bonded_seconds") or 0
    own_total = rew.get("total") or 0

    share = (bond_raw / total_weight_raw) if total_weight_raw else 0
    net_per_s = (own_total / bonded_seconds / share) if (bonded_seconds and share) else None
    year_s = 365 * 86400
    total_bonded_oct = total_weight_raw / 1e6
    circ = float(sup.get("circulating_supply") or 0)

    # the transaction and fee series come from the epoch index the other pages
    # already maintain
    with EPOCHS.lock:
        ids = sorted(EPOCHS.rows)[-256:]
        rows_sel = {eid: EPOCHS.rows.get(eid) for eid in ids}
        tx = [[eid, (rows_sel[eid] or {}).get("tx_count") or 0, (rows_sel[eid] or {}).get("finalized_at")]
              for eid in ids]
    paid = _paid_fees_window(ids, rows_sel)

    price_rows = _econ_thin([[p[0], p[1]] for p in _load_price_history()])

    # epochs a day is the mean epoch length of the measured window (256 epochs,
    # about 16 min). The 24-epoch median gap reads ~30% short because a third of
    # the gaps are long, which overstated every per-day figure built on it.
    cad = net.get("recent_cadence_seconds")
    mean_epoch = paid.get("seconds_per_epoch") if paid else None
    epochs_day = (86400 / mean_epoch) if mean_epoch else ((86400 / cad) if cad else None)
    med_tx = _econ_median([r[1] for r in tx])
    rec_oct = float(fee.get("recommended") or 0) / 1e6
    fee_day = (med_tx * epochs_day * rec_oct) if (med_tx is not None and epochs_day) else None

    escrow_oct = None
    try:
        escrow_oct = float(rpc("octra_balance", [BOND_ESCROW], timeout=6.0)["balance"])
    except Exception:                                 # noqa: BLE001
        pass

    # network-wide yield: the measured reward quota plus the four fifths of fees
    # that are rewarded. Fees come from what the epochs paid (the proposer's
    # share of fees_total); the supply drift the flow measures is the fallback,
    # and the tariff estimate the last resort.
    fl = econ_flow()
    issued_day = fl["issued_day"] if fl else (net_per_s * 86400 if net_per_s is not None else None)
    if paid and paid["per_day"] > 0:
        fees_day = paid["per_day"]
    elif fl and fl["returned_day"] > 0:
        fees_day = fl["returned_day"] * 5
    else:
        fees_day = fee_day
    rewarded_day = (issued_day + 0.8 * fees_day) if (issued_day is not None and fees_day is not None) else issued_day
    annual = rewarded_day * year_s / 86400 if rewarded_day is not None else None
    net_day = fl["net_day"] if fl else (net_per_s * 86400 if net_per_s is not None else None)
    total_supply = float(sup.get("total_supply") or 0)

    return {
        "now": time.time(), "head": head,
        "supply": {
            "total": total_supply,
            "circulating": circ,
            "encrypted": float(sup.get("encrypted_supply") or 0),
            "max": float(sup.get("max_supply") or 0),
            "remaining": float(sup.get("supply_remaining") or 0),
            "retired": float(sup.get("retired_supply") or 0),
        },
        "price": {"usd": price.get("usd"), "change_24h": price.get("change_24h"),
                  "updated_at": price.get("updated_at"), "quote_epoch": price.get("quote_epoch"),
                  "status": price.get("status")},
        "ath": coingecko_octra(),
        "price_series": price_rows,
        "stake": {"bonded_oct": total_bonded_oct, "validators": len(vals), "escrow_oct": escrow_oct},
        "bonds": sorted((int(v.get("weight") or 0) / 1e6 for v in vals), reverse=True),
        "net": {"per_day_oct": issued_day,
                "rewarded_day": rewarded_day,
                "fees_rewarded_day": 0.8 * fees_day if fees_day is not None else None,
                "apr_pct": (annual / total_bonded_oct * 100) if (annual and total_bonded_oct) else None,
                "annual_oct": annual,
                "inflation_pct": (net_day * year_s / 86400 / circ * 100) if (net_day is not None and circ) else None},
        "fees": {"minimum": float(fee.get("minimum") or 0) / 1e6,
                 "paid_per_day": paid["per_day"] if paid else None,
                 "paid_per_tx": paid["per_tx"] if paid else None,
                 "paid_window": ({"epochs": paid["epochs"], "tx": paid["tx"],
                                  "fees_oct": paid["fees_oct"], "seconds": paid["seconds"],
                                  "tx_per_day": paid["tx_per_day"]} if paid else None),
                 "recommended": rec_oct,
                 "fast": float(fee.get("fast") or 0) / 1e6,
                 "base": float(fee.get("base_fee") or 0) / 1e6,
                 "limit": float(fee.get("limit") or 0) / 1e6,
                 "surcharge": fee.get("surcharge"),
                 "parent_epoch": fee.get("parent_epoch")},
        "tx": tx, "tx_median": med_tx, "cadence": cad, "epochs_day": epochs_day,
        "fee_day_oct": fee_day,
        "bridge": build_bridge(),
        "burns": build_burns(),
        "measured": econ_supply_rate(total_supply),
        "flow": fl,
        "ep_span": ([tx[0][0], tx[-1][0]] if tx else None),
    }


_ECONP = {"value": None, "at": 0.0, "lock": threading.Lock()}


def cached_economics():
    """The payload the background sampler built; never built in a request.

    build_economics() does network I/O (octrascan, CoinGecko, Ethereum RPCs)
    and used to run on a request thread with no lock: two visitors arriving on
    a cold cache ran two full builds at once, and a failure surfaced as a 500
    while the other pages answered 200 with an error body."""
    with _ECONP["lock"]:
        value = _ECONP["value"]
        at = _ECONP["at"]
    if value is None:
        return {"error": UNAVAILABLE_MSG, "online": False}
    if time.monotonic() - at > 90:
        value = dict(value, stale=True)
    return value


def econ_payload_sampler():
    while True:
        try:
            payload = build_economics()
            with _ECONP["lock"]:
                _ECONP["value"] = payload
                _ECONP["at"] = time.monotonic()
        except Exception:  # noqa: BLE001
            pass
        time.sleep(10)


# ------------------------------------------------------------- circle viewer
# /circle-viewer opens any public Octra circle in the dashboard. The page is
# read from the chain over JSON-RPC, its subresources are inlined, and it is
# materialised the way the wallet client materialises a public circle (CSP, the
# bridge prelude, every inline script as a data: URI) so it can run inside a
# sandboxed iframe. A sealed circle needs the wallet client's read passphrase,
# which never reaches the dashboard, so those are listed but not rendered.
CIRCLE_ID_RE = re.compile(r"^oct[1-9A-HJ-NP-Za-km-z]{44}$")
CIRCLE_DEFAULT_ID = os.environ.get("OCTRA_DASH_CIRCLE", "octFeRkK396Xs7uYeimz7ueJCUXUwsLKXCZJm3JcSMMVpgX")
CIRCLE_DEFAULT_PATH = "/index.html"
CIRCLE_VIEW_TTL = 30.0
CIRCLE_PRELUDE = WEB / "static" / "circle_public_prelude.js"
CIRCLE_MAX_BYTES = 4 * 1024 * 1024      # one asset
CIRCLE_MAX_SUBRESOURCES = 64
CIRCLE_CSP = ("default-src 'none'; script-src data:; style-src 'unsafe-inline'; img-src data:; "
              "font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; "
              "child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; "
              "form-action 'none'; manifest-src 'none'")


class CircleLookupError(Exception):
    def __init__(self, message, status=404):
        super().__init__(message)
        self.status = status


def circle_rpc(method, params, timeout=8.0):
    """One JSON-RPC call, local node first; the error text is the node's own
    (its `data` half says "circle not found" / "circle asset not found")."""
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    targets = [RPC_URL] + ([PUBLIC_RPC_FALLBACK] if PUBLIC_RPC_FALLBACK else [])
    trouble = "no rpc configured"
    for url in targets:
        try:
            status, raw = _http_post(url, payload, timeout)
        except Exception as exc:  # noqa: BLE001
            trouble = str(exc)
            continue
        if status != 200:
            trouble = "rpc http %d" % status
            continue
        try:
            body = json.loads(raw.decode("utf-8", "replace"))
        except Exception:  # noqa: BLE001
            trouble = "rpc body unreadable"
            continue
        err = body.get("error")
        if err:
            trouble = (err.get("data") or err.get("message") or "rpc error") if isinstance(err, dict) else str(err)
            if "not found" in trouble:
                raise CircleLookupError(trouble)
            continue
        return body.get("result")
    raise CircleLookupError(trouble, 502)


def normalise_circle_path(raw):
    path = (raw or "").strip()
    if not path:
        return CIRCLE_DEFAULT_PATH
    if not path.startswith("/"):
        path = "/" + path
    parts = [p for p in path.split("/") if p and p != "."]
    if any(p == ".." for p in parts) or len(path) > 1024 or any(ord(c) < 32 for c in path):
        return None
    return "/" + "/".join(parts) if parts else CIRCLE_DEFAULT_PATH


def _resolve_asset_path(base_path, spec):
    """A relative reference inside a circle page, resolved to a circle path."""
    spec = spec.split("#", 1)[0].split("?", 1)[0].strip()
    if not spec or spec.startswith(("data:", "blob:", "http:", "https:", "//", "javascript:", "mailto:")):
        return None
    if spec.startswith("/"):
        joined = spec
    else:
        joined = posixpath.normpath(posixpath.join(posixpath.dirname(base_path), spec))
    return normalise_circle_path(joined)


class CirclePage:
    """Reads a circle's assets once each and inlines the page's subresources."""

    def __init__(self, circle_id):
        self.circle_id = circle_id
        self.fetched = {}
        self.inlined = 0
        self.bytes = 0

    def asset(self, path):
        if path in self.fetched:
            return self.fetched[path]
        asset = circle_rpc("circle_asset", [self.circle_id, path])
        raw = base64.b64decode(asset["body_b64"])
        if len(raw) > CIRCLE_MAX_BYTES:
            raise CircleLookupError("asset too large: " + path, 413)
        if hashlib.sha256(raw).hexdigest() != asset.get("blob_hash"):
            raise CircleLookupError("asset hash mismatch: " + path, 502)
        self.fetched[path] = (asset.get("content_type", ""), raw)
        return self.fetched[path]

    def take(self, path):
        """Fetch a subresource, honouring the count and byte budgets."""
        if path in self.fetched:
            return self.fetched[path]
        if self.inlined >= CIRCLE_MAX_SUBRESOURCES or self.bytes > 8 * 1024 * 1024:
            return None
        try:
            content_type, raw = self.asset(path)
        except Exception:  # noqa: BLE001 - a missing subresource must not sink the page
            return None
        self.inlined += 1
        self.bytes += len(raw)
        return content_type, raw

    def css(self, text, base_path):
        def swap(match):
            spec = match.group(2).strip()
            path = _resolve_asset_path(base_path, spec)
            if path is None:
                return match.group(0)
            got = self.take(path)
            if got is None:
                return 'url("data:,")'
            content_type, raw = got
            return 'url("data:%s;base64,%s")' % (content_type or "application/octet-stream",
                                                 base64.b64encode(raw).decode())
        return CIRCLE_CSS_URL_RE.sub(swap, text)

    def page(self, html_text, base_path):
        html_text = CIRCLE_STYLE_RE.sub(
            lambda m: m.group(1) + self.css(m.group(2), base_path) + m.group(3), html_text)

        def link(match):
            tag = match.group(0)
            rel = (re.search(r'\brel\s*=\s*["\']([^"\']*)["\']', tag, re.I) or [None, ""])[1].lower()
            href = re.search(r'\bhref\s*=\s*["\']([^"\']+)["\']', tag, re.I)
            if "stylesheet" not in rel or not href:
                return tag
            path = _resolve_asset_path(base_path, href.group(1))
            if path is None:
                return tag
            got = self.take(path)
            if got is None:
                return ""
            text = got[1].decode("utf-8", "replace")
            return "<style>" + self.css(text, path) + "</style>"

        html_text = CIRCLE_LINK_RE.sub(link, html_text)

        def script_src(match):
            spec = match.group(3)
            path = _resolve_asset_path(base_path, spec)
            if path is None:
                return match.group(0)
            got = self.take(path)
            if got is None:
                return ""
            body = got[1].decode("utf-8", "replace")
            if "</script" in body.lower():
                return ('<script src="data:application/javascript;base64,'
                        + base64.b64encode(body.encode()).decode() + '"></script>')
            return "<script>" + body + "</script>"

        html_text = CIRCLE_SCRIPT_SRC_RE.sub(script_src, html_text)

        def src_attr(match):
            spec = match.group(3)
            path = _resolve_asset_path(base_path, spec)
            if path is None:
                return match.group(0)
            got = self.take(path)
            if got is None:
                return match.group(1) + ' src=""'
            content_type, raw = got
            return (match.group(1) + ' src="data:%s;base64,%s"'
                    % (content_type or "application/octet-stream", base64.b64encode(raw).decode()))

        return CIRCLE_SRC_ATTR_RE.sub(src_attr, html_text)


def materialise_circle_page(html_text, circle_id, path):
    """circles.js materializePublicHtml: inline scripts become data: URIs (the
    sandbox CSP grants scripts only from data:), then the bridge prelude and
    the CSP meta are prepended to <head>."""
    def to_uri(match):
        attrs = match.group(1) or ""
        if "src=" in attrs:
            return match.group(0)
        body = match.group(2)
        if not body.strip():
            return match.group(0)
        return ('<script' + attrs + ' src="data:application/javascript;base64,'
                + base64.b64encode(body.encode()).decode() + '"></script>')
    out, count = CIRCLE_SCRIPT_RE.subn(to_uri, html_text)
    if count == 0:
        raise CircleLookupError("the page carries no inline script to run", 422)
    prelude = CIRCLE_PRELUDE.read_text()
    context = json.dumps({"circle_id": circle_id, "path": path,
                          "uri": "oct://" + circle_id + path}).replace('"', "&quot;")
    bridge_token = os.urandom(16).hex()
    inject = ('<meta http-equiv="Content-Security-Policy" content="' + CIRCLE_CSP + '">\n'
              '<script id="octra-circle-public-prelude" data-octra-bridge-token="'
              + bridge_token + '" data-octra-context="' + context
              + '" src="data:application/javascript;base64,'
              + base64.b64encode(prelude.encode()).decode() + '"></script>\n')
    if "<head>" not in out:
        return inject + out, bridge_token
    return out.replace("<head>", "<head>\n" + inject, 1), bridge_token


def build_circle_view(circle_id, path):
    if not CIRCLE_ID_RE.match(circle_id):
        raise CircleLookupError("not a circle id", 400)
    norm = normalise_circle_path(path)
    if norm is None:
        raise CircleLookupError("invalid asset path", 400)
    path = norm
    info = circle_rpc("circle_info", [circle_id])
    if not isinstance(info, dict) or not info:
        raise CircleLookupError("circle not found")
    view = {
        "circle_id": circle_id,
        "path": path,
        "uri": "oct://" + circle_id + path,
        "privacy_class": info.get("privacy_class", ""),
        "resource_mode": info.get("resource_mode", ""),
        "runtime": info.get("runtime", ""),
        "browser_mode": info.get("browser_mode", ""),
        "version": info.get("version", ""),
        "owner": info.get("owner", ""),
        "assets_root": info.get("assets_root", ""),
        "content_type": "",
        "size_bytes": 0,
        "blob_hash": "",
        "srcdoc": None,
        "note": "",
        "checked_at": int(time.time()),
    }
    if info.get("resource_mode") != "public_resources":
        view["note"] = ("sealed circle: the wallet client decrypts this page with its read "
                        "passphrase, which the dashboard does not hold")
        return view
    reader = CirclePage(circle_id)
    content_type, raw = reader.asset(path)
    view["content_type"] = content_type
    view["size_bytes"] = len(raw)
    view["blob_hash"] = hashlib.sha256(raw).hexdigest()
    if not view["content_type"].startswith("text/html"):
        view["note"] = "this asset is not an html page (" + (view["content_type"] or "unknown type") + ")"
        return view
    page = reader.page(raw.decode("utf-8", "replace"), path)
    view["srcdoc"], view["bridge_token"] = materialise_circle_page(page, circle_id, path)
    view["subresources"] = reader.inlined
    return view


CIRCLE_METHOD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
# the node runs one program view at a time and answers "Program view busy"
# (-32005) to anything that overlaps, so calls queue here and a busy answer
# from somewhere else is retried a few times before it reaches the page
CIRCLE_VIEW_LOCK = threading.Lock()


def circle_program_view(circle_id, method, params):
    """octra_circleView with an empty caller: the node's own read-only call.
    This is what a public circle's bridge asks for as program.view."""
    if not CIRCLE_ID_RE.match(circle_id):
        raise CircleLookupError("not a circle id", 400)
    if not CIRCLE_METHOD_RE.match(method or ""):
        raise CircleLookupError("invalid program method", 400)
    if not isinstance(params, list) or len(params) > 64:
        raise CircleLookupError("program params must be a JSON array", 400)
    key = "circle:call:%s:%s:%s" % (circle_id, method, json.dumps(params, sort_keys=True))
    hit = _cache_get(key)
    if hit is not None:
        return hit
    result = None
    for attempt in range(8):
        with CIRCLE_VIEW_LOCK:
            try:
                result = circle_rpc("octra_circleView", [circle_id, method, params, "", False],
                                    timeout=30.0)
                break
            except CircleLookupError as exc:
                message = str(exc)
                if "busy" not in message.lower() or attempt == 7:
                    raise CircleLookupError(message, 400 if "busy" not in message.lower() else 503) from exc
        time.sleep(0.2 * (attempt + 1))
    _cache_put(key, result, 10.0)
    return result


def circle_program_info(circle_id):
    if not CIRCLE_ID_RE.match(circle_id):
        raise CircleLookupError("not a circle id", 400)
    key = "circle:info:" + circle_id
    hit = _cache_get(key)
    if hit is not None:
        return hit
    try:
        result = circle_rpc("octra_circleProgramInfo", [circle_id], timeout=15.0)
    except CircleLookupError as exc:
        raise CircleLookupError(str(exc), 400) from exc
    _cache_put(key, result, 30.0)
    return result


def circle_asset_payload(circle_id, path):
    """The shape the wallet client's /api/circle/asset returns, so a circle page
    asking its bridge for circle.asset gets what it expects."""
    if not CIRCLE_ID_RE.match(circle_id):
        raise CircleLookupError("not a circle id", 400)
    norm = normalise_circle_path(path)
    if norm is None:
        raise CircleLookupError("invalid asset path", 400)
    key = "circle:asset:%s:%s" % (circle_id, norm)
    hit = _cache_get(key)
    if hit is not None:
        return hit
    try:
        asset = circle_rpc("circle_asset", [circle_id, norm], timeout=15.0)
    except CircleLookupError as exc:
        raise exc
    raw = base64.b64decode(asset["body_b64"])
    if len(raw) > CIRCLE_MAX_BYTES:
        raise CircleLookupError("asset too large: " + norm, 413)
    if hashlib.sha256(raw).hexdigest() != asset.get("blob_hash"):
        raise CircleLookupError("asset hash mismatch: " + norm, 502)
    payload = {
        "circle_id": circle_id,
        "asset_path": norm,
        "content_type": asset.get("content_type", ""),
        "encoding": asset.get("encoding", "identity"),
        "size_bytes": str(len(raw)),
        "blob_hash": asset.get("blob_hash", ""),
        "body_b64": asset["body_b64"],
    }
    _cache_put(key, payload, 30.0)
    return payload


def cached_circle_view(circle_id, path):
    key = "circle:view:%s:%s" % (circle_id, path)
    hit = _cache_get(key)
    if hit is not None:
        return hit
    payload = build_circle_view(circle_id, path)
    _cache_put(key, payload, CIRCLE_VIEW_TTL)
    return payload


CIRCLE_STYLE_RE = re.compile(r"(<style\b[^>]*>)(.*?)(</style\s*>)", re.I | re.S)
CIRCLE_LINK_RE = re.compile(r"<link\b[^>]*>", re.I)
CIRCLE_SCRIPT_SRC_RE = re.compile(
    r'<script\b([^>]*?)\ssrc\s*=\s*(["\'])([^"\']+)\2([^>]*)>\s*</script\s*>', re.I | re.S)
CIRCLE_SCRIPT_RE = re.compile(r'<script(\s[^>]*)?>(.*?)</script\s*>', re.I | re.S)
CIRCLE_SRC_ATTR_RE = re.compile(
    r'(<(?!script\b)(?!link\b)[a-zA-Z][\w:-]*\b[^>]*?)\ssrc\s*=\s*(["\'])([^"\']+)\2', re.I)
CIRCLE_CSS_URL_RE = re.compile(r'url\(\s*(["\']?)([^"\')]+)\1\s*\)', re.I)


# ------------------------------------------------------------------------ server
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/svg+xml",
    ".json": "application/json",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "octra-dashboard/1.0"
    # HTTP/1.1 so a browser reuses one connection for a page and its assets,
    # and a per-connection timeout so an idle keep-alive socket does not hold
    # a thread open for ever (each idle client used to pin a thread until it
    # closed the socket itself)
    protocol_version = "HTTP/1.1"
    timeout = 15

    def log_message(self, fmt, *args):  # quiet
        pass

    def _send(self, code, body=b"", ctype="application/json", extra=None, cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        query = urllib.parse.urlsplit(self.path).query
        if path == "/api/snapshot":
            try:
                body = json.dumps(cached_snapshot(), separators=(",", ":")).encode()
            except Exception:  # noqa: BLE001
                self._send(500, json.dumps({"error": "internal error"}).encode())
                return
            self._send(200, body, "application/json")
            return
        if path in ("/api/performance", "/api/efficiency"):
            try:
                body = json.dumps(cached_performance(), separators=(",", ":")).encode()
            except Exception:  # noqa: BLE001
                self._send(500, json.dumps({"error": "internal error"}).encode())
                return
            self._send(200, body, "application/json")
            return
        if path == "/rpc":
            # The node RPC is private; only the curated /api/snapshot is public.
            self._send(404, b"not found", "text/plain")
            return
        if path == "/api/economics":
            try:
                body = json.dumps(cached_economics(), separators=(",", ":")).encode()
            except Exception:  # noqa: BLE001
                self._send(500, json.dumps({"error": "internal error"}).encode())
                return
            self._send(200, body, "application/json")
            return
        if path in ("/api/decentralization",):
            try:
                body = json.dumps(cached_decentralization(), separators=(",", ":")).encode()
            except Exception:  # noqa: BLE001
                self._send(500, json.dumps({"error": "internal error"}).encode())
                return
            self._send(200, body, "application/json")
            return
        if path in ("/decentralization", "/decentralization/", "/decentralization.html"):
            target = WEB / "decentralization.html"
            if not target.is_file():
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, target.read_bytes(), MIME[".html"], cache="no-cache")
            return
        if path in ("/api/circle", "/api/circle-mirror"):
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            circle_id = (query.get("circle_id") or query.get("circle") or [CIRCLE_DEFAULT_ID])[0].strip()
            asset_path = (query.get("path") or [CIRCLE_DEFAULT_PATH])[0]
            try:
                payload = cached_circle_view(circle_id, normalise_circle_path(asset_path) or asset_path)
            except CircleLookupError as exc:
                self._send(exc.status, json.dumps({"error": str(exc)}).encode(), "application/json")
                return
            except Exception:  # noqa: BLE001
                self._send(502, json.dumps({"error": "circle unavailable"}).encode(), "application/json")
                return
            self._send(200, json.dumps(payload, separators=(",", ":")).encode(), "application/json")
            return
        if path in ("/api/circle/view", "/api/circle/info", "/api/circle/asset"):
            # the read-only half of the wallet client's circle bridge: a framed
            # circle page asks for these through its parent instead of a wallet
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            circle_id = (query.get("circle_id") or [""])[0].strip()
            try:
                if path == "/api/circle/view":
                    method = (query.get("method") or [""])[0]
                    try:
                        params = json.loads((query.get("params") or ["[]"])[0])
                    except Exception:  # noqa: BLE001
                        raise CircleLookupError("program params must be JSON", 400)
                    payload = circle_program_view(circle_id, method, params)
                elif path == "/api/circle/info":
                    payload = circle_program_info(circle_id)
                else:
                    payload = circle_asset_payload(circle_id, (query.get("path") or [""])[0])
            except CircleLookupError as exc:
                self._send(exc.status, json.dumps({"error": str(exc)}).encode(), "application/json")
                return
            except Exception:  # noqa: BLE001
                self._send(502, json.dumps({"error": "circle unavailable"}).encode(), "application/json")
                return
            self._send(200, json.dumps(payload, separators=(",", ":")).encode(), "application/json")
            return
        if path in ("/circle-viewer", "/circle-viewer/", "/circle-viewer.html"):
            target = WEB / "circle-viewer.html"
            if not target.is_file():
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, target.read_bytes(), MIME[".html"], cache="no-cache")
            return
        if path in ("/circle-octrifier", "/circle-octrifier/", "/circle-octrifier.html"):
            # the mirror that shipped first; the viewer opens the same circle
            self.send_response(302)
            self.send_header("Location", "/circle-viewer")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/octrifier", "/octrifier/", "/octrifier.html"):
            target = WEB / "octrifier.html"
            if not target.is_file():
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, target.read_bytes(), MIME[".html"], cache="no-cache")
            return
        if path in ("/octranomics", "/octranomics/", "/octranomics.html"):
            target = WEB / "octranomics.html"
            if not target.is_file():
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, target.read_bytes(), MIME[".html"], cache="no-cache")
            return
        if path in ("/economics", "/economics/", "/economics.html"):
            # the page shipped as /octranomics; keep the working URL alive
            self.send_response(302)
            self.send_header("Location", "/octranomics")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/performance", "/performance/", "/performance.html"):
            target = WEB / "performance.html"
            if not target.is_file():
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, target.read_bytes(), MIME[".html"], cache="no-cache")
            return
        if path in ("/validator", "/validator/", "/validator.html"):
            # old URL: redirect to the renamed page
            self.send_response(302)
            self.send_header("Location", "/performance")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/", "/index.html") or path == "":
            path = "/index.html"
        rel = path.lstrip("/")
        if ".." in rel or "\\" in rel or rel.startswith("/"):
            self._send(403, b"forbidden", "text/plain")
            return
        target = (WEB / rel).resolve()
        try:
            target.relative_to(WEB.resolve())
        except ValueError:
            self._send(403, b"forbidden", "text/plain")
            return
        if not target.is_file():
            if path == "/favicon.ico":
                target = WEB / "static" / "logo.svg"
            else:
                self._send(404, b"not found", "text/plain")
                return
        try:
            data = target.read_bytes()
        except Exception:  # noqa: BLE001
            self._send(404, b"not found", "text/plain")
            return
        ctype = MIME.get(target.suffix, "application/octet-stream")
        # static assets are referenced with a ?v=N cache-buster: a versioned
        # URL is immutable (it changes when the file does), an unversioned one
        # may be kept a few minutes. Pages themselves revalidate.
        if target.suffix == ".html":
            cache = "no-cache"
        elif re.search(r"(^|&)v=", query):
            cache = "public, max-age=31536000, immutable"
        else:
            cache = "public, max-age=300"
        self._send(200, data, ctype, cache=cache)

    do_HEAD = do_GET

    def do_POST(self):
        # No write/passthrough endpoints are exposed publicly.
        self._send(405, b'{"error":"method not allowed"}', "application/json")


def main():
    try:
        filled = backfill_tx_counts()
        if filled:
            print("backfilled tx_count for %d epoch rows" % filled, flush=True)
    except Exception as exc:  # noqa: BLE001
        print("tx_count backfill failed: %s" % exc, flush=True)
    threading.Thread(target=cpu_sampler, daemon=True).start()
    threading.Thread(target=price_sampler, daemon=True).start()
    threading.Thread(target=epoch_sampler, daemon=True).start()
    threading.Thread(target=snapshot_sampler, daemon=True).start()
    threading.Thread(target=rank_sampler, daemon=True).start()
    threading.Thread(target=econ_sampler, daemon=True).start()
    threading.Thread(target=econ_payload_sampler, daemon=True).start()
    server = ThreadingHTTPServer((HOST_BIND, HOST_PORT), Handler)
    server.daemon_threads = True

    def _stop(signum, _frame):
        # flush the epoch index so the next start does not re-scan the chain
        EPOCHS.save(force=True)
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    print("octra-dashboard listening on %s:%d" % (HOST_BIND, HOST_PORT), flush=True)
    try:
        server.serve_forever()
    finally:
        EPOCHS.save(force=True)


if __name__ == "__main__":
    main()
