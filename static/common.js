// Helpers shared by all four pages (index, performance, decentralization,
// octrifier).
//
// Each page used to define its own copy of these: they were byte-identical for
// usdPrice, and carried small drifts for the clock, the build stamp and the
// number formatters (the index page's `octCompact` and the other two pages'
// `octShort` were the same function under two names). Every drift had to be
// found twice, so they live here once.

// one refresh cadence for the three data pages; the footer prints this same
// value so the label can never drift from what the poller actually does. The
// ticker polls on its own 30 s cadence (startPriceTicker / startSnapshotTicker).
const REFRESH_MS = 6000;
// the ticker (price, connection, source badge) runs on its own slower cadence,
// and the footer names both so the printed number cannot drift from the poller
const PRICE_TICKER_MS = 30000;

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

// ---- value formatting shared by every page ------------------------------
// One rule per quantity, so the same figure cannot print two ways on two
// pages. Pages call these instead of rolling their own toFixed/toLocaleString.

// counts, epochs, ranks: grouped whole numbers. fmt() already groups and pads
// to exactly the digits asked for, so 0 decimals is the house integer.
const fmtInt = value => fmt(value, 0);

// percentages: `dp` is the house precision for the kind (shares 1, ratios and
// rates 2, memory/disk/cpu 0). null/undefined is a placeholder, not a zero.
function pct(value, dp = 1) {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return '\u2014';
  return fmt(n, dp) + '%';
}

// signed deltas (price change, rank movement) use U+2212 for minus, so a
// negative never reads as a hyphen inside a sentence.
function signed(value, dp = 1, suffix = '') {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return '\u2014';
  const body = fmt(Math.abs(n), dp);
  if (Number(body.replace(/,/g, '')) === 0) return body + suffix;
  return (n > 0 ? '+' : '\u2212') + body + suffix;
}

// USD amounts that are too big for a tile: the same compact scale as octShort
// (no space before the suffix, so "$11.31M" matches "6.41M OCT").
function moneyCompact(value) {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return '$\u2014';
  const abs = Math.abs(n);
  if (abs >= 1e9) return '$' + fmt(n / 1e9, 2) + 'B';
  if (abs >= 1e6) return '$' + fmt(n / 1e6, 2) + 'M';
  if (abs >= 1e3) return '$' + fmt(n / 1e3, 1) + 'K';
  return '$' + fmt(n, 2);
}

// timestamps in the footer / tooltips: always UTC, never the browser locale.
function stampUTC(value) {
  if (value == null) return '\u2014';
  const when = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(when.getTime())) return '\u2014';
  return when.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

// human dates in prose ("30 apr 2026"), the same shape everywhere.
function humanDate(value) {
  if (value == null) return '';
  const when = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(when.getTime())) return '';
  return when.toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).toLowerCase();
}

// relative ages: integer minutes, one decimal for hours and days. `suffix`
// lets a caller write "1.1 d" without the "ago".
function agoText(seconds, suffix = ' ago') {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min' + suffix;
  if (s < 86400) return fmt(s / 3600, 1) + ' h' + suffix;
  return fmt(s / 86400, 1) + ' d' + suffix;
}

// The blue hero card ends with the same footer row on all three pages: the
// same label, the same "set / quorum" order, and the same 2/3-of-stake line.
// Only the wording of that line lives here so it cannot drift again.
function quorumLine(totalWeightOct) {
  const n = Number(totalWeightOct);
  const base = '\u2154 of bonded stake';
  return Number.isFinite(n) && n > 0 ? base + ' \u00b7 ' + octShort(n * 2 / 3) : base;
}

function usdPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '$—';
  const digits = number < 0.1 ? 5 : number < 1 ? 4 : 2;
  return `$${new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(number)}`;
}

// The oracle program republishes its quote every few epochs (~10 s) and
// get_price only answers while the quote is at most 60 epochs old (~2.8 min at
// today's ~2.8 s cadence), so the server's `status` is the first word on
// whether the number on screen is live: ok, stale, paused, suspended, requote
// or recovering. PRICE_STALE_SECONDS is the wall-clock safety net for a
// payload that carries no status, and for a read that stopped arriving at all.
const PRICE_STALE_SECONDS = 300;

const ORACLE_STATE_TEXT = {
  stale: 'stale: the quote is older than the oracle ttl',
  paused: 'paused by the oracle owner: reads revert until it is unpaused',
  suspended: 'suspended: waiting for a fresh quote after an unpause or a signer-set change',
  requote: 'waiting for a quote under the new source revision',
  recovering: 'signer recovery in progress: reads revert until it finishes',
  unknown: 'oracle state could not be read',
};

function priceAgeSeconds(price) {
  const t = Number(price && price.updated_at);
  return Number.isFinite(t) && t > 0 ? Math.max(0, Math.floor(Date.now() / 1000 - t)) : null;
}

function fmtPriceAge(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

// the signer model the program reports: solo is 1 of 1, a sealed set is
// quorum of seats (the program caps seats at 5)
function oracleSigners(o) {
  if (!o || !o.readable) return null;
  const seats = Number(o.seats) || 0;
  const quorum = Number(o.quorum) || 0;
  if (o.solo) return `${seats} of ${seats} signer${seats === 1 ? '' : 's'} (solo)`;
  return `${quorum} of ${seats} signers`;
}

function priceStatus(price) {
  return (price && typeof price.status === 'string' && price.status) || 'ok';
}

function priceTitle(price, age) {
  const parts = ['OCT/USD from the Arkenstone Labs oracle program'];
  const o = price && price.oracle;
  const epoch = Number(price.quote_epoch);
  if (price.quote_epoch != null && Number.isFinite(epoch)) {
    const qage = Number(price.quote_age_epochs);
    const ago = fmt(qage, 0);
    parts.push(`quoted at epoch ${fmt(epoch, 0)}`
      + (price.quote_age_epochs != null && Number.isFinite(qage)
        ? ` (${ago} epoch${ago === '1' ? '' : 's'} ago)` : ''));
  }
  if (price.update_epoch != null) parts.push(`finalized at epoch ${fmt(Number(price.update_epoch), 0)}`);
  const ttl = Number(price.ttl_epochs);
  if (Number.isFinite(ttl) && ttl > 0) parts.push(`ttl ${fmt(ttl, 0)} epochs`);
  if (price.updated_at) parts.push(`read ${stampUTC(Number(price.updated_at) * 1000)}`);
  if (o && o.readable) {
    const signers = oracleSigners(o);
    if (signers) parts.push(signers);
    if (o.source) parts.push(`source ${o.source} v${o.source_version}`);
  }
  const status = priceStatus(price);
  if (status !== 'ok') parts.push(ORACLE_STATE_TEXT[status] || status);
  if (age != null && age > PRICE_STALE_SECONDS) parts.push(`no fresh read for ${fmtPriceAge(age)}`);
  return parts.join(' \u00b7 ');
}

function renderPrice(price) {
  if (!price) return;
  const change = Number(price.change_24h);
  const known = price.change_24h != null && Number.isFinite(change);
  const age = priceAgeSeconds(price);
  const status = priceStatus(price);
  const stale = status !== 'ok' || (age != null && age > PRICE_STALE_SECONDS);
  const ticker = document.querySelector('.price-ticker');
  if (ticker) ticker.classList.toggle('stale', stale);
  $('oct-price').textContent = usdPrice(price.usd);
  // the sign and the colour both come from the ROUNDED figure, so the ticker
  // never shows "+0.00%" in green or "-0.00%" in red
  const shown = known ? Math.round(change * 100) / 100 : null;
  $('price-change').textContent = known ? signed(shown, 2, '%') : '\u2014';
  $('price-change').className = known ? (shown > 0 ? 'positive' : shown < 0 ? 'negative' : '') : '';
  $('price-change').title = known
    ? '24 h move: this quote against the dashboard\u2019s own sample from a day earlier'
    : '24 h move appears once the dashboard has a day of oracle samples';
  // the tooltip also explains a ticker that never had a price (paused feed)
  $('oct-price').title = priceTitle(price, age);
}

// The two secondary pages poll the whole snapshot only for the ticker (every
// 30 s, so the price cannot lag the main dashboard by much); the index page
// already refetches the snapshot on REFRESH_MS and calls renderPrice directly.
async function refreshPrice() {
  try {
    const res = await fetch('/api/snapshot', {cache: 'no-store'});
    if (!res.ok) return;
    renderPrice((await res.json()).price);
  } catch (e) { /* ticker is decorative; leave the last value */ }
}

function startPriceTicker() {
  refreshPrice();
  setInterval(refreshPrice, PRICE_TICKER_MS);
}

// /octrifier has no API of its own: the ticker and the header's connection and
// source read-outs are its whole use of the snapshot, so they take the same
// poll, the same 30 s cadence and the same state mapping as the three data
// pages instead of a second copy of this loop in the page.
function startSnapshotTicker(localTitle) {
  async function poll() {
    try {
      const res = await fetch('/api/snapshot', {cache: 'no-store'});
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      renderPrice(data.price);
      renderConnection(connState(data));
      renderSourceBadge(data.source, localTitle);
    } catch (e) {
      renderConnection(connState(null, true));
    }
  }
  poll();
  setInterval(poll, PRICE_TICKER_MS);
}

// Footer build stamp — the same three facts the schnode dashboard prints, so all
// pages that have a build line end with one identical source line.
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
          at.textContent = when.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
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
  if (source === 'none' || !source) {
    // no node answered at all: saying "local node" here called a dead node a
    // source. The pill already says OFFLINE, so the badge just goes away.
    sb.hidden = true;
    return;
  }
  const local = source !== 'public';
  sb.textContent = local ? 'local node' : 'public RPC';
  sb.title = local
    ? (localTitle || "reading this node's local Octra RPC")
    : 'the local node did not answer, so the numbers come from the public RPC fallback';
  sb.hidden = false;
}

// The connection pill + dot, one implementation for all four pages: the ids
// are the same everywhere (connection / live-dot) and so is the vocabulary.
//   live      green   the answer in front of you is fresh
//   degraded  amber   an answer, but the node reports a problem with it
//   stale     amber   an answer, but the API served a cached one (the footer
//                     says "cached" for the same fact, so the label does too)
//   offline   red     no answer
// The label and the dot are written together, so they cannot disagree.
// ?demo=1 makes several pages jitter their numbers so the charts move. Made-up
// figures must be labelled on screen, not only in the URL: without this the
// page looked exactly like a live one.
(function markDemo() {
  try {
    if (new URLSearchParams(location.search).get('demo') !== '1') return;
    const add = () => {
      if (!document.body || document.getElementById('demo-banner')) return;
      const el = document.createElement('div');
      el.id = 'demo-banner';
      el.setAttribute('role', 'status');
      el.textContent = 'DEMO DATA \u00b7 ?demo=1 jitters the numbers on this page';
      el.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:9999;'
        + 'background:#8a4a00;color:#fff;font:11px DM Mono,monospace;padding:6px 12px;'
        + 'border-radius:3px;box-shadow:0 2px 8px rgba(0,0,0,.25);pointer-events:none';
      document.body.appendChild(el);
    };
    if (document.body) add();
    else document.addEventListener('DOMContentLoaded', add);
  } catch (e) { /* a courtesy marker; never break the page over it */ }
})();

// One mapping from an API answer to the pill state, shared by every page.
//   offline  no answer, an error body, or the node reporting online:false
//   stale    the server says the answer is cached (payload `stale`, or a
//            status block carried over from an earlier second)
//   live     a fresh answer from a live node
// The thresholds behind `stale` live in the server, one per payload (15 s for
// the snapshot, 60 s performance, 90 s decentralisation and economics), all
// well above their 6-10 s sampler cadence.
function connState(data, failed) {
  if (failed || !data) return 'offline';
  if (data.online === false || data.error) return 'offline';
  if (data.stale || (data.status && data.status.stale)) return 'stale';
  return 'live';
}

// What the footer prints for the same answer ("cached" reads better there
// than "stale", and the two always agree).
function connFoot(data, failed) {
  const state = connState(data, failed);
  return state === 'stale' ? 'cached' : state;
}

function renderConnection(state) {
  const known = state === 'live' || state === 'degraded' || state === 'stale' ? state : 'offline';
  const label = {live: 'LIVE', degraded: 'DEGRADED', stale: 'CACHED', offline: 'OFFLINE'}[known];
  const dotClass = known === 'live' ? 'online' : known === 'offline' ? 'offline' : 'warn';
  const el = $('connection');
  // only touch the text when the state really changed: the pill is a live
  // region, and re-setting the same text on every 6 s poll would re-announce it
  if (el && el.textContent !== label) el.textContent = label;
  const dot = $('live-dot');
  if (dot) dot.className = 'live-dot ' + dotClass;
}

// Line weights for every chart on the site. Charts are drawn at their measured
// CSS pixel box (chartFrame below), so a stroke-width of 2 is 2 CSS px at every
// viewport width: main series 2, dashed comparison series 1.6, guides and
// reference lines 1. The cpu chart is a canvas at the same CSS scale.
const STROKE_MAIN = 2;
const STROKE_DASH = 1.6;
const STROKE_GUIDE = 1;

// Draw a chart svg at its REAL CSS pixel size: the viewBox is set to the box the
// svg actually fills instead of a fixed design size stretched to fit, so the
// 10px axis labels stay 10px on a phone (a 1000-unit viewBox scaled them to
// ~4px) and the plot keeps the proportions of the cpu canvas beside it. Every
// chart on the three pages goes through this: the node page's rank trend and
// the decentralization page's cumulative / lorenz / trend.
//   spec.height / spec.narrowHeight: px, or width => px; narrowHeight is used
//   below spec.break (560px). `narrow` is returned so a chart can also tighten
//   its gutters and thin its tick labels.
function chartFrame(svgEl, spec) {
  const s = spec || {};
  const rect = svgEl.getBoundingClientRect();
  const W = Math.max(s.minWidth || 240, Math.round(rect.width) || s.fallback || 1000);
  const narrow = W < (s.break || 560);
  const size = narrow && s.narrowHeight ? s.narrowHeight : s.height;
  const H = Math.round(typeof size === 'function' ? size(W) : size);
  svgEl.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  return { W, H, narrow };
}

// the plot height a phone gets for a 30-min series chart: ~125px like the cpu
// canvas, never below 120px (unreadable) or above 170px (taller than desktop
// proportionally)
const narrowPlotHeight = W => Math.max(120, Math.min(170, Math.round(W * 0.46)));
// The cumulative and Lorenz charts share one row in equal columns, so they get
// one height rule as well: same width, same height, and the two panels line up
// row for row. break 460 because the column is half the shell wide, not the
// shell (the default 560 would switch a desktop half-column to phone gutters).
const pairedPlotHeight = W => Math.max(200, Math.min(340, Math.round(W * 0.46)));
const pairedPlotHeightNarrow = W => Math.max(190, Math.min(280, Math.round(W * 0.8)));
const PAIRED_BREAK = 460;


// The node's own ranking trend: its rank among the active set, raw per sample
// and as a trailing 8-sample (4 h) mean. Rank is inverted so "up" is always
// better, and both lines share the one axis.
//
// The node page's "rank trend" panel and /performance's "ranking trend" panel
// plot the same series from this one helper with the same wording; only the
// element ids differ, so the two charts cannot drift apart the way the hero
// once did.
//
// The plot is drawn in REAL CSS pixels (the viewBox is the measured box, not a
// fixed 1000x200 stretched to fit). The cpu canvas beside it keeps its 8px
// labels and 125px height on a phone; a scaled viewBox shrank these 10px labels
// to ~4px and the plot to ~70px there. Measuring means one unit is one pixel,
// so type and stroke widths stay the same on every viewport.
let rankTrendInput = null;
let rankTrendTimer = null;
function scheduleRankTrendRedraw() {
  if (rankTrendTimer || !rankTrendInput) return;
  rankTrendTimer = setTimeout(() => {
    rankTrendTimer = null;
    if (rankTrendInput) drawRankTrend(rankTrendInput.trend, rankTrendInput.ids);
  }, 120);
}
if (typeof window !== 'undefined') window.addEventListener('resize', scheduleRankTrendRedraw);

function renderRankTrend(trend, ids) {
  rankTrendInput = { trend, ids };
  drawRankTrend(trend, ids);
}

function drawRankTrend(trend, ids) {
  const id = ids || {};
  const panel = $(id.panel || 'ranktrendpanel');
  const svgEl = $(id.svg || 'ranktrend');
  const foot = $(id.foot || 'ranktrendfoot');
  if (!panel || !svgEl) return;
  const series = ((trend || {}).series || []).filter(p => Array.isArray(p) && p.length >= 2);
  // one sample is not a trend; the panel stays out until there is a second
  if (series.length < 2) { panel.hidden = true; return; }
  panel.hidden = false;

  // width of the box the svg fills; narrow viewports get a shorter plot and
  // tighter gutters so the line keeps roughly the cpu chart's proportions
  const { W, H, narrow } = chartFrame(svgEl, { height: 200, narrowHeight: narrowPlotHeight });
  const L = narrow ? 30 : 44, R = narrow ? 16 : 46, T = narrow ? 12 : 14, B = narrow ? 24 : 28;
  const cw = W - L - R, ch = H - T - B;
  const t0 = series[0][0], t1 = series[series.length - 1][0] || t0 + 1;
  const xs = t => L + cw * ((t - t0) / Math.max(1, t1 - t0));
  const ranks = series.map(p => p[1]).filter(v => Number.isFinite(v));
  // The dashed line is a trailing 8-sample MEAN of the rank (8 half-hourly
  // samples = 4 h). The per-sample rank swings by tens of places as the 2,000-
  // epoch scoring window slides; the mean is the line that actually moves
  // (avg step 1.0 place per sample vs 8.6 for the raw rank).
  // A median over the same window was compared and reads worse on this data:
  // roughly 3 in 10 samples are a #22+ slip, which a median discards as noise,
  // so it sits at #7-8 while the node really is that far down the ranking a
  // third of the time. The mean charges for those samples. It is drawn only
  // once a full window exists, so the first points are not a partial mean
  // passed off as the same measure.
  const AVG_WINDOW = 8;
  const avgAt = i => {
    const seg = series.slice(i - AVG_WINDOW + 1, i + 1).map(p => p[1]).filter(v => Number.isFinite(v));
    return seg.length === AVG_WINDOW ? seg.reduce((a, b) => a + b, 0) / seg.length : null;
  };
  const avgs = series.map((_, i) => avgAt(i));
  const hasAvg = avgs.filter(v => v != null).length >= 2;
  // /performance puts the top of the ranking at the top of the plot, so a
  // smaller rank number sits higher: rank 1 at y=T, the worst rank at y=T+ch.
  // The axis is padded and then clamped to the real range (ranks are 1-based
  // and never worse than the set size), so the labels cannot read "#0".
  const rMin = Math.min(...ranks), rMax = Math.max(...ranks);
  const rPad = Math.max(1, Math.ceil((rMax - rMin) * 0.1));
  const rLo = Math.max(1, rMin - rPad);
  const rHi = rMax + rPad;
  const yr = v => T + ch * ((v - rLo) / Math.max(0.5, rHi - rLo));
  const rankTick = i => Math.max(1, Math.round(rLo + (rHi - rLo) * i / 3));

  let svg = '';
  let lastRank = null;
  for (let i = 0; i <= 3; i++) {
    const y = T + ch * i / 3;
    svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" stroke="#d9d9fa" stroke-width="' + STROKE_GUIDE + '" stroke-dasharray="2 4"/>';
    const rankLbl = '#' + rankTick(i);
    if (rankLbl !== lastRank) {
      svg += '<text x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end" class="lbl">' + rankLbl + '</text>';
      lastRank = rankLbl;
    }
  }
  svg += '<path d="' + series.filter(p => Number.isFinite(p[1]))
    .map((p, i) => (i ? 'L' : 'M') + xs(p[0]).toFixed(1) + ',' + yr(p[1]).toFixed(1)).join(' ')
    + '" fill="none" stroke="#0000db" stroke-width="' + STROKE_MAIN + '"/>';
  if (hasAvg) {
    // the average starts at the first sample that has a full trailing window,
    // so the path begins there with an M rather than a line back to the left
    const pts = [];
    series.forEach((p, i) => {
      if (avgs[i] == null) return;
      pts.push((pts.length ? 'L' : 'M') + xs(p[0]).toFixed(1) + ',' + yr(avgs[i]).toFixed(1));
    });
    svg += '<path d="' + pts.join(' ') + '" fill="none" stroke="#b35c00" stroke-width="' + STROKE_DASH + '" stroke-dasharray="4 3"/>';
  }
  const spanS = t1 - t0;
  // a week-long series reads better in days than as "168.0 h ago"
  const spanLbl = spanS >= 2 * 86400 ? fmt(spanS / 86400, 1) + ' d ago'
    : spanS >= 3600 ? fmt(spanS / 3600, 1) + ' h ago'
    : spanS >= 60 ? Math.round(spanS / 60) + ' min ago' : 'just now';
  svg += '<text x="' + L + '" y="' + (H - 8) + '" class="lbl">' + spanLbl + '</text>';
  svg += '<text x="' + (W - R) + '" y="' + (H - 8) + '" text-anchor="end" class="lbl">now</text>';
  svgEl.innerHTML = svg;

  const key = $(id.legend || 'ranktrendlegendkey');
  if (key) key.hidden = false;
  // the average swatch only makes sense once the dashed line is actually drawn
  const avgKey = $(id.avgLegend || 'ranktrendlegend-avg');
  if (avgKey) avgKey.hidden = !hasAvg;
  const d = (trend || {}).deltas || {};
  // 0 renders as "no change": "0 places" read like a missing comparison
  const places = v => (v == null ? null
    : v === 0 ? 'no change'
    : signed(v, 0, Math.abs(v) === 1 ? ' place' : ' places'));
  // a place gained is an improvement, so a rank figure is flipped by the
  // server; the trailing average's change is quoted beside the raw one
  const both = (label, suffix) => {
    const v = d[label] || {};
    if (v.rank == null) return null;
    const avg = v.avg_rank == null ? '' : ' (4 h mean ' + signed(v.avg_rank, 1) + ')';
    return places(v.rank) + suffix.replace(' vs', avg + ' vs');
  };
  let caption = [both('day', ' vs day'), both('week', ' vs week')].filter(Boolean).join(' · ');
  // a store younger than a day has no day baseline yet; the oldest sample is
  // the only comparison there is, so quote it with its real age instead of
  // printing a placeholder until the dashboard is 24 hours old
  const oldest = (trend || {}).oldest;
  if (!caption && oldest && oldest.usable) {
    caption = places(oldest.rank)
      + (oldest.avg_rank == null ? '' : ' (4 h mean ' + signed(oldest.avg_rank, 1) + ')')
      + ' since ' + fmt(oldest.hours, 1) + ' h ago';
  }
  // the dashed line is a trailing mean, so it is a fractional figure: label it
  // "mean rank" rather than giving a non-integer a rank's "#"
  const lastAvg = hasAvg ? avgs[avgs.length - 1] : null;
  foot.textContent = (caption
    || 'no comparison yet \u2014 the line above covers what this dashboard has sampled so far')
    + (lastAvg == null ? '' : ' \u00b7 mean rank now ' + fmt(lastAvg, 1));
}

// Glossary definitions for the terms that appear on more than one page live
// here once. The three pages used to describe the same figure three slightly
// different ways (recent cadence, bootstrap, attributed epochs, quorum / f, a
// seal). A page's <dt data-def="…"> takes its text from this table at load and
// may append its own reading of the figure with data-def-extra, so the shared
// sentence cannot drift again.
const SHARED_DEFS = {
  'recent cadence': "median gap of the last 24 finalized epochs and its p95 (slow 5% tail); a sustained rise means the chain is slowing.",
  'bootstrap': "opening validator set from <code>OCTRA_VALIDATORS</code> in the repo's <code>config/network.env</code>; who opened the chain, not today's owners.",
  'attributed epochs': "window epochs sealed by a validator still in the set; expected and seal shares are normalised to it.",
  'quorum / f': "quorum: the weight that finalizes an epoch, ⅔ of stake. f: how many may be faulty or silent and it still finalizes.",
  'seal': "one epoch finalized by this validator: the weighted leader (proposer) closes each epoch, its <code>finalized_by</code>.",
  'active set': "the validators bonded and eligible at the head epoch; each one's weight is its bond.",
  'bond': "the OCT staked to enter the set, 300,000 OCT per validator; it sets the validator's weight.",
};

function applySharedDefs() {
  for (const dt of document.querySelectorAll('.glossary dt[data-def]')) {
    const base = SHARED_DEFS[dt.dataset.def];
    const dd = dt.nextElementSibling;
    if (!base || !dd || dd.tagName !== 'DD') continue;
    dd.innerHTML = base + (dt.dataset.defExtra ? ' ' + dt.dataset.defExtra : '');
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applySharedDefs);
else applySharedDefs();

// The glossary is a <details>: closed until opened, and the choice is kept in
// localStorage so a reader who opened it once does not have to open it on every
// page. The term count is filled in here because it is the number of entries.
// The three ranking lists show the top 20 and one button opens the full set;
// the label states the total so the size of the set is visible either way.
// Pages call this with the element id and their own open flag.
const MORE_LIMIT = 20;

function syncMore(id, total, open, onToggle, limit) {
  const btn = document.getElementById(id);
  if (!btn) return;
  const n = limit || MORE_LIMIT;
  if (!total || total <= n) { btn.hidden = true; btn.onclick = null; return; }
  btn.hidden = false;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.textContent = open ? `show top ${n} only (${total} validators in the set)` : `show all ${total} validators`;
  btn.onclick = () => onToggle(!open);
}

const LEGEND_KEY = 'octra-dash.legend';

function applyLegendState() {
  const details = document.querySelector('details.glossary');
  if (!details) return;
  const count = details.querySelectorAll('dl > div').length;
  const badge = details.querySelector('summary .legend-count');
  if (badge && count) badge.textContent = `\u00b7 ${count} terms`;
  let saved = null;
  try { saved = localStorage.getItem(LEGEND_KEY); } catch (e) { /* private mode */ }
  if (saved === '1') details.open = true;
  details.addEventListener('toggle', () => {
    try { localStorage.setItem(LEGEND_KEY, details.open ? '1' : '0'); } catch (e) { /* ignore */ }
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyLegendState);
else applyLegendState();
