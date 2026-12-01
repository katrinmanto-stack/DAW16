/* MAS STUDIO lanes: multitrack view of the beat and the vocal on the Studio screen.
   Drag the vocal lane sideways to move the vocal against the beat (it moves the existing offset slider). */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const cv = $('stLanes'); if (!cv) return;
  const BINS = 1400, cache = new WeakMap();
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const studio = () => window.BeatStudio;

  function peaksOf(buf) {
    let p = cache.get(buf); if (p) return p;
    const n = buf.length, ch = [];
    for (let c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c));
    const lo = new Float32Array(BINS), hi = new Float32Array(BINS), per = Math.max(1, Math.floor(n / BINS));
    for (let b = 0; b < BINS; b++) {
      let mn = 0, mx = 0; const s0 = b * per, s1 = b === BINS - 1 ? n : Math.min(n, s0 + per);
      const stride = Math.max(1, Math.floor((s1 - s0) / 64));
      for (let c = 0; c < ch.length; c++) { const d = ch[c]; for (let i = s0; i < s1; i += stride) { const v = d[i]; if (v < mn) mn = v; if (v > mx) mx = v; } }
      lo[b] = mn; hi[b] = mx;
    }
    p = { lo, hi }; cache.set(buf, p); return p;
  }
  const fmt = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  const offset = () => Number($('vocalOffset').value) || 0;
  let selection = null, selecting = null;
  const getSelection = () => selection ? { ...selection } : null;

  function geometry() {
    const r = cv.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d'); g.direction = 'ltr'; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    return { g, w, h };
  }
  function layout(w, h) {
    const S = studio(), { beat, vocal } = S ? S.getBuffers() : {}, off = offset();
    const bs = off < 0 ? -off : 0, vs = off > 0 ? off : 0;
    const total = Math.max(beat ? bs + beat.duration : 0, vocal ? vs + vocal.duration : 0, 1);
    const top = 16, gap = 6, lh = (h - top - gap - 4) / 2;
    return { beat, vocal, bs, vs, total, laneB: { y: top, h: lh }, laneV: { y: top + lh + gap, h: lh }, x0: 6, x1: w - 6 };
  }
  function lane(g, L, ln, buf, start, c0, c1, label, empty) {
    const w = L.x1 - L.x0;
    g.fillStyle = '#0c0c0f'; g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = 1;
    g.beginPath(); g.roundRect ? g.roundRect(L.x0, ln.y, w, ln.h, 9) : g.rect(L.x0, ln.y, w, ln.h); g.fill(); g.stroke();
    g.font = '600 11px ' + css('--font-ui'); g.textAlign = 'left'; g.textBaseline = 'top';
    if (!buf) { g.fillStyle = '#6f6a72'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(empty, L.x0 + w / 2, ln.y + ln.h / 2); return; }
    const p = peaksOf(buf), mid = ln.y + ln.h / 2, amp = ln.h / 2 - 5;
    const xa = L.x0 + start / L.total * w, xb = L.x0 + (start + buf.duration) / L.total * w;
    const grad = g.createLinearGradient(0, ln.y, 0, ln.y + ln.h); grad.addColorStop(0, c0); grad.addColorStop(0.5, c1); grad.addColorStop(1, c0);
    g.save(); g.beginPath(); g.rect(L.x0 + 1, ln.y + 1, w - 2, ln.h - 2); g.clip();
    g.fillStyle = grad; const bw = (xb - xa) / BINS;
    for (let i = 0; i < BINS; i++) { const y1 = mid - p.hi[i] * amp * 1.0, y2 = mid - p.lo[i] * amp * 1.0; g.fillRect(xa + i * bw, y1, Math.max(1, bw + 0.4), Math.max(1.2, y2 - y1)); }
    g.restore();
    g.fillStyle = 'rgba(255,255,255,.55)'; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(label, L.x0 + 8, ln.y + 5);
  }
  function playPos(L) {
    const S = studio(); if (!S || !S.getPlay) return null;
    const p = S.getPlay(); if (!p.playing) return null;
    const t = Math.max(0, S.context().currentTime - p.startedAt);
    return p.kind === 'beat' ? L.bs + t : t;
  }
  function draw() {
    if (cv.closest('.view').hidden) return;
    const { g, w, h } = geometry(), L = layout(w, h);
    // ruler
    g.font = '10px ' + css('--font-num'); g.fillStyle = '#7d7881'; g.textBaseline = 'top'; g.textAlign = 'center';
    const step = L.total > 300 ? 60 : L.total > 120 ? 30 : L.total > 40 ? 10 : 5, width = L.x1 - L.x0;
    for (let t = 0; t <= L.total; t += step) { const x = L.x0 + t / L.total * width; g.fillRect(Math.round(x), 11, 1, 4); if (x > L.x0 + 12 && x < L.x1 - 12) g.fillText(fmt(t), x, 0); }
    lane(g, L, L.laneB, L.beat, L.bs, css('--ember') || '#ff8a3c', '#ff4b2a', 'بیت', 'بیت را انتخاب کن');
    lane(g, L, L.laneV, L.vocal, L.vs, '#ff6b8a', css('--red') || '#ff2d3f', 'وکال', 'وکال را انتخاب یا ضبط کن');
    const splitMap = window.BeatStudio && window.BeatStudio.getSplitPoints ? window.BeatStudio.getSplitPoints() : null;
    if (splitMap) for (const kind of ['beat','vocal']) {
      const laneBox = kind === 'beat' ? L.laneB : L.laneV, start = kind === 'beat' ? L.bs : L.vs;
      g.strokeStyle = 'rgba(255,255,255,.72)'; g.setLineDash([3,3]); g.lineWidth = 1;
      for (const t of splitMap[kind] || []) { const x=L.x0+(start+t)/L.total*width; g.beginPath();g.moveTo(x,laneBox.y+2);g.lineTo(x,laneBox.y+laneBox.h-2);g.stroke(); }
      g.setLineDash([]);
    }
    if (selection) {
      const laneBox = selection.kind === 'beat' ? L.laneB : L.laneV;
      const start = selection.start + (selection.kind === 'beat' ? L.bs : L.vs), end = selection.end + (selection.kind === 'beat' ? L.bs : L.vs);
      const xA = L.x0 + start / L.total * width, xB = L.x0 + end / L.total * width;
      g.fillStyle = 'rgba(255,255,255,.16)'; g.strokeStyle = '#fff'; g.lineWidth = 1.2;
      g.fillRect(xA, laneBox.y + 1, Math.max(2, xB - xA), laneBox.h - 2); g.strokeRect(xA, laneBox.y + 1, Math.max(2, xB - xA), laneBox.h - 2);
    }
    const pos = playPos(L);
    if (pos !== null) { const x = L.x0 + Math.min(1, pos / L.total) * width; g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, 12); g.lineTo(x, h - 2); g.stroke(); g.fillStyle = css('--red') || '#ff2d3f'; g.beginPath(); g.arc(x, h - 3, 3.2, 0, 6.3); g.fill(); }
    const names = studio() ? studio().getNames() : {};
    $('lanesInfo').textContent = L.beat || L.vocal ? (L.vocal && L.beat ? 'وکال ' + (offset() >= 0 ? '+' : '−') + Math.abs(offset()).toFixed(3) + ' ثانیه نسبت به بیت' : 'یک فایل دیگر هم لازم است') : 'بیت و وکال را بارگذاری یا ضبط کن';
    void names;
  }

  let raf = 0;
  const loop = () => { draw(); const S = studio(); raf = S && S.getPlay && S.getPlay().playing ? requestAnimationFrame(loop) : 0; };
  const kick = () => { draw(); if (!raf) { const S = studio(); if (S && S.getPlay && S.getPlay().playing) raf = requestAnimationFrame(loop); } };

  /* انتخاب بازه مستقیم روی شکل موج */
  function laneAt(y, L) { if (y >= L.laneB.y && y <= L.laneB.y + L.laneB.h) return 'beat'; if (y >= L.laneV.y && y <= L.laneV.y + L.laneV.h) return 'vocal'; return null; }
  function localTime(clientX, kind, L, rect) {
    const x = Math.max(L.x0, Math.min(L.x1, clientX - rect.left));
    const global = (x - L.x0) / (L.x1 - L.x0) * L.total;
    const start = kind === 'beat' ? L.bs : L.vs, buf = kind === 'beat' ? L.beat : L.vocal;
    let t = Math.max(0, Math.min(buf ? buf.duration : 0, global - start));
    const snap = $('editSnap'), bpmInput = $('editGridBpm'), bpm = bpmInput ? Number(bpmInput.value) : 0;
    if (snap && snap.checked && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240) {
      const grid = 60 / bpm / 4; // شبکه‌ی شانزدهم‌نت
      t = Math.max(0, Math.min(buf ? buf.duration : 0, Math.round(t / grid) * grid));
    }
    return t;
  }
  cv.addEventListener('pointerdown', (e) => {
    const r = cv.getBoundingClientRect(), L = layout(r.width, r.height), kind = laneAt(e.clientY-r.top,L), buf = kind && L[kind];
    if (!buf) return;
    const t = localTime(e.clientX,kind,L,r); selecting = { kind, start:t, end:t, id:e.pointerId };
    selection = { kind, start:t, end:t }; cv.setPointerCapture(e.pointerId); cv.classList.add('drag'); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!selecting) return; const r=cv.getBoundingClientRect(),L=layout(r.width,r.height),t=localTime(e.clientX,selecting.kind,L,r);
    selecting.end=t; selection={kind:selecting.kind,start:Math.min(selecting.start,t),end:Math.max(selecting.start,t)}; draw();
    const info=$('editSelectionInfo'); if(info) info.textContent=(selection.kind==='beat'?'بیت':'وکال')+' · '+selection.start.toFixed(3)+' تا '+selection.end.toFixed(3)+' ثانیه · '+(selection.end-selection.start).toFixed(3)+' ثانیه';
    window.dispatchEvent(new Event('studio:selection'));
  });
  const endSelection=()=>{if(!selecting)return;selecting=null;cv.classList.remove('drag');window.dispatchEvent(new Event('studio:selection'));};
  cv.addEventListener('pointerup',endSelection); cv.addEventListener('pointercancel',endSelection);
  window.StudioEditor={getSelection,clearSelection(){selection=null;draw();window.dispatchEvent(new Event('studio:selection'));}};

  for (const ev of ['studio:update', 'studio:beat-changed', 'studio:vocal-changed', 'mas:view', 'mas:pane']) window.addEventListener(ev, () => requestAnimationFrame(kick));
  $('vocalOffset').addEventListener('input', () => requestAnimationFrame(draw));
  $('studioPlay').addEventListener('click', () => setTimeout(kick, 120));
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#recordStart, #recTest, #smartPlayOrig')) setTimeout(kick, 400); }, true);
  if (window.ResizeObserver) new ResizeObserver(() => draw()).observe(cv); else window.addEventListener('resize', draw);
  draw();
})();
