const elements = new Map();
const $ = id => {
  let element = elements.get(id);
  if (!element) {
    element = document.getElementById(id);
    if (element) elements.set(id, element);
  }
  return element;
};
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

// Rewards accrue in tiny amounts: six decimals everywhere, so a live total
// keeps moving instead of being rounded away to "0" or to a static "0.02".
function rewardAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  if (number === 0) return '0';
  return number.toFixed(6);
}

function usdPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '$—';
  const digits = number < 0.1 ? 5 : number < 1 ? 4 : 2;
  return `$${new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(number)}`;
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
  const proposed = Number(performance.epochs_proposed);
  const window = Number(performance.epochs_since_bonded);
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
    ? `${share.toFixed(2)}% of epochs\u00a0· ${efficiency.toFixed(2)}× expected`
    : `${share.toFixed(2)}% of epochs since bonded`;
  detail.title = `sealed ${num(proposed)} of ${num(window)} epochs since bonded`
    + (expected ? ` · stake share is ${expected.toFixed(2)}%, so ${num(Math.round(window * expected / 100))} epochs expected (${efficiency.toFixed(2)}×)` : '');
}

function renderParticipation(network) {
  const container = $('participation-marks');
  const low = Number(network.participation_low_epoch);
  const high = Number(network.participation_high_epoch);
  const marks = new Set((network.participation_marks || []).map(Number));
  const total = Number(network.participation_total || 32);
  const count = Number(network.participation_count);
  const countText = Number.isFinite(count) ? `${num(count)} / ${num(total)}` : `— / ${num(total)}`;
  $('participation-count').textContent = countText;
  $('participation-count').title = `signed ${countText} most recent epochs`;
  $('participation-marks').title = `participation marks for the last ${num(total)} epochs · signed ${countText}`;
  container.replaceChildren();
  if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) {
    for (let index = 0; index < total; index++) {
      const mark = document.createElement('i');
      mark.className = 'unknown';
      container.append(mark);
    }
    return;
  }
  for (let epoch = low; epoch <= high; epoch++) {
    const mark = document.createElement('i');
    const participated = marks.has(epoch);
    mark.className = participated ? 'marked' : 'missed';
    mark.title = `Epoch ${num(epoch)} · ${participated ? 'participated' : 'no committed mark'}`;
    container.append(mark);
  }
}

function setGauge(id, value) {
  $(id).style.setProperty('--pct', Math.max(0, Math.min(100, value || 0)));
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

  const span = 30;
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
  const diagnostics = consensus.p2p_diagnostics || {};
  // Both nodes used to ship the whole peer arrays; only the counts are ever
  // shown, so the server may send the numbers instead (and this still reads
  // the arrays from a node that sends them).
  const peerCount = Number(diagnostics.connected ?? consensus.peer_count ?? (consensus.peers || []).length);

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
  const scheduledMember = ((validator.scheduled || {}).validators || []).find(item => item.address === address);
  const validatorState = activeMember ? 'active' : scheduledMember ? 'scheduled' : 'observer';
  const weightRank = activeMember ? activeSet.indexOf(activeMember) + 1 : 0;
  const weight = (activeMember || scheduledMember || {}).weight;

  $('role-label').textContent = `${validatorState === 'observer' ? 'observer' : `${validatorState} validator`} / mainnet`;
  $('validator-status').textContent = activeMember ? 'active consensus validator' : scheduledMember ? `scheduled for epoch ${num((validator.scheduled || {}).activate_epoch)}` : 'observer node';
  $('validator-strip').className = `validator-strip ${validatorState}`;
  countTo('validator-bond', enrollment.bond ? Number(enrollment.bond) / 1e6 : NaN, v => `${fixedAuto(v)} OCT`);
  const setWeight = activeSet.reduce((total, item) => total + Number(item.weight || 0), 0);
  const stakeShare = weightRank && setWeight ? (Number(weight) / setWeight) * 100 : NaN;
  $('validator-weight').textContent = Number.isFinite(stakeShare)
    ? `${stakeShare.toFixed(2)}% of stake`
    : weightRank ? `rank ${num(weightRank)}` : '—';
  $('validator-weight').title = weightRank
    ? `rank ${weightRank} of ${activeSet.length} by voting power · ${fixed(Number(weight) / 1e6)} OCT of ${fixed(setWeight / 1e6)} OCT`
    : 'not in the active validator set';
  countTo('validator-set-size', validator.n || (validator.validators || []).length, v => num(Math.round(v)));
  countTo('validator-quorum', validator.quorum, v => num(Math.round(v)));

  const roundState = consensus.round_state || {};
  const roundPeers = Number(consensus.round_peer_count ?? (consensus.round_peers || []).length);
  const round = roundState.round;
  const stage = String(roundState.step || 'waiting').toLowerCase();
  $('voting-status').textContent = consensus.voting ? 'voting enabled · live consensus' : 'voting unavailable';

  countTo('total-rewards', rewards.total, v => rewardAmount(v));
  const rewardUpdated = rewards.updated_at ? new Date(rewards.updated_at) : null;
  const rewardAge = rewardUpdated ? Date.now() - rewardUpdated.getTime() : Infinity;
  if (rewardUpdated) $('total-rewards').title = `Updated ${rewardUpdated.toLocaleString()}${rewardAge < 15000 ? ' (live)' : ' (cached)'}`;
  countTo('epoch', status.current_epoch || root.epoch, v => num(Math.round(v)));
  const cadence = Number(network.recent_cadence_seconds);
  $('recent-cadence').textContent = Number.isFinite(cadence) && cadence > 0 ? `${cadence.toFixed(1)} s` : '—';
  renderParticipation(network);

  const lag = Math.max(0, Number(status.current_epoch || 0) - Number(status.head_epoch || 0));
  countTo('peer-count', peerCount, v => num(Math.round(v)));
  const syncLabel = $('sync-label');
  syncLabel.textContent = activeMember ? '' : 'network sync';
  syncLabel.hidden = Boolean(activeMember);
  $('sync-state').textContent = activeMember && round !== undefined ? `ROUND ${num(round)}` : scheduledMember ? 'SCHEDULED' : lag <= 2 ? 'SYNCHRONIZED' : 'CATCHING UP';
  $('head-lag').textContent = activeMember ? `${stage} · ${roundPeers} participants` : lag ? `${lag} epoch behind head` : 'at network head';
  const quorumCoverage = Number(validator.quorum || 0) ? peerCount / Number(validator.quorum) * 100 : peerCount ? 100 : 12;
  $('sync-ring').style.setProperty('--pct', Math.min(100, quorumCoverage));
  const quorumTarget = Number(validator.quorum || 0);
  $('peer-caption').textContent = quorumTarget ? `of ${num(quorumTarget)}` : 'peers';
  $('sync-ring').title = quorumTarget
    ? `${num(peerCount)} connected peers · quorum needs ${num(quorumTarget)}`
    : `${num(peerCount)} connected peers`;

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
    cpuHistory.push(...serverHistory.slice(-31));
  } else {
    cpuHistory.push(cpu);
    if (cpuHistory.length > 31) cpuHistory.shift();
  }
  animateCPU();
  $('load').textContent = Number(host.load_1m || 0).toFixed(2);
  $('uptime').textContent = duration(performance.node_uptime_seconds ?? host.uptime_seconds);
  countTo('epochs-proposed', performance.epochs_proposed, v => num(Math.round(v)));
  renderProposedShare(performance, stakeShare);

  const change = Number(price.change_24h);
  $('oct-price').textContent = usdPrice(price.usd);
  $('price-change').textContent = Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${fixed(change)}%` : '—';
  $('price-change').className = Number.isFinite(change) ? (change >= 0 ? 'positive' : 'negative') : '';
  if (price.updated_at) $('oct-price').title = `Updated ${new Date(Number(price.updated_at) * 1000).toLocaleTimeString([], { hour12: false })}`;

  renderRelease(data.release);
  $('connection').textContent = data.online ? 'LIVE' : 'DEGRADED';
  $('live-dot').className = `live-dot ${data.online ? 'online' : 'offline'}`;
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
    $('connection').textContent = 'OFFLINE';
    $('live-dot').className = 'live-dot offline';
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

function tick() {
  if (document.hidden) return;
  $('clock').textContent = `${new Date().toISOString().slice(11, 19)} UTC`;
}

function renderRelease(release) {
  if (!release) return;
  if (release.repo) $('release-repo').textContent = release.repo;
  if (release.repo_url) $('release-repo').href = release.repo_url;
  if (release.branch) $('release-branch').textContent = release.branch;
  $('release-commit').textContent = release.commit ? release.commit.slice(0, 12) : '—';
  const at = $('release-commit-at');
  if (release.commit_at) {
    const when = new Date(release.commit_at);
    if (!Number.isNaN(when.getTime())) {
      at.dateTime = release.commit_at;
      at.textContent = `${when.toISOString().slice(0, 16).replace('T', ' ')} utc`;
    }
  } else {
    at.textContent = '—';
  }
}

window.addEventListener('resize', () => drawCPUChart(cpuDisplay));
tick();
setInterval(tick, 1000);
refresh();
setInterval(refresh, 2000);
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
