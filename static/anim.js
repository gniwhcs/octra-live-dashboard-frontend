/* Animation layer for the octra live dashboard.
 *
 * The dashboard redraws by replacing innerHTML, so nothing on the page keeps
 * its DOM node between refreshes and CSS transitions never fire.
 * This file wraps the page render functions: before a render it snapshots the
 * DOM, after the render it animates everything that changed.
 *
 *   rows / list items  FLIP: slide from the old position to the new one
 *   bars               grow or shrink (scaleX) from the old width
 *   numbers            tween through intermediate values, keeping the
 *                      prefix, suffix, grouping and decimals of the new text
 *   svg charts         paths morph point by point; markers and labels slide.
 *                      When the point count changes the old drawing fades out
 *                      over the new one instead
 *
 * ?anim=0 turns the layer off, ?demo=1 jitters the fetched payload so there is
 * something to animate on every refresh. Both are also toggles in the little
 * panel in the bottom right corner.
 */
(function () {
  'use strict';
  if (window.__animLayer) return;
  window.__animLayer = true;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const params = new URLSearchParams(location.search);
  let enabled = params.get('anim') !== '0';
  let demo = params.get('demo') === '1';

  const DUR = 640;
  const EASE = 'cubic-bezier(.22,.8,.24,1)';
  const easeOut = p => 1 - Math.pow(1 - p, 3);
  const live = () => enabled && !reduce.matches;

  const ROW_SEL = 'tr, .crow, .cmprow';
  const BAR_SEL = '.eff i, .ctrack .seg, .ctrack .cbar, .cmprow .fl, .tkbar b';
  const MARK_SEL = '.crow .cmark';
  const OWNER_SEL = 'tr, .crow, .cmprow, .cell, .meta-item, .topkstrip > div, .gauge, .peer';
  // ids driven by script.js countTo(), which already tweens them
  const counted = el => el.dataset && el.dataset.value !== undefined;

  /* ---------- number formatting ---------- */

  function fmtOf(text) {
    const t = String(text).trim();
    if (!t || t.length > 22) return null;
    const m = /^([^\d]{0,3}?)(-?[\d,]+(?:\.\d+)?)([^\d]{0,4})$/.exec(t);
    if (!m) return null;
    const [, pre, body, post] = m;
    const value = Number(body.replace(/,/g, ''));
    if (!Number.isFinite(value)) return null;
    return { pre, post, value, grouped: body.indexOf(',') >= 0, dec: (body.split('.')[1] || '').length };
  }

  function renderFmt(f, value) {
    let s = value.toFixed(f.dec);
    if (/^-0(\.0+)?$/.test(s)) s = s.slice(1);
    if (f.grouped) {
      const neg = s.charAt(0) === '-';
      if (neg) s = s.slice(1);
      const bits = s.split('.');
      s = (neg ? '-' : '') + Number(bits[0]).toLocaleString('en-US') + (bits[1] ? '.' + bits[1] : '');
    }
    return f.pre + s + f.post;
  }

  function tweenText(el, oldText, newText) {
    const to = fmtOf(newText);
    if (!to) return;
    let from = fmtOf(oldText);
    if (!from) {
      // value arriving from a placeholder ("—"): count up from zero
      if (!/^[\s—–-]*$/.test(oldText)) return;
      from = { value: 0 };
    }
    if (from.value === to.value) return;
    if (el.__tween) cancelAnimationFrame(el.__tween);
    const start = performance.now();
    const step = now => {
      const p = Math.min(1, (now - start) / DUR);
      el.textContent = renderFmt(to, from.value + (to.value - from.value) * easeOut(p));
      el.__tween = p < 1 ? requestAnimationFrame(step) : null;
      if (p >= 1) el.textContent = newText;
    };
    el.__tween = requestAnimationFrame(step);
  }

  /* ---------- element identity ---------- */

  function sigPath(el, stop) {
    const parts = [];
    for (let n = el; n && n !== stop; n = n.parentElement) {
      let s = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(s + '#' + n.id); break; }
      const cls = typeof n.className === 'string' ? n.className.trim().split(/\s+/).filter(Boolean).join('.') : '';
      if (cls) s += '.' + cls;
      const sibs = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
      if (sibs.length > 1) s += ':' + (sibs.indexOf(n) + 1);
      parts.unshift(s);
    }
    return parts.join('>');
  }

  function rowKey(el) {
    if (el.tagName === 'TR') {
      if (el.dataset.addr) return 'tr:' + el.dataset.addr;
      const a = el.querySelector('td.addr');
      return a ? 'tr:' + (a.title || a.textContent.trim()) : null;
    }
    if (el.classList.contains('crow')) {
      const c = el.querySelector('.cname');
      return c ? 'crow:' + c.textContent.replace(/^\s*\d+\./, '').trim() : null;
    }
    if (el.classList.contains('cmprow')) {
      const n = el.querySelector('.nm');
      return n ? 'cmp:' + n.textContent.trim() : null;
    }
    return null;
  }

  function ownerOf(el) { return el.closest(OWNER_SEL); }

  function ownerKey(el) {
    const r = el.closest('tr, .crow, .cmprow');
    if (r) return rowKey(r) || 'row:' + sigPath(r, document.body);
    const cell = el.closest('.cell');
    if (cell) {
      const k = cell.querySelector('.k');
      return 'tile:' + (k ? k.textContent.trim() : sigPath(cell, document.body));
    }
    const tk = el.closest('.topkstrip > div');
    if (tk) {
      const s = tk.querySelector('span');
      return 'tk:' + (s ? s.textContent.trim() : sigPath(tk, document.body));
    }
    const meta = el.closest('.meta-item');
    if (meta) {
      const s = meta.querySelector('span');
      return 'meta:' + (s ? s.textContent.trim() : sigPath(meta, document.body));
    }
    const box = el.closest('.gauge, .peer');
    if (box) return 'box:' + (box.id || sigPath(box, document.body));
    return 'page';
  }

  function elemKey(el) {
    const o = ownerOf(el);
    if (o) {
      const extra = el.matches('.seg') ? '#' + (getComputedStyle(el).backgroundColor || '') : '';
      return ownerKey(el) + '|' + sigPath(el, o) + extra;
    }
    return sigPath(el, document.body);
  }

  /* ---------- snapshot / animate ---------- */

  function svgState(svg) {
    return {
      clone: svg.cloneNode(true),
      paths: [...svg.querySelectorAll('path')].map(p => ({
        d: p.getAttribute('d') || '', stroke: p.getAttribute('stroke'), dash: p.getAttribute('stroke-dasharray'),
      })),
      circles: [...svg.querySelectorAll('circle')].map(c => [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]),
      texts: [...svg.querySelectorAll('text')].map(t => [Number(t.getAttribute('x')), Number(t.getAttribute('y')), t.textContent]),
    };
  }

  function snapshot() {
    const s = { boxes: new Map(), nums: new Map(), bars: new Map(), marks: new Map(), svgs: new Map() };
    document.querySelectorAll(ROW_SEL).forEach(el => {
      const k = rowKey(el);
      if (!k) return;
      const r = el.getBoundingClientRect();
      s.boxes.set(k, [r.left, r.top]);
    });
    document.querySelectorAll(BAR_SEL).forEach(el => {
      const r = el.getBoundingClientRect();
      s.bars.set(elemKey(el), r.width);
    });
    document.querySelectorAll(MARK_SEL).forEach(el => {
      s.marks.set(elemKey(el), el.getBoundingClientRect().left);
    });
    document.querySelectorAll('*').forEach(el => {
      if (el.children.length || !el.textContent) return;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'TITLE') return;
      if (counted(el)) return;
      if (!fmtOf(el.textContent)) return;
      s.nums.set(elemKey(el), el.textContent.trim());
    });
    document.querySelectorAll('svg[id]').forEach(svg => s.svgs.set(svg.id, svgState(svg)));
    return s;
  }

  function crossfade(svg, oldClone) {
    const host = svg.parentElement;
    if (!host) return;
    // nothing drawn before (first paint): nothing to fade out
    if (!oldClone.querySelector('path, line, circle, text')) return;
    const hr = host.getBoundingClientRect();
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;pointer-events:none;z-index:5;left:'
      + (r.left - hr.left) + 'px;top:' + (r.top - hr.top) + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
    oldClone.removeAttribute('id');
    oldClone.style.cssText = 'width:100%;height:100%;display:block';
    box.appendChild(oldClone);
    host.appendChild(box);
    const anim = box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-out' });
    anim.onfinish = anim.oncancel = () => box.remove();
  }

  function numbersIn(d) { return (d.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number); }

  function morphSvg(svg, old) {
    const paths = [...svg.querySelectorAll('path')];
    if (paths.length !== old.paths.length) return crossfade(svg, old.clone);
    const pathTweens = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i], o = old.paths[i];
      if (o.stroke !== p.getAttribute('stroke') || o.dash !== p.getAttribute('stroke-dasharray')) {
        return crossfade(svg, old.clone);
      }
      const d = p.getAttribute('d') || '';
      if (d === o.d) continue;
      const a = numbersIn(o.d), b = numbersIn(d);
      if (!a.length || a.length !== b.length) return crossfade(svg, old.clone);
      pathTweens.push({ p, a, b, parts: d.split(/(-?\d*\.?\d+(?:[eE][-+]?\d+)?)/) });
    }
    const circles = [...svg.querySelectorAll('circle')];
    const cTweens = [];
    if (circles.length === old.circles.length) {
      circles.forEach((c, i) => {
        const tx = Number(c.getAttribute('cx')), ty = Number(c.getAttribute('cy'));
        const [fx, fy] = old.circles[i];
        if (Number.isFinite(fx) && Number.isFinite(fy) && (Math.abs(fx - tx) > 0.2 || Math.abs(fy - ty) > 0.2)) {
          cTweens.push({ c, fx, fy, tx, ty });
        }
      });
    }
    const texts = [...svg.querySelectorAll('text')];
    const tTweens = [];
    if (texts.length === old.texts.length) {
      texts.forEach((t, i) => {
        const [fx, fy, ft] = old.texts[i];
        const tx = Number(t.getAttribute('x')), ty = Number(t.getAttribute('y'));
        if (ft !== t.textContent) return;
        if (Number.isFinite(fx) && Number.isFinite(fy) && (Math.abs(fx - tx) > 0.2 || Math.abs(fy - ty) > 0.2)) {
          tTweens.push({ t, fx, fy, tx, ty });
        }
      });
    }
    if (!pathTweens.length && !cTweens.length && !tTweens.length) return;
    if (svg.__morph) cancelAnimationFrame(svg.__morph);
    const start = performance.now();
    const step = now => {
      const p = Math.min(1, (now - start) / DUR);
      const e = easeOut(p);
      for (const tw of pathTweens) {
        let idx = 0;
        tw.p.setAttribute('d', tw.parts.map((part, i) => {
          if (i % 2 === 0) return part;
          const v = tw.a[idx] + (tw.b[idx] - tw.a[idx]) * e;
          idx++;
          return v.toFixed(2);
        }).join(''));
      }
      for (const tw of cTweens) {
        tw.c.setAttribute('cx', (tw.fx + (tw.tx - tw.fx) * e).toFixed(2));
        tw.c.setAttribute('cy', (tw.fy + (tw.ty - tw.fy) * e).toFixed(2));
      }
      for (const tw of tTweens) {
        tw.t.setAttribute('x', (tw.fx + (tw.tx - tw.fx) * e).toFixed(2));
        tw.t.setAttribute('y', (tw.fy + (tw.ty - tw.fy) * e).toFixed(2));
      }
      svg.__morph = p < 1 ? requestAnimationFrame(step) : null;
    };
    svg.__morph = requestAnimationFrame(step);
  }

  function animate(before) {
    if (!live()) return;

    document.querySelectorAll(ROW_SEL).forEach(el => {
      const k = rowKey(el);
      const old = k && before.boxes.get(k);
      if (!old) return;
      const r = el.getBoundingClientRect();
      const dx = old[0] - r.left, dy = old[1] - r.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      el.animate([{ transform: 'translate(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px)' }, { transform: 'none' }],
        { duration: DUR, easing: EASE });
    });

    document.querySelectorAll(BAR_SEL).forEach(el => {
      const old = before.bars.get(elemKey(el));
      const now = el.getBoundingClientRect().width;
      if (old === undefined || !Number.isFinite(old) || !now || Math.abs(old - now) < 0.5) return;
      const ratio = old / now;
      el.style.transformOrigin = 'left center';
      el.animate([{ transform: 'scaleX(' + ratio.toFixed(4) + ')' }, { transform: 'scaleX(1)' }],
        { duration: DUR, easing: EASE });
    });

    document.querySelectorAll(MARK_SEL).forEach(el => {
      const old = before.marks.get(elemKey(el));
      if (old === undefined) return;
      const dx = old - el.getBoundingClientRect().left;
      if (Math.abs(dx) < 0.5) return;
      el.animate([{ transform: 'translateX(' + dx.toFixed(2) + 'px)' }, { transform: 'none' }],
        { duration: DUR, easing: EASE });
    });

    document.querySelectorAll('*').forEach(el => {
      if (el.children.length || !el.textContent) return;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'TITLE') return;
      if (counted(el)) return;
      const old = before.nums.get(elemKey(el));
      const now = el.textContent.trim();
      if (old === undefined || old === now) return;
      if (!fmtOf(now)) return;
      tweenText(el, old, now);
    });

    document.querySelectorAll('svg[id]').forEach(svg => {
      const old = before.svgs.get(svg.id);
      if (old) morphSvg(svg, old);
    });
  }

  /* ---------- render hooks ---------- */

  const HOOKS = ['update', 'render', 'renderTable', 'renderOwners', 'renderComparison',
    'renderCumulative', 'renderLorenz', 'renderTrend', 'drawRankTrend', 'renderPrice'];
  let depth = 0;

  function wrap(name) {
    const orig = window[name];
    if (typeof orig !== 'function' || orig.__animWrapped) return;
    const wrapped = function () {
      if (depth > 0 || !live()) return orig.apply(this, arguments);
      depth++;
      let before = null;
      try { before = snapshot(); } catch (err) { console.warn('[anim] snapshot', err); }
      try {
        return orig.apply(this, arguments);
      } finally {
        depth--;
        if (before) {
          try { animate(before); } catch (err) { console.warn('[anim] animate', err); }
        }
      }
    };
    wrapped.__animWrapped = true;
    window[name] = wrapped;
  }

  HOOKS.forEach(wrap);

  /* ---------- demo jitter: makes the payload wiggle so the animations show ---------- */

  if (window.fetch && !window.__animFetch) {
    window.__animFetch = true;
    const nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const promise = nativeFetch(input, init);
      if (!demo || !/\/api\/(snapshot|performance|decentralization)/.test(url)) return promise;
      return promise.then(res => res.clone().json().then(data => {
        try { jitter(data); } catch (err) { console.warn('[anim] jitter', err); }
        return new Response(JSON.stringify(data), {
          status: res.status, statusText: res.statusText, headers: { 'Content-Type': 'application/json' },
        });
      }));
    };
  }

  const JITTER_NUM = /^(cpu_pct|memory_used_pct|disk_used_pct|load1|cadence_seconds|usd|change_24h|hhi|gini|median_score|median_efficiency_pct|top5_seal_share_pct|effective|top1|top5|top10|nakamoto)$/;
  const wobble = (v, amt) => v * (1 + (Math.random() - 0.5) * amt);

  function jitter(data) {
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      for (const key of Object.keys(node)) {
        const v = node[key];
        if (typeof v === 'number' && JITTER_NUM.test(key)) node[key] = wobble(v, 0.04);
        else if (v && typeof v === 'object') walk(v);
      }
    })(data);

    if (Array.isArray(data.validators)) {                      // /performance rows
      data.validators.forEach(r => {
        if (typeof r.score === 'number') r.score = Math.max(0, Math.min(100, wobble(r.score, 0.03)));
      });
      data.validators.sort((a, b) => (b.score || 0) - (a.score || 0));
    }
    if (Array.isArray(data.owners)) {                          // /decentralization rows
      data.owners.forEach(o => { o.weight = Math.round(wobble(o.weight, 0.06)); });
      data.owners.sort((a, b) => b.weight - a.weight);
      data.owners.forEach((o, i) => { o.rank = i + 1; });
    }
    if (Array.isArray(data.cumulative)) {
      data.cumulative.forEach(c => { c.pct = Math.max(0, Math.min(100, c.pct + (Math.random() - 0.5) * 1.6)); });
    }
    if (Array.isArray(data.lorenz)) {
      data.lorenz.forEach(p => { p.y = Math.max(0, Math.min(1, p.y + (Math.random() - 0.5) * 0.02)); });
    }
    if (Array.isArray(data.history)) {                         // dec trend chart
      const last = data.history[data.history.length - 1];
      if (last) {
        if (typeof last.hhi === 'number') last.hhi = Math.round(wobble(last.hhi, 0.03));
        if (typeof last.top5 === 'number') last.top5 = wobble(last.top5, 0.03);
        if (typeof last.top10 === 'number') last.top10 = wobble(last.top10, 0.02);
      }
    }
    if (data.host && Array.isArray(data.host.cpu_history)) {
      data.host.cpu_history = data.host.cpu_history.map(v => Math.max(0, Math.min(100, wobble(v, 0.25))));
    }
    if (data.rank_trend && Array.isArray(data.rank_trend.series)) {
      // the plot reads p[1] (rank), so jitter the rank of the last day
      data.rank_trend.series.slice(-24).forEach(p => {
        if (typeof p[1] === 'number') p[1] = Math.max(1, Math.round(p[1] + (Math.random() - 0.5) * 3));
        if (typeof p[2] === 'number') p[2] = Math.max(0, Math.min(100, wobble(p[2], 0.05)));
      });
    }
    if (Array.isArray(data.buckets)) {
      data.buckets.forEach(b => { if (typeof b.count === 'number') b.count = Math.max(0, Math.round(wobble(b.count, 0.12))); });
    }
  }

  /* ---------- control panel ---------- */

  function panel() {
    const box = document.createElement('div');
    box.className = 'anim-panel';
    box.innerHTML = '<button type="button" data-anim="on"></button><button type="button" data-anim="demo"></button>';
    document.body.appendChild(box);
    const paint = () => {
      box.querySelector('[data-anim="on"]').textContent = 'animations: ' + (enabled ? 'on' : 'off');
      box.querySelector('[data-anim="demo"]').textContent = 'demo jitter: ' + (demo ? 'on' : 'off');
    };
    box.addEventListener('click', ev => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn.dataset.anim === 'on') enabled = !enabled;
      else demo = !demo;
      paint();
      if (demo) location.reload();
    });
    paint();
  }

  if (document.body) panel();
  else window.addEventListener('DOMContentLoaded', panel);
})();
