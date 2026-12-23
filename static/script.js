const cpuHistory = [];
let cpuDisplay = [];
let cpuFrame = null;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Tween an element's number from its current value to a new one.
function countTo(id, target, format) {
  const element = $(id);
  const next = Number(target);
  if (!Number.isFinite(next)) {
    element.textContent = '—';
    element.dataset.value = '';
    return;
  }
  const previous = element.dataset.value === undefined || element.dataset.value === ''
    ? null
    : Number(element.dataset.value);
  element.dataset.value = String(next);
  if (element.frame) cancelAnimationFrame(element.frame);
  if (previous === null || reducedMotion.matches || previous === next) {
    element.textContent = format(next);
    return;
  }
  const start = performance.now();
  const duration = 640;
  const step = now => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = format(previous + (next - previous) * eased);
    if (progress < 1) element.frame = requestAnimationFrame(step);
    else element.frame = null;
  };
  element.frame = requestAnimationFrame(step);
}
let address = '';

function num(value, digits = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(number);
}

function fixed(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(number);
}

// Whole numbers lose the noisy trailing decimals (15,005 rather than 15,005.00),
// anything with a real fraction keeps two places.
function fixedAuto(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return Math.abs(number - Math.round(number)) < 0.005 ? num(Math.round(number)) : fixed(number);
}

// Rewards accrue in tiny amounts, so the total needs enough decimals to keep
// moving instead of being rounded away to a static "0.02". Four is the
// compromise: the lifetime total changes in the 4th decimal every minute or
// so, and "83.1786" reads as a number where "83.178550" read as a log line.
// The exact six-decimal value is in the tooltip.
function rewardAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  if (number === 0) return '0';
  return number.toFixed(4);
}

function bytes(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let scaled = number;
  while (scaled >= 1000 && index < units.length - 1) {
    scaled /= 1000;
    index += 1;
  }
  return `${scaled.toFixed(index ? 1 : 0)} ${units[index]}`;
}

// Large OCT amounts are unreadable at full precision in a one-line hint
// (2,902,446.67 OCT); scale to M/B and keep two decimals there. Exact values
// still belong in tooltips.
function duration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return '—';
  const days = Math.floor(value / 86400);
  const hours = Math.floor(value % 86400 / 3600);
  const minutes = Math.floor(value % 3600 / 60);
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

// "epochs proposed" is the number of epochs this node sealed. Its hint line
// compares that count with the share of epochs it should have sealed at its
// voting weight, which is the only thing that makes the raw count readable.
function renderProposedShare(performance, stakeSharePct) {
  const detail = $('epochs-proposed-detail');
  const lifetime = Number(performance.epochs_proposed);
  const lifetimeWindow = Number(performance.epochs_since_bonded);
  // Prefer the recent window: the lifetime figure is averaged over ~76k epochs
  // during which this validator's bond (and so its expected share of seals)
  // changed several times, so it read "0.5x expected" while the last 2,000
  // epochs - the window /performance ranks by - read "1.04x".
  const recent = Number(performance.recent_sealed);
  const recentWindow = Number(performance.recent_total);
  const useRecent = Number.isFinite(recent) && Number.isFinite(recentWindow) && recentWindow > 0;
  const proposed = useRecent ? recent : lifetime;
  const window = useRecent ? recentWindow : lifetimeWindow;
  if (!Number.isFinite(proposed) || !Number.isFinite(window) || window <= 0) {
    detail.textContent = 'epochs this node sealed';
    detail.title = '';
    return;
  }
  const share = (proposed / window) * 100;
  const expected = Number.isFinite(stakeSharePct) && stakeSharePct > 0 ? stakeSharePct : null;
  const efficiency = expected ? share / expected : null;
  // one short line: the share of epochs, then the multiple of what the
  // validator's voting weight predicts. The long form lives in the tooltip.
  // The middot rides on the preceding word so a wrap never strands it alone.
  detail.textContent = efficiency
    ? `${share.toFixed(2)}% of last ${num(window)} epochs\u00a0· ${efficiency.toFixed(2)}× expected`
    : `${share.toFixed(2)}% of last ${num(window)} epochs`;
  detail.title = `sealed ${num(proposed)} of the last ${num(window)} epochs`
    + (expected ? ` · stake share is ${expected.toFixed(2)}%, so ${num(Math.round(window * expected / 100))} epochs expected (${efficiency.toFixed(2)}×)` : '')
    + (useRecent && Number.isFinite(lifetime) && Number.isFinite(lifetimeWindow)
      ? ` · lifetime: ${num(lifetime)} of ${num(lifetimeWindow)} epochs since bonded (${(lifetime / lifetimeWindow * 100).toFixed(2)}%)` : '');
}

// The consensus card answers one question: are we finalizing, and is this node
// seeing it? The ring is reachable validators out of the active set (a fraction
// that can never exceed 100%); the step and the vote tally are the live part.
// `connected` peers is deliberately not used here - it counts P2P sockets, a
// different population from the validator set, and is usually above quorum.
function renderConsensusCard({ validator, consensus, round, stage, lag, activeMember, scheduledMember }) {
  const setSize = Number(validator.n || (validator.validators || []).length);
  const quorum = Number(validator.quorum);
  const reachable = Number(consensus.reachable_validators);
  const votes = consensus.round_votes || {};
  const quorumWeight = Number(votes.quorum_weight || 0);
  // the tally for the step we are in, falling back to prevotes before precommits
  // start to land; each entry is {voters, weight} with weight in raw units
  const tally = stage === 'precommit'
    ? (votes.precommits || votes.prevotes)
    : stage === 'prevote' ? votes.prevotes : null;
  const voters = tally ? Number(tally.voters || 0) : 0;
  const weight = tally ? Number(tally.weight || 0) : 0;

  const syncLabel = $('sync-label');
  syncLabel.textContent = activeMember ? '' : 'network sync';
  syncLabel.hidden = Boolean(activeMember);

  // headline: the step the round is in. Round is 0 unless something went wrong,
  // so it is not mentioned here at all - it is carried by the tally line below,
  // which reserves two lines and so cannot change the card's height when a
  // failed round makes it appear.
  const stepWord = { propose: 'proposing', prevote: 'prevoting', precommit: 'precommitting' }[stage];
  $('sync-state').textContent = activeMember && stepWord
    ? stepWord
    : scheduledMember ? 'scheduled' : lag <= 2 ? 'synchronized' : 'catching up';

  const ring = $('sync-ring');
  if (Number.isFinite(reachable) && reachable >= 0 && setSize > 0) {
    countTo('peer-count', reachable, v => num(Math.round(v)));
    $('peer-caption').textContent = `of ${num(setSize)}`;
    ring.style.setProperty('--pct', Math.min(100, (reachable / setSize) * 100));
    ring.title = `${num(reachable)} of ${num(setSize)} validators reachable from this node`
      + ` (heard from in the last 2 minutes)`
      + (quorum ? ` · quorum is ${num(quorum)} of ${num(setSize)}` : '');
  } else {
    // no peer-state data: fall back to the connected-peer count, labelled as such
    const connected = Number((consensus.p2p_diagnostics || {}).connected || 0);
    countTo('peer-count', connected, v => num(Math.round(v)));
    $('peer-caption').textContent = 'peers';
    ring.style.setProperty('--pct', 0);
    ring.title = `${num(connected)} connected peers`;
  }

  if (activeMember && round !== undefined) {
    // the epoch id is already the headline figure in the hero, so it is not
    // repeated here; this line carries only the vote tally for the current step.
    // Every sample is a snapshot of votes seen so far, so it only grows within
    // a step.
    //
    // The percentage used to be of quorum WEIGHT, which is 2/3 of the set's
    // weight, so a full vote read "150% of quorum weight" and a routine one
    // read "118%" - a share that cannot exceed 100% reading above it. It is
    // now a share of the whole set's weight; quorum is the line the ring draws.
    const setWeight = (validator.validators || []).reduce((sum, item) => sum + Number(item.weight || 0), 0);
    const pctText = setWeight > 0 && weight > 0
      ? ` · ${num(Math.round((weight / setWeight) * 100))}% of stake` : '';
    const roundText = round ? `round ${num(round)} · ` : '';
    $('head-lag').textContent = voters > 0
      ? `${roundText}${num(voters)} of ${num(setSize)} voted${pctText}`
      : `${roundText}no votes yet`;
  } else {
    $('head-lag').textContent = lag ? `${num(lag)} epochs behind head` : 'at network head';
  }

  countTo('validator-quorum', quorum, v => num(Math.round(v)));
  countTo('validator-set-size', setSize, v => num(Math.round(v)));
  const detail = $('quorum-detail');
  if (detail) {
    detail.textContent = quorumWeight > 0
      ? `2/3 of bonded stake · ${octCompact(quorumWeight / 1e6)}`
      : 'finalization threshold';
  }
  const quorumBox = document.querySelector('.sync-quorum');
  if (quorumBox) {
    quorumBox.title = quorum
      ? `${num(quorum)} of ${num(setSize)} validators must vote to finalize an epoch`
        + (quorumWeight > 0 ? ` · ${fixed(quorumWeight / 1e6)} OCT of voting weight` : '')
      : '';
  }
}

// The strip answers "did this node seal the epochs it was expected to seal?".
// It used to draw every epoch without a seal as red "missed", which on a 5.5%
// stake validator meant ~30 red boxes out of 32: sealing one epoch in 18 is the
// design, not a fault. So: blue where it sealed, neutral where it simply was
// not its turn, red only where its expected interval has already elapsed
// without a seal (a real stall, which is what the operator cares about).
function renderParticipation(network, stakeSharePct) {
  const container = $('participation-marks');
  const low = Number(network.participation_low_epoch);
  const high = Number(network.participation_high_epoch);
  const marks = new Set((network.participation_marks || []).map(Number));
  const total = Number(network.participation_total || 32);
  const count = Number(network.participation_count);
  const countText = Number.isFinite(count) ? `${num(count)} / ${num(total)}` : `— / ${num(total)}`;
  $('participation-count').textContent = countText;
  $('participation-count').title = `sealed ${countText} most recent epochs`;
  const hint = $('participation-hint');
  // at this stake share, how many of the window's epochs should this node seal
  const share = Number(stakeSharePct);
  const expected = Number.isFinite(share) && share > 0 && Number.isFinite(total) ? (total * share) / 100 : null;
  if (hint) {
    hint.textContent = expected
      ? `expected ≈ ${expected < 1 ? expected.toFixed(1) : num(Math.round(expected))} at ${share.toFixed(2)}% of stake`
      : '';
    hint.title = expected
      ? `at ${share.toFixed(2)}% of the voting weight this node seals ${expected.toFixed(1)} of every ${num(total)} epochs on average;`
        + ' the empty boxes are the epochs it was not selected for'
      : '';
  }
  container.title = `epochs sealed in the last ${num(total)} · ${countText}`
    + (expected ? ` · about ${expected.toFixed(1)} expected at this stake` : '');
  container.replaceChildren();
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) {
    for (let index = 0; index < total; index++) {
      const mark = document.createElement('i');
      mark.className = 'unknown';
      container.append(mark);
    }
    return;
  }
  // the expected gap between seals; a dry run longer than ~2x that is overdue
  const expectedGap = expected && expected >= 0.2 ? total / expected : null;
  let dryRun = 0;
  for (let epoch = low; epoch <= high; epoch++) {
    const mark = document.createElement('i');
    const participated = marks.has(epoch);
    const overdue = !participated && expectedGap !== null && dryRun >= expectedGap * 2;
    mark.className = participated ? 'marked' : overdue ? 'missed overdue' : 'missed';
    mark.title = `Epoch ${num(epoch)} · ${participated ? 'sealed by this node'
      : overdue ? 'past the expected interval without a seal'
      : 'not selected'}`;
    container.append(mark);
    dryRun = participated ? 0 : dryRun + 1;
  }
}

// This node's own ranking trend, drawn from the same half-hourly history the
// /performance page plots. That page charts the set (median score vs top-5 seal
// share); this one charts the single node's rank among the active set, raw per
// sample and as a trailing 8-sample (4 h) average. Rank is inverted so "up" is
// always better, and both lines share the one axis.
function renderRankTrend(trend) {
  const panel = $('ranktrendpanel'), svgEl = $('ranktrend'), foot = $('ranktrendfoot');
  if (!panel || !svgEl) return;
  const series = ((trend || {}).series || []).filter(p => Array.isArray(p) && p.length >= 2);
  // one sample is not a trend; the panel stays out until there is a second
  if (series.length < 2) { panel.hidden = true; return; }
  panel.hidden = false;

  const W = 1000, H = 200, L = 44, R = 46, T = 14, B = 28;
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
    svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" stroke="#0000db" stroke-opacity=".12"/>';
    const rankLbl = '#' + rankTick(i);
    if (rankLbl !== lastRank) {
      svg += '<text x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end" class="lbl">' + rankLbl + '</text>';
      lastRank = rankLbl;
    }
  }
  svg += '<path d="' + series.filter(p => Number.isFinite(p[1]))
    .map((p, i) => (i ? 'L' : 'M') + xs(p[0]).toFixed(1) + ',' + yr(p[1]).toFixed(1)).join(' ')
    + '" fill="none" stroke="#0000db" stroke-width="2"/>';
  if (hasAvg) {
    // the average starts at the first sample that has a full trailing window,
    // so the path begins there with an M rather than a line back to the left
    const pts = [];
    series.forEach((p, i) => {
      if (avgs[i] == null) return;
      pts.push((pts.length ? 'L' : 'M') + xs(p[0]).toFixed(1) + ',' + yr(avgs[i]).toFixed(1));
    });
    svg += '<path d="' + pts.join(' ') + '" fill="none" stroke="#b35c00" stroke-width="1.6" stroke-dasharray="4 3"/>';
  }
  const spanS = t1 - t0;
  const spanLbl = spanS >= 3600 ? fmt(spanS / 3600, 1) + ' h ago'
    : spanS >= 60 ? Math.round(spanS / 60) + ' min ago' : 'just now';
  svg += '<text x="' + L + '" y="' + (H - 8) + '" class="lbl">' + spanLbl + '</text>';
  svg += '<text x="' + (W - R) + '" y="' + (H - 8) + '" text-anchor="end" class="lbl">now</text>';
  svgEl.innerHTML = svg;

  const key = $('ranktrendlegendkey');
  if (key) key.hidden = false;
  // the average swatch only makes sense once the dashed line is actually drawn
  const avgKey = $('ranktrendlegend-avg');
  if (avgKey) avgKey.hidden = !hasAvg;
  const d = (trend || {}).deltas || {};
  const places = v => (v == null ? null
    : (v > 0 ? '+' : '') + v + (Math.abs(v) === 1 ? ' place' : ' places'));
  // a place gained is an improvement, so a rank figure is flipped by the
  // server; the trailing average's change is quoted beside the raw one
  const both = (label, suffix) => {
    const v = d[label] || {};
    if (v.rank == null) return null;
    const avg = v.avg_rank == null ? '' : ' (4 h avg ' + (v.avg_rank > 0 ? '+' : '') + fmt(v.avg_rank, 1) + ')';
    return places(v.rank) + suffix.replace(' vs', avg + ' vs');
  };
  let caption = [both('day', ' vs day'), both('week', ' vs week')].filter(Boolean).join(' · ');
  // a store younger than a day has no day baseline yet; the oldest sample is
  // the only comparison there is, so quote it with its real age instead of
  // printing a placeholder until the dashboard is 24 hours old
  const oldest = (trend || {}).oldest;
  if (!caption && oldest && oldest.usable) {
    caption = places(oldest.rank)
      + (oldest.avg_rank == null ? '' : ' (4 h avg ' + (oldest.avg_rank > 0 ? '+' : '') + fmt(oldest.avg_rank, 1) + ')')
      + ' since ' + fmt(oldest.hours, 1) + ' h ago';
  }
  // the dashed line is a trailing mean, so a fractional value is expected and
  // the footer quoting one ("#13.6") is what tells the reader it is not a rank
  const lastAvg = hasAvg ? avgs[avgs.length - 1] : null;
  foot.textContent = (caption
    || 'no comparison yet — the line above covers what this dashboard has sampled so far')
    + (lastAvg == null ? '' : ' · average now #' + fmt(lastAvg, 1));
}

function setGauge(id, value) {  $(id).style.setProperty('--pct', Math.max(0, Math.min(100, value || 0)));
}

function setHealth(id, value, warning = 75, critical = 90) {
  const element = $(id);
  element.classList.toggle('warn', value >= warning && value < critical);
  element.classList.toggle('bad', value >= critical);
}

let canvasSize = { width: 0, height: 0, ratio: 0 };

// Reallocate the backing store only when the element's box or pixel ratio
// changes; the animation redraws every frame, and resizing each time threw away
// the buffer and forced a fresh layout read per frame.
function canvasContext(canvas) {
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (!width || !height) return null;
  if (canvasSize.width !== width || canvasSize.height !== height || canvasSize.ratio !== ratio) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvasSize = { width, height, ratio };
  }
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width, height };
}

// Top of the cpu axis: a constant, never recomputed from the window, so the
// four guides (25/50/75/100% of it) stay where they are on every refresh.
const CPU_AXIS_MAX = 100;
// 61 samples at the backend's 1 s poll = 60 s
const CPU_SAMPLES = 61;

function drawCPUChart(series) {
  const canvas = $('cpu-chart');
  const chart = canvasContext(canvas);
  if (!chart) return;
  const { context, width, height } = chart;
  // left gutter holds the axis labels, so the four guides never sit on top of
  // the curve the way they did when the labels were painted inside the plot
  const gutter = Math.min(26, Math.round(width * 0.12));
  const padY = 7;

  // Fixed 0-100% axis.
  const plot = value => height - padY - (height - padY * 2) * Math.max(0, Math.min(CPU_AXIS_MAX, value)) / CPU_AXIS_MAX;

  context.clearRect(0, 0, width, height);
  context.strokeStyle = '#d9d9fa';
  context.fillStyle = '#696969';
  context.font = '8px "DM Mono", monospace';
  context.lineWidth = 1;
  context.textBaseline = 'middle';
  context.setLineDash([2, 4]);
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    const value = CPU_AXIS_MAX * fraction;
    const y = plot(value);
    context.beginPath();
    context.moveTo(gutter, y);
    context.lineTo(width, y);
    context.stroke();
    context.fillText(`${Math.round(value)}%`, 0, y);
  }
  context.setLineDash([]);
  context.textBaseline = 'alphabetic';
  if (series.length < 2) return;

  // the series now covers the 60 s the axis labels claim; span follows the
  // buffer's capacity so a shorter series hugs the right edge instead of
  // stretching to fill a window it does not cover
  const span = Math.max(30, CPU_SAMPLES - 1);
  const plotWidth = width - gutter;
  context.beginPath();
  series.forEach((value, index) => {
    const x = gutter + plotWidth * (index + span - series.length + 1) / span;
    const y = plot(value);
    if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
  });
  const latest = series[series.length - 1] || 0;
  const lineColor = latest >= 90 ? '#bc0019' : latest >= 75 ? '#c56700' : '#0000db';
  context.strokeStyle = lineColor;
  context.lineWidth = 2;
  context.stroke();

  context.lineTo(width, height - padY);
  context.lineTo(gutter, height - padY);
  context.closePath();
  const gradient = context.createLinearGradient(0, padY, 0, height - padY);
  gradient.addColorStop(0, 'rgba(0,0,219,.18)');
  gradient.addColorStop(1, 'rgba(0,0,219,0)');
  context.fillStyle = gradient;
  context.fill();
}

function update(data) {
  const status = data.status || {};
  const metrics = data.metrics || {};
  const root = data.root || {};
  const host = data.host || {};
  const validator = data.validator || {};
  const enrollment = data.enrollment || {};
  const rewards = data.rewards || {};
  const price = data.price || {};
  const network = data.network || {};
  const performance = data.performance || {};
  const consensus = data.peers || {};

  address = status.validator || root.validator || address;
  $('address').textContent = address || 'unknown identity';
  // Operator wallet: the balance the node pays duty fees and bonds from.
  const wallet = data.wallet || {};
  countTo('wallet-balance', wallet.balance !== undefined ? Number(wallet.balance) : NaN, v => fixedAuto(v));
  $('wallet-balance').title = wallet.balance !== undefined
    ? `${fixedAuto(Number(wallet.balance))} OCT spendable · ${num(Number(wallet.nonce) || 0)} nonce`
    : 'wallet balance unavailable';

  const activeSet = (validator.validators || [])
    .slice()
    .sort((left, right) => Number(right.weight) - Number(left.weight) || String(left.address).localeCompare(String(right.address)));
  const activeMember = activeSet.find(item => item.address === address);
  // the scheduled set now arrives as addresses + count, not a second copy of all
  // 40 validator rows; membership is a cheap indexOf on that list
  const scheduledSet = validator.scheduled || {};
  const scheduledMember = (scheduledSet.addresses || []).includes(address) ? scheduledSet : null;
  const validatorState = activeMember ? 'active' : scheduledMember ? 'scheduled' : 'observer';
  const weightRank = activeMember ? activeSet.indexOf(activeMember) + 1 : 0;
  const weight = (activeMember || {}).weight;

  // same shape as the other two pages: mainnet, then what this page is about
  $('role-label').textContent = `mainnet \u00b7 ${validatorState === 'observer' ? 'observer' : `${validatorState} validator`}`;
  $('validator-status').textContent = activeMember ? 'active consensus validator'
    : scheduledMember ? `scheduled for epoch ${num(scheduledSet.activate_epoch)}` : 'observer node';
  $('validator-strip').className = `validator-strip ${validatorState}`;
  countTo('validator-bond', enrollment.bond ? Number(enrollment.bond) / 1e6 : NaN, v => `${fixedAuto(v)} OCT`);
  const setWeight = activeSet.reduce((total, item) => total + Number(item.weight || 0), 0);
  const stakeShare = weightRank && setWeight ? (Number(weight) / setWeight) * 100 : NaN;
  const totalStaked = setWeight ? setWeight / 1e6 : NaN;
  const totalStakedText = Number.isFinite(totalStaked) ? octCompact(totalStaked) : '';
  $('validator-weight').textContent = Number.isFinite(stakeShare)
    // the middot rides on the preceding word so a wrap never strands it alone
    ? `${stakeShare.toFixed(2)}% of stake${totalStakedText ? `\u00a0\u00b7 ${totalStakedText}` : ''}`
    : weightRank ? `rank ${num(weightRank)}` : '—';
  $('validator-weight').title = weightRank
    ? `rank ${weightRank} of ${activeSet.length} by voting power · ${fixed(Number(weight) / 1e6)} OCT of ${fixed(setWeight / 1e6)} OCT`
    : 'not in the active validator set';
  const roundState = consensus.round_state || {};
  const round = roundState.round;
  const stage = String(roundState.step || 'waiting').toLowerCase();
  $('voting-status').textContent = consensus.voting ? 'voting enabled · live consensus' : 'voting unavailable';

  countTo('total-rewards', rewards.total, v => rewardAmount(v));
  const rewardUpdated = rewards.updated_at ? new Date(rewards.updated_at) : null;
  const rewardAge = rewardUpdated ? Date.now() - rewardUpdated.getTime() : Infinity;
  if (rewardUpdated) {
    $('total-rewards').title = `${Number(rewards.total).toFixed(6)} OCT\n`
      + `updated ${rewardUpdated.toLocaleString()}${rewardAge < 15000 ? ' (live)' : ' (cached)'}`;
  }
  countTo('epoch', status.current_epoch || root.epoch, v => num(Math.round(v)));
  // the same recent-cadence pair /performance prints (median + p95 over the
  // last 24 epochs), from the same server helper
  const cadence = Number(network.recent_cadence_seconds);
  $('recent-cadence').textContent = Number.isFinite(cadence) && cadence > 0 ? `${cadence.toFixed(1)} s` : '—';
  const cadence95 = Number(network.recent_cadence_p95_seconds);
  if ($('recent-cadence95')) {
    $('recent-cadence95').textContent = Number.isFinite(cadence95) && cadence95 > 0 ? `${cadence95.toFixed(1)} s` : '—';
  }
  renderParticipation(network, stakeShare);
  renderRankTrend(data.rank_trend);

  const lag = Math.max(0, Number(status.current_epoch || 0) - Number(status.head_epoch || 0));
  renderConsensusCard({ validator, consensus, round, stage, roundState, lag, activeMember, scheduledMember });

  countTo('memory-pct', host.memory_used_pct, v => `${num(Math.round(v))}%`);
  $('memory-detail').textContent = `${bytes(host.memory_used_bytes)} / ${bytes(host.memory_total_bytes)}`;
  setGauge('memory-gauge', host.memory_used_pct);
  setHealth('memory-gauge', Number(host.memory_used_pct || 0));
  countTo('disk-pct', host.disk_used_pct, v => `${num(Math.round(v))}%`);
  $('disk-detail').textContent = `${bytes(host.disk_used_bytes)} / ${bytes(host.disk_total_bytes)}`;
  setGauge('disk-gauge', host.disk_used_pct);
  setHealth('disk-gauge', Number(host.disk_used_pct || 0), 70, 85);
  const cpu = Number(host.cpu_used_pct || 0);
  countTo('cpu-pct', cpu, v => `${fixed(v)}%`);
  setHealth('cpu-pct', cpu);
  const serverHistory = Array.isArray(host.cpu_history)
    ? host.cpu_history.map(Number).filter(Number.isFinite)
    : null;
  if (serverHistory && serverHistory.length > 1) {
    // the node keeps its own rolling window, so the graph is full on first paint
    cpuHistory.length = 0;
    cpuHistory.push(...serverHistory.slice(-CPU_SAMPLES));
  } else {
    cpuHistory.push(cpu);
    if (cpuHistory.length > CPU_SAMPLES) cpuHistory.shift();
  }
  animateCPU();
  $('load').textContent = Number(host.load_1m || 0).toFixed(2);
  // a load average means nothing without the core count it is divided by
  const cores = Number(host.cpu_count || 0);
  const coresNote = $('load-cores');
  if (coresNote) {
    coresNote.textContent = cores ? `of ${num(cores)} cores` : '';
    coresNote.hidden = !cores;
  }
  // two uptimes arrive: the machine's, and the octra-node service's. The tile
  // says "host uptime" and shows the machine's; the service's is the smaller
  // number an operator usually wants, so it goes in the note under it.
  const hostUptime = Number(host.uptime_seconds);
  const nodeUptime = Number(performance.node_uptime_seconds);
  $('uptime').textContent = duration(hostUptime);
  $('uptime').title = Number.isFinite(hostUptime) ? `machine up ${duration(hostUptime)}` : '';
  const nodeNote = $('uptime-node');
  if (nodeNote) {
    const hasNode = Number.isFinite(nodeUptime) && nodeUptime > 0;
    nodeNote.textContent = hasNode ? `octra-node ${duration(nodeUptime)}` : '';
    nodeNote.title = hasNode ? `the octra-node service has been up ${duration(nodeUptime)}` : '';
    nodeNote.hidden = !hasNode;
  }
  countTo('epochs-proposed', performance.epochs_proposed, v => num(Math.round(v)));
  renderProposedShare(performance, stakeShare);

  const change = Number(price.change_24h);
  $('oct-price').textContent = usdPrice(price.usd);
  $('price-change').textContent = Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${fixed(change)}%` : '—';
  $('price-change').className = Number.isFinite(change) ? (change >= 0 ? 'positive' : 'negative') : '';
  if (price.updated_at) $('oct-price').title = `Updated ${new Date(Number(price.updated_at) * 1000).toLocaleTimeString([], { hour12: false })}`;

  // footer: the epoch this snapshot is at, and the refresh cadence the poller
  // actually uses (one constant, so the printed number cannot go stale)
  // same number the hero shows: the hero prints current_epoch, so the footer
  // must too - it printed head_epoch (one behind) and the two disagreed inside
  // the same page.
  const footEpoch = $('foot-epoch');
  if (footEpoch) footEpoch.textContent = Number(status.current_epoch || status.head_epoch || 0).toLocaleString();
  const footRefresh = $('foot-refresh');
  if (footRefresh) footRefresh.textContent = `${REFRESH_MS / 1000} s`;
  const footStale = $('foot-stale');
  if (footStale) footStale.textContent = data.stale ? 'cached' : 'live';

  renderRelease(data.release);
  // the chain software version was in the payload from the start and never
  // shown; the footer is the natural home for "what is this node running"
  const netVersion = $('net-version');
  if (netVersion) {
    const version = status.network_version ? String(status.network_version) : '';
    netVersion.textContent = version ? `network ${version}` : '';
    netVersion.title = version ? `the chain network version this node reports (${version})` : '';
    netVersion.hidden = !version;
  }
  // three states on this page (live / degraded / offline); the shared helper
  // writes the label and the dot together so the two cannot disagree
  renderConnection('connection', 'live-dot', data.stale ? 'offline' : data.online ? 'live' : 'degraded');
  renderSourceBadge(data.source, "reading this node's local Octra RPC");
}

let inflight = null;

async function refresh() {
  // A hidden tab still fires its timer; skip the round trip and pick it up
  // again the moment the tab is back in front.
  if (document.hidden) return;
  if (inflight) inflight.abort();
  const controller = new AbortController();
  inflight = controller;
  try {
    const response = await fetch('/api/snapshot', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(response.status);
    update(await response.json());
  } catch (error) {
    if (error.name === 'AbortError') return;
    renderConnection('connection', 'live-dot', 'offline');
  } finally {
    if (inflight === controller) inflight = null;
  }
}

$('copy').addEventListener('click', async () => {
  if (!address) return;
  await navigator.clipboard.writeText(address);
  $('copy').textContent = 'copied';
  setTimeout(() => { $('copy').textContent = 'copy'; }, 1200);
});

window.addEventListener('resize', () => drawCPUChart(cpuDisplay));
refresh();
setInterval(refresh, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

// Ease the CPU line from its last drawn shape to the new shape.
function animateCPU() {
  if (cpuFrame) cancelAnimationFrame(cpuFrame);
  const to = cpuHistory.slice();
  const from = cpuDisplay.slice();
  while (from.length < to.length) from.unshift(from.length ? from[0] : (to[0] || 0));
  while (from.length > to.length) from.shift();
  if (reducedMotion.matches) {
    cpuDisplay = to.slice();
    drawCPUChart(cpuDisplay);
    return;
  }
  const start = performance.now();
  const duration = 700;
  const step = now => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    cpuDisplay = to.map((value, index) => from[index] + (value - from[index]) * eased);
    drawCPUChart(cpuDisplay);
    cpuFrame = progress < 1 ? requestAnimationFrame(step) : null;
  };
  cpuFrame = requestAnimationFrame(step);
}
