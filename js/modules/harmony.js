function vGains() { // برابری لودنس بین نسخه‌های موجود (RMS)؛ همه به نرم‌ترین نسخه تراز می‌شوند
  V.gA = V.gT = V.gB = 1; if (!$('vMatch').checked) return;
  const items = [['gA', V.L, V.R]]; if (V.tL) items.push(['gT', V.tL, V.tR]); if (V.hL) items.push(['gB', V.hL, V.hR]);
  if (items.length < 2) return;
  const r = items.map((it) => rmsOf(it[1], it[2])), ref = Math.min(...r); items.forEach((it, i) => { V[it[0]] = ref / r[i]; });
}
function vCur() { // نسخه فعال (با بازگشت به اصلی اگر نسخه خواسته‌شده هنوز ساخته نشده)
  if (V.which === 'T' && V.bufT) return { buf: V.bufT, g: V.gT };
  if (V.which === 'B' && V.bufB) return { buf: V.bufB, g: V.gB };
  return { buf: V.bufA, g: V.gA };
}
function vApplyGain() { vGains(); if (V.gain) V.gain.gain.value = vCur().g; }
function vPos() { if (!V.playing || !S.ctx) return V.offset; return clamp(S.ctx.currentTime - V.startAt, 0, V.dur); }
function vTime() { const t = fmtT(vPos()) + ' / ' + fmtT(V.dur); $('vTime').textContent = t; $('tTime').textContent = t; }
function vStart() {
  const ctx = getCtx(); if (!ctx || !V.bufA) return;
  if (ctx.state === 'suspended') ctx.resume();
  pausePlay(); vKill();
  const cur = vCur(), buf = cur.buf;
  V.gain = ctx.createGain(); V.gain.gain.value = cur.g; V.gain.connect(ctx.destination);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(V.gain);
  const off = clamp(V.offset, 0, Math.max(0, buf.duration - 0.05));
  V.startAt = ctx.currentTime - off; src.start(0, off); V.src = src; V.playing = true;
  src.onended = () => { if (V.src === src && V.playing && vPos() >= V.dur - 0.1) { V.offset = 0; V.playing = false; V.src = null; vLabel(); drawVocal(); } };
  vLabel(); cancelAnimationFrame(V.raf); vTick();
}
function vKill() { if (V.src) { V.src.onended = null; try { V.src.stop(); } catch (e) {} try { V.src.disconnect(); } catch (e) {} V.src = null; } }
function vPause() { if (!V.playing) return; V.offset = vPos(); V.playing = false; vKill(); vLabel(); drawVocal(); }
function vStop() { if (V.playing) { V.playing = false; vKill(); } V.offset = 0; vLabel(); }
function vLabel() { const t = V.playing ? 'توقف' : 'پخش'; $('vPlay').textContent = t; $('tPlay').textContent = t; }
function vTick() { if (!V.playing) return; vTime(); drawVocal(); V.raf = requestAnimationFrame(vTick); }
function vSeek(frac) { if (!V.L) return; V.offset = clamp(frac, 0, 1) * V.dur; vTime(); if (V.playing) vStart(); else drawVocal(); }
function vSwitch(w) { vSetWhich(w); const pos = vPos(); vUpdateButtons(); if (V.playing) { V.offset = pos; vStart(); } else vApplyGain(); }

/* ---------- نمودار پیچ ---------- */
function drawVocal() { drawPitch($('vpitch'), 'harm'); drawPitch($('tpitch'), 'tune'); }
function drawPitch(cv, mode) { // mode: 'tune' نت‌های مجاز اتوتیون، 'harm' نت‌های گام و خط هم‌صداها
  if (!cv || cv.closest('.view').hidden) return;
  const { g, w, h } = fitCanvas(cv), padL = 40, padR = 10, padT = 10, padB = 20, x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const grid = cssv('--grid'), ink2 = cssv('--ink-2');
  if (!V.info || !V.midi || V.info.lo === null) {
    g.fillStyle = ink2; g.font = '14px ' + cssv('--font-ui'); g.textAlign = 'center';
    let msg = V.L ? 'بخش خوانده‌شده‌ای پیدا نشد' : (mode === 'tune' ? 'یک وکال بارگذاری کن تا مسیر پیچ و اثر اتوتیون اینجا نشان داده شود' : 'یک وکال بارگذاری کن تا مسیر پیچ اینجا نشان داده شود');
    if (g.measureText(msg).width > w - 24) msg = V.L ? 'بخش خوانده‌شده‌ای پیدا نشد' : 'یک وکال بارگذاری کن تا مسیر پیچ دیده شود'; // روی گوشی متن بلند بریده نشود
    if (g.measureText(msg).width > w - 24) msg = 'یک وکال بارگذاری کن';
    g.fillText(msg, w / 2, h / 2); return;
  }
  let lo = V.info.lo, hi = V.info.hi;
  for (const t of (mode === 'harm' ? V.tracks || [] : []).concat(V.tOut ? [V.tOut] : [])) for (let i = 0; i < t.length; i += 2) if (t[i] > 0) { if (t[i] < lo) lo = t[i]; if (t[i] > hi) hi = t[i]; }
  lo = Math.floor(lo) - 2; hi = Math.ceil(hi) + 2; if (hi - lo < 14) { const m = (hi + lo) / 2; lo = Math.floor(m - 7); hi = Math.ceil(m + 7); }
  const fy = (m) => y1 - (m - lo) / (hi - lo) * (y1 - y0), dur = V.dur, fx = (t) => x0 + clamp(t / dur, 0, 1) * (x1 - x0);
  const key = vKey(); let al, off = 0, sh = 0;
  if (mode === 'tune') { al = currentAllowed(); off = tuneOffset(); sh = V.tOut ? V.tShift : 0; } // خروجی روی خط‌های جابه‌جاشده می‌نشیند
  else { al = new Array(24).fill(0); for (const q of QT_UI[key.minor ? 'min' : 'maj']) al[(q + key.tonic * 2) % 24] = 1; }
  // کلیدهای پیانو کنار محور پیچ (مثل ادیتورهای نت)
  { const kw = 30, BLACK = [1, 3, 6, 8, 10];
    for (let m = Math.ceil(lo); m <= Math.floor(hi); m++) {
      const pc = ((m % 12) + 12) % 12, yt = fy(m + 0.5), yb = fy(m - 0.5), black = BLACK.includes(pc);
      g.fillStyle = black ? '#17171b' : '#e7e2dc'; g.fillRect(x0 - kw, yt + 0.5, black ? kw * 0.62 : kw, Math.max(1, yb - yt - 1));
      if (pc === 0 && yb - yt >= 6) { g.fillStyle = '#6b6560'; g.font = '9px ' + cssv('--font-num'); g.textAlign = 'right'; g.fillText(noteName(m + sh), x0 - 3, Math.min(yb - 1.5, yt + 9)); }
    } }
  g.font = '11px ' + cssv('--font-num'); g.textAlign = 'right'; g.lineWidth = 1;
  for (let k = Math.ceil(lo * 2); k <= hi * 2; k++) { // k: ربع‌پرده؛ خطوط فقط برای نت‌های مجاز اتوتیون
    if (!al[((k % 24) + 24) % 24]) continue;
    const m = k / 2 + off + sh, whole = k % 2 === 0, rel = (((k / 2 - key.tonic) % 12) + 12) % 12, y = Math.round(fy(m)) + 0.5;
    g.strokeStyle = grid; g.globalAlpha = whole ? (rel === 0 ? 1 : 0.55) : 0.4; g.setLineDash(whole ? [] : [3, 3]); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  }
  g.textAlign = 'center'; g.fillStyle = ink2; const step = dur > 600 ? 120 : dur > 240 ? 60 : dur > 90 ? 30 : dur > 40 ? 10 : 5;
  for (let t = 0; t <= dur; t += step) g.fillText(fmtT(t), clamp(fx(t), x0 + 8, x1 - 8), h - 5);
  const f0 = V.info.f0, n = f0.length, hopT = V.info.hop / V.fs, offT = V.info.W / 2 / V.fs;
  const draw = (arr, isMidi, col, width, alpha, dash) => {
    g.strokeStyle = col; g.lineWidth = width; g.globalAlpha = alpha; g.setLineDash(dash || []); g.lineJoin = 'round'; g.beginPath(); let on = false;
    for (let f = 0; f < n; f++) { const v = arr[f]; if (!(v > 0)) { on = false; continue; } const x = fx(f * hopT + offT), y = fy(v); if (on) g.lineTo(x, y); else { g.moveTo(x, y); on = true; } }
    g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  };
  if (mode === 'harm' && V.tracks) V.tracks.forEach((t, i) => draw(t, true, cssv('--good'), 1.6, 0.9 - 0.1 * i, i % 2 ? [5, 3] : []));
  draw(V.midi, true, cssv('--ember') || cssv('--wave-a'), V.tOut ? 1.6 : 2.4, V.tOut ? 0.8 : 1);
  if (V.tOut) { g.save(); g.lineCap = 'round'; g.shadowColor = cssv('--red') || '#ff2d3f'; g.shadowBlur = 8; draw(V.tOut, true, cssv('--wave-b'), 3.4, 1); g.restore(); }
  const x = fx(vPos()); g.strokeStyle = cssv('--ink'); g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke();
  g.fillStyle = cssv('--red') || '#ff2d3f'; g.beginPath(); g.arc(x, y1, 3.4, 0, Math.PI * 2); g.fill();
}

/* ---------- خروجی ---------- */
async function vSaveSel(sel, btn, bitsName, st) {
  if (!sel) return;
  const bits = document.querySelector('input[name="' + bitsName + '"]:checked').value | 0;
  $(btn).disabled = true;
  try {
    await deliverWav(sel.L, sel.R, V.fs, bits, bits === 16, safeBase(V.name) + sel.suffix, st);
  } catch (e) { st(saveErrText(e), 0); }
  vUpdateButtons();
}
const vSave = () => vSaveSel(vOutSel(), 'vSave', 'vbits', setHStatus);
const tSave = () => vSaveSel(tuneSel(), 'tSave', 'tbits', setTStatus);
function vToMasterSel(sel) {
  if (!sel) return;
  vPause(); stopPlay();
  S.fs = V.fs; S.L = sel.L.slice(); S.R = sel.R.slice(); S.name = safeBase(V.name) + sel.suffix + '.wav'; S.isExample = false;
  setView('master');
  afterLoad().catch((e) => setStatus('خطا: ' + (e && e.message ? e.message : ''), 0));
}
const vToMaster = () => vToMasterSel(vOutSel());
const tToMaster = () => vToMasterSel(tuneSel());

/* ===== بخش ۴: پخش A/B، ذخیره، رویدادها و شروع ===== */
