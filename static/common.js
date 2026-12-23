// Helpers shared by all three pages (index, performance, decentralization).
//
// Each page used to define its own copy of these: they were byte-identical for
// usdPrice, and carried small drifts for the clock, the build stamp and the
// number formatters (the index page's `octCompact` and the other two pages'
// `octShort` were the same function under two names). Every drift had to be
// found twice, so they live here once.

// one refresh cadence for all three pages; the footer prints this same value so
// the label can never drift from what the poller actually does
const REFRESH_MS = 4000;

const elements = new Map();
const $ = id => {
  let element = elements.get(id);
  if (!element) {
    element = document.getElementById(id);
    if (element) elements.set(id, element);
  }
  return element;
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => (
  {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const fmt = (n, d = 2) => Number.isFinite(Number(n))
  ? Number(n).toLocaleString('en-US', {minimumFractionDigits: d, maximumFractionDigits: d})
  : '—';

// Large OCT amounts read as 5.40M rather than 5,405,000.0: the API already
// reports OCT, so only the display magnitude changes here. Exact figures stay
// in the hint line / tooltip. The unit is nbsp-joined so it never wraps alone.
function octShort(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '\u2014';
  const unit = '\u00a0OCT';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B' + unit;
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M' + unit;
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K' + unit;
  // under 1,000: whole numbers lose the noisy trailing decimals, a real
  // fraction keeps two (this is the index page's old fixedAuto behaviour)
  return (Math.abs(n - Math.round(n)) < 0.005 ? fmt(Math.round(n), 0) : fmt(n, 2)) + unit;
}
const octCompact = octShort;

function usdPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '$—';
  const digits = number < 0.1 ? 5 : number < 1 ? 4 : 2;
  return `$${new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(number)}`;
}

function renderPrice(price) {
  if (!price) return;
  const change = Number(price.change_24h);
  $('oct-price').textContent = usdPrice(price.usd);
  $('price-change').textContent = Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${fmt(change)}%` : '—';
  $('price-change').className = Number.isFinite(change) ? (change >= 0 ? 'positive' : 'negative') : '';
  if (price.updated_at) $('oct-price').title = `Updated ${new Date(Number(price.updated_at) * 1000).toLocaleTimeString([], { hour12: false })}`;
}

// The two secondary pages poll the whole snapshot only for the ticker (every
// 30 s, so the price cannot lag the main dashboard by much); the index page
// already refetches the snapshot every 4 s and calls renderPrice directly.
async function refreshPrice() {
  try {
    const res = await fetch('/api/snapshot', {cache: 'no-store'});
    if (!res.ok) return;
    renderPrice((await res.json()).price);
  } catch (e) { /* ticker is decorative; leave the last value */ }
}

function startPriceTicker() {
  refreshPrice();
  setInterval(refreshPrice, 30000);
}

// Footer build stamp — the same three facts the node dashboard prints, so all
// three pages end with one identical source line.
function renderRelease(release, networkVersion) {
  if (release) {
    if (release.repo && $('release-repo')) $('release-repo').textContent = release.repo;
    if (release.repo_url && $('release-repo')) $('release-repo').href = release.repo_url;
    if (release.branch && $('release-branch')) $('release-branch').textContent = release.branch;
    if ($('release-commit')) $('release-commit').textContent = release.commit ? release.commit.slice(0, 12) : '—';
    const at = $('release-commit-at');
    if (at) {
      if (release.commit_at) {
        const when = new Date(release.commit_at);
        if (!Number.isNaN(when.getTime())) {
          at.dateTime = release.commit_at;
          at.textContent = when.toISOString().slice(0, 16).replace('T', ' ') + ' utc';
        }
      } else {
        at.textContent = '—';
      }
    }
  }
  const nv = $('net-version');
  if (nv) {
    const version = networkVersion ? String(networkVersion) : '';
    nv.textContent = version ? 'network ' + version : '';
    nv.title = version ? 'the chain network version this node reports (' + version + ')' : '';
    nv.hidden = !version;
  }
}

function tick() {
  if (document.hidden) return;
  // the clock is split so phones can drop the seconds and the UTC suffix and
  // keep the status box narrow; the full time is in the title
  const iso = new Date().toISOString();
  const hm = $('clock-hm'), sec = $('clock-sec');
  if (hm) {
    hm.textContent = iso.slice(11, 16);
    if (sec) sec.textContent = iso.slice(16, 19) + ' UTC';
    const clock = $('clock');
    if (clock) clock.title = 'current UTC time \u00b7 ' + iso.slice(11, 19);
  } else if ($('clock')) {
    $('clock').textContent = iso.slice(11, 19) + ' UTC';
  }
}
tick(); setInterval(tick, 1000);

// Hamburger menu for the page links (added to every page's header). The links
// used to be a horizontal strip in the bar, which is why the header grew a
// second row on tablets; now the button opens the same three links in a panel
// under it. Closed by default, and closed again by Escape or a click anywhere
// else so it cannot be left open over the page.
(function menuToggle() {
  const button = document.getElementById('menu-toggle');
  const nav = document.getElementById('top-nav');
  if (!button || !nav) return;
  const setOpen = open => {
    nav.hidden = !open;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  button.addEventListener('click', event => {
    event.stopPropagation();
    setOpen(nav.hidden);
  });
  document.addEventListener('click', event => {
    if (nav.hidden) return;
    if (button.contains(event.target) || nav.contains(event.target)) return;
    setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !nav.hidden) {
      setOpen(false);
      button.focus();
    }
  });
})();

// Which RPC the numbers came from: this node's own, or the public fallback.
function renderSourceBadge(source, localTitle) {
  const sb = $('srcbadge');
  if (!sb) return;
  const local = source !== 'public';
  sb.textContent = local ? 'local node' : 'public RPC';
  sb.title = local
    ? (localTitle || "reading this node's local Octra RPC")
    : 'the local node did not answer, so the numbers come from the public RPC fallback';
  sb.hidden = false;
}

// The connection pill + dot. The index page has a three-way state (live /
// degraded / offline); the two secondary pages only ever see live-or-stale.
function renderConnection(elementId, dotId, state) {
  const label = state === 'live' ? 'LIVE' : state === 'degraded' ? 'DEGRADED' : 'OFFLINE';
  const dotClass = state === 'live' ? 'online' : 'offline';
  const el = $(elementId);
  if (el) el.textContent = label;
  const dot = $(dotId);
  if (dot) dot.className = 'live-dot ' + dotClass;
}
