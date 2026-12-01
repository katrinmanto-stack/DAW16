const PRESETS_UI = {
  streaming: { name: 'استریمینگ', note: 'Spotify، YouTube، Tidal', target: -14, ceiling: -1, release: 120, comp: 0.4, sat: 0.12, satType: 'soft', width: 1.05 },
  apple: { name: 'Apple Music', note: 'حدود ⁦−16 LUFS⁩، دینامیک بیشتر', target: -16, ceiling: -1, release: 140, comp: 0.3, sat: 0.08, satType: 'soft', width: 1.03 },
  loud: { name: 'قوی و فشرده', note: 'باشگاه، SoundCloud', target: -9, ceiling: -1, release: 70, comp: 0.7, sat: 0.3, satType: 'tube', width: 1.1 },
  gentle: { name: 'ملایم و طبیعی', note: 'آکوستیک، جاز، کلاسیک', target: -16, ceiling: -1, release: 200, comp: 0.15, sat: 0, satType: 'tape', width: 1 }
};
const SLIDERS = ['target', 'ceiling', 'release', 'eqLow', 'eqLowMid', 'eqPres', 'eqAir', 'comp', 'sat', 'width', 'bright', 'harsh', 'denoise'];
const UNITS = { target: ' LUFS', ceiling: ' dBTP', release: ' ms', eqLow: ' dB', eqLowMid: ' dB', eqPres: ' dB', eqAir: ' dB', comp: '', sat: '', width: '×', bright: '', harsh: '', denoise: '' };
const DEC = { target: 1, ceiling: 1, release: 0, eqLow: 1, eqLowMid: 1, eqPres: 1, eqAir: 1, comp: 2, sat: 2, width: 2, bright: 2, harsh: 2, denoise: 2 };

function buildPresets() {
  const box = $('presets'); box.textContent = '';
  for (const k of Object.keys(PRESETS_UI)) {
    const p = PRESETS_UI[k], b = document.createElement('button');
    b.type = 'button'; b.className = 'preset'; b.dataset.k = k;
    const t = document.createElement('b'); t.textContent = p.name;
    const n = document.createElement('span'); n.textContent = p.note;
    b.append(t, n); b.addEventListener('click', () => { applyPreset(k, false); markDirty(); });
    box.appendChild(b);
  }
}
function applyPreset(k, quiet) {
  const p = PRESETS_UI[k]; S.preset = k;
  for (const id of ['target', 'ceiling', 'release', 'comp', 'sat', 'width']) $(id).value = p[id];
  setSatType(p.satType || 'soft'); syncOutputs();
  for (const b of $('presets').children) b.classList.toggle('on', b.dataset.k === k);
  for (const b of $('myPresets').querySelectorAll('.preset')) b.classList.remove('on');
}
function syncOutputs() {
  for (const id of SLIDERS) {
    const v = parseFloat($(id).value), o = $(id + 'O');
    const s = (id.startsWith('eq') && v > 0 ? '+' : '') + v.toFixed(DEC[id]) + UNITS[id];
    o.textContent = s.replace('-', '−');
  }
  if (window.knobsRefresh) window.knobsRefresh();
}
function readParams() {
  const g = (id) => parseFloat($(id).value);
  return { target: g('target'), ceiling: g('ceiling'), release: g('release'), eqLow: g('eqLow'), eqLowMid: g('eqLowMid'), eqPres: g('eqPres'), eqAir: g('eqAir'), comp: g('comp'), sat: g('sat'), width: g('width'), bright: g('bright'), harsh: g('harsh'), denoise: g('denoise'), satType: getSatType(), declip: $('declip').checked };
}
function setRestoreDefaults() {
  const A = S.an, clipped = A.clipRuns >= 5;
  $('declip').checked = clipped;
  $('declipInfo').textContent = clipped ? 'حدود ' + A.clipRuns + ' نقطه ترکیده پیدا شد و ترمیم روشن شد.' : 'ترکیدگی مشخصی پیدا نشد، پس ترمیم لازم نیست.';
  $('bright').value = A.cut > 0 ? 0.7 : 0.3;
  $('brightInfo').textContent = A.cut > 0 ? 'صدا از حدود ' + ltr((A.cut / 1000).toFixed(1) + ' kHz') + ' به بالا بریده شده است. بالاتر از آن بازسازی می‌شود.' : 'قطع شدید فرکانس دیده نشد، پس روشنی کم اضافه می‌شود. اگر صدا طبیعی است، صفرش کن.';
  $('harsh').value = clipped ? 0.3 : 0; $('denoise').value = 0;
  syncOutputs();
}
function getSatType() { const r = document.querySelector('input[name="satType"]:checked'); return r ? r.value : 'soft'; }
function setSatType(t) { const r = document.querySelector('input[name="satType"][value="' + t + '"]'); if (r) r.checked = true; }

/* ---- پریست‌های شخصی: در localStorage (با try/catch؛ اگر در دسترس نبود فقط تا بستن صفحه می‌ماند) ---- */
const MY = { list: [], persist: false };
const MY_KEY = 'ms_presets_v1', MY_NUM = ['target', 'ceiling', 'release', 'eqLow', 'eqLowMid', 'eqPres', 'eqAir', 'comp', 'sat', 'width', 'bright', 'harsh', 'denoise'];
function myValid(o) {
  if (!o || typeof o.name !== 'string' || !o.p || typeof o.p !== 'object') return false;
  for (const k of MY_NUM) if (typeof o.p[k] !== 'number' || !isFinite(o.p[k])) return false;
  return true;
}
function loadMy() {
  try { const j = localStorage.getItem(MY_KEY); if (j) { const a = JSON.parse(j); if (Array.isArray(a)) MY.list = a.filter(myValid).slice(0, 24); } MY.persist = true; } catch (e) { MY.persist = false; }
}
function saveMy() { try { localStorage.setItem(MY_KEY, JSON.stringify(MY.list)); MY.persist = true; } catch (e) { MY.persist = false; } }
function renderMy() {
  const box = $('myPresets'); box.textContent = '';
  MY.list.forEach((o, i) => {
    const w = document.createElement('div'); w.className = 'mp';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'preset'; b.textContent = o.name;
    b.addEventListener('click', () => { applyMy(i); });
    const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'حذف پریست ' + o.name); x.title = 'حذف';
    x.addEventListener('click', () => { MY.list.splice(i, 1); saveMy(); renderMy(); });
    w.append(b, x); box.appendChild(w);
  });
  $('presetNote').textContent = (MY.list.length ? '' : 'هنوز پریستی ذخیره نکرده‌ای. ') + 'همه تنظیمات (EQ، ترمیم، دینامیک) در پریست ذخیره می‌شود.' + (MY.persist ? '' : ' در این صفحه ذخیره ماندگار در دسترس نیست و پریست‌ها تا بستن صفحه می‌مانند.');
}
function saveMyPreset() {
  const nm = $('presetName').value.trim().slice(0, 24); if (!nm) { $('presetName').focus(); return; }
  const P = readParams(), p = {}; for (const k of MY_NUM) p[k] = P[k]; p.satType = P.satType; p.declip = P.declip;
  const i = MY.list.findIndex((o) => o.name === nm), o = { name: nm, p };
  if (i >= 0) MY.list[i] = o; else { if (MY.list.length >= 24) MY.list.shift(); MY.list.push(o); }
  saveMy(); renderMy(); $('presetName').value = '';
}
function applyMy(i) {
  const o = MY.list[i]; if (!o) return;
  for (const k of MY_NUM) { const el = $(k), v = clamp(o.p[k], parseFloat(el.min), parseFloat(el.max)); el.value = v; }
  setSatType(['soft', 'tube', 'tape'].includes(o.p.satType) ? o.p.satType : 'soft'); $('declip').checked = !!o.p.declip;
  syncOutputs(); for (const b of $('presets').children) b.classList.remove('on');
  [...$('myPresets').children].forEach((w, j) => w.firstChild.classList.toggle('on', j === i));
  drawWave(); markDirty();
}

/* ---- گام و تمپوی آهنگ ---- */
const NOTES_UI = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function renderMusicInfo() {
  const box = $('musicInfo'), m = S.an && S.an.music; box.textContent = '';
  if (!m) { box.hidden = true; return; }
  const add = (t, tip) => { const s = document.createElement('span'); s.className = 'chip'; s.textContent = t; if (tip) s.title = tip; box.appendChild(s); };
  if (m.key) add('گام تقریبی: ' + ltr(NOTES_UI[m.key.tonic] + (m.key.minor ? ' minor' : ' major')) + (m.key.score < 0.5 ? ' (اطمینان کم)' : ''), 'از روی نت‌های میکس تخمین زده شده؛ برای آهنگ‌های پیچیده یا کم‌ملودی ممکن است اشتباه باشد');
  if (m.bpm > 0) add('تمپو: ' + ltr(Math.round(m.bpm) + ' BPM'), 'ممکن است نصف یا دو برابر تمپوی واقعی باشد');
  box.hidden = !box.children.length;
}

function markDirty() { if (!S.an) return; S.dirty = true; updateDirty(); }
function updateDirty() { $('dirty').hidden = !(S.dirty && S.man); }

async function runMaster() {
  if (!S.an || S.busy) return;
  S.busy = true; $('masterBtn').disabled = true; $('saveBtn').disabled = true;
  const P = readParams(); S.P = P;
  const wasPlaying = S.playing, pos = currentPos();
  try {
    setStatus('در حال مسترینگ…', 0.02);
    const mL = S.L.slice(), mR = S.R.slice();
    const r = await callWorker({ cmd: 'master', L: mL, R: mR, fs: S.fs, P }, [mL.buffer, mR.buffer], (p, t) => setStatus(t + '…', p));
    S.mL = r.L; S.mR = r.R; S.man = r.analysis; S.bufB = makeBuf(r.L, r.R);
    S.dirty = false; updateDirty(); renderAll();
    const warn = r.rest && r.rest.quiet ? ' هشدار: فایل تقریباً ساکت است و بلند نشد.' : r.rest && r.rest.gainCapped ? ' هشدار: هدف لودنس با سقف گین ۳۰ dB شدنی نبود؛ لودنس نهایی پایین‌تر از هدف است.' : '';
    setStatus('انجام شد در ' + (r.ms / 1000).toFixed(1) + ' ثانیه. حالا اصلی و مسترشده را با لودنس برابر مقایسه کن.' + warn, 1);
    if (wasPlaying) { S.offset = pos; startPlay(); }
    $('saveBtn').disabled = false;
  } catch (e) { setStatus('پردازش ناموفق بود: ' + e.message, 0); }
  S.busy = false; $('masterBtn').disabled = false;
}

/* ---- جدول اندازه‌گیری‌ها ---- */
function row(label, a, b, hint, cls) {
  const tr = document.createElement('tr');
  const mk = (txt, c) => { const td = document.createElement('td'); if (c) td.className = c; td.textContent = txt; return td; };
  const th = mk(label); const tdA = document.createElement('td'), tdB = document.createElement('td');
  for (const [td, v] of [[tdA, a], [tdB, b]]) { td.className = 'val'; const s = document.createElement('span'); s.className = 'num'; s.textContent = v; td.appendChild(s); }
  if (cls) tdB.classList.add(cls);
  tr.append(th, tdA, tdB, mk(hint, 'muted small'));
  return tr;
}
function renderMeters() {
  const A = S.an, M = S.man, body = $('meters'); body.textContent = '';
  const m = (f, d) => (M ? f(M) : '—');
  const tpCls = M ? (M.tp <= -0.9 ? 'st-good' : M.tp <= -0.3 ? 'st-warn' : 'st-bad') : '';
  const clipA = A.clipRuns >= 5 ? A.clipRuns + ' مورد' : (A.clip > 0 ? A.clip + ' نمونه' : 'ندارد');
  body.append(
    row('لودنس یکپارچه', fmt(A.lufs) + ' LUFS', M ? fmt(M.lufs) + ' LUFS' : '—', 'میانگین کل آهنگ'),
    row('لودنس کوتاه‌مدت (بیشینه)', fmt(A.stMax) + ' LUFS', M ? fmt(M.stMax) + ' LUFS' : '—', 'اوج‌ترین بخش سه‌ثانیه‌ای'),
    row('گستره لودنس (LRA)', fmt(A.lra) + ' LU', M ? fmt(M.lra) + ' LU' : '—', 'کمتر یعنی فشرده‌تر'),
    row('True Peak', fmt(A.tp) + ' dBTP', M ? fmt(M.tp) + ' dBTP' : '—', 'برای استریمینگ زیر ⁦−1⁩', tpCls),
    row('نسبت پیک به لودنس (PLR)', fmt(A.plr) + ' dB', M ? fmt(M.plr) + ' dB' : '—', 'زیر 8 یعنی خیلی فشرده'),
    row('همبستگی استریو', fmt(A.corr, 2), M ? fmt(M.corr, 2) : '—', 'نزدیک 1 مونو‌سازگار است'),
    row('پهنای باند', A.cut > 0 ? fmt(A.cut / 1000) + ' kHz' : 'کامل', M ? (M.cut > 0 ? fmt(M.cut / 1000) + ' kHz' : 'کامل') : '—', 'بالاتر از آن تقریباً صدایی نیست'),
    row('ترکیدگی (کلیپ)', clipA, M ? (M.clip > 0 ? M.clip + ' نمونه' : 'ندارد') : '—', M && M.clip > 0 ? 'سقف را پایین‌تر بیاور' : 'بدون اعوجاج دیجیتال', M && M.clip > 0 ? 'st-bad' : '')
  );
}
/* ---- پیش‌بینی نرمال‌سازی پلتفرم‌ها ---- */
const PLATS = [
  { n: 'Spotify', t: -14, why: 'هدف رسمی ⁦−14 LUFS⁩' },
  { n: 'YouTube', t: -14, why: 'حدود ⁦−14 LUFS⁩، فقط کاهش' },
  { n: 'Apple Music', t: -16, why: 'حدود ⁦−16 LUFS⁩، رقم غیررسمی' },
  { n: 'Tidal / Amazon', t: -14, why: 'نزدیک ⁦−14 LUFS⁩' }
];
function renderPlats() {
  const box = $('plats'); box.textContent = '';
  const L = S.man ? S.man.lufs : S.an.lufs;
  for (const p of PLATS) {
    const d = p.t - L, row = document.createElement('div'); row.className = 'plat-row';
    const n = document.createElement('div'); n.textContent = p.n;
    const v = document.createElement('div'), s = document.createElement('span'); s.className = 'num pill';
    let txt, cls;
    if (Math.abs(d) < 0.6) { txt = 'بدون تغییر'; cls = 'st-good'; }
    else if (d < 0) { txt = (d).toFixed(1).replace('-', '−') + ' dB'; cls = 'st-warn'; }
    else { txt = '+' + d.toFixed(1) + ' dB'; cls = 'muted'; }
    s.textContent = txt; s.className += ' ' + cls; v.appendChild(s);
    const w = document.createElement('div'); w.className = 'why small muted'; w.textContent = p.why;
    row.append(n, v, w); box.appendChild(row);
  }
}
function renderAll() { renderMusicInfo(); $('timeLbl').textContent = fmtT(currentPos()) + ' / ' + fmtT(S.an.duration); renderMeters(); renderPlats(); renderReport(); drawWave(); drawSpec(); drawLT(); updateMatchNote(); }

/* ===== بخش ۳: رسم موج و طیف ===== */
const cssv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function fitCanvas(cv) {
  const r = cv.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.direction = 'ltr'; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}
const dbLin = (d) => Math.pow(10, d / 20);

function drawWave() {
  const cv = $('wave'); if (!S.an) return;
  const { g, w, h } = fitCanvas(cv), mid = h / 2, amp = mid * 0.94;
  const ca = cssv('--wave-a'), cb = cssv('--wave-b'), grid = cssv('--grid'), ink2 = cssv('--ink-2');
  g.lineWidth = 1; g.strokeStyle = grid; g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(w, mid + 0.5); g.stroke();
  const paint = (wv, col, alpha) => {
    const B = wv.min.length; g.globalAlpha = alpha; g.fillStyle = col;
    const bw = w / B;
    for (let i = 0; i < B; i++) {
      const y1 = mid - wv.max[i] * amp, y2 = mid - wv.min[i] * amp;
      g.fillRect(i * bw, y1, Math.max(1, bw + 0.5), Math.max(1, y2 - y1));
    }
    g.globalAlpha = 1;
  };
  const gradW = g.createLinearGradient(0, 0, 0, h); gradW.addColorStop(0, cssv('--ember') || cb); gradW.addColorStop(0.5, cb); gradW.addColorStop(1, cssv('--ember') || cb);
  if (S.man) paint(S.man.wave, gradW, 0.9);
  paint(S.an.wave, ca, S.man ? 0.9 : 0.95);
  // خط سقف True Peak
  const ceil = S.P ? S.P.ceiling : -1, yc = mid - dbLin(ceil) * amp;
  g.setLineDash([4, 4]); g.strokeStyle = ink2; g.globalAlpha = 0.7; g.beginPath();
  g.moveTo(0, yc); g.lineTo(w, yc); g.moveTo(0, h - yc); g.lineTo(w, h - yc); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  g.fillStyle = ink2; g.font = '11px ' + cssv('--font-num'); g.textAlign = 'left';
  g.fillText(ceil.toFixed(1) + ' dBTP', 6, Math.max(11, yc - 4));
  // سر پخش
  const dur = S.an.duration, x = clamp(currentPos() / dur, 0, 1) * w;
  g.strokeStyle = cssv('--ink'); g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
}

const TARGET_UI = [-9, -3, 0, 1, 0.5, 0, -2, -4.5, -7.5, -12], OCT_UI = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
function normOctUI(o) { let m = 0; for (let i = 2; i <= 7; i++) m += o[i]; m /= 6; return o.map((v) => v - m); }
function normThird(sp) {
  let s = 0, c = 0; for (let i = 0; i < sp.fc.length; i++) if (sp.fc[i] >= 125 && sp.fc[i] <= 4000) { s += sp.db[i]; c++; }
  const m = c ? s / c : 0; return sp.db.map((v) => v - m);
}
function drawSpec() {
  const cv = $('spec'); if (!S.an) return;
  const { g, w, h } = fitCanvas(cv), padL = 38, padR = 10, padT = 10, padB = 24;
  const x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const fx = (f) => x0 + (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * (x1 - x0);
  const YMIN = -75, YMAX = 15, fy = (d) => y1 - (clamp(d, YMIN, YMAX) - YMIN) / (YMAX - YMIN) * (y1 - y0);
  const grid = cssv('--grid'), ink2 = cssv('--ink-2');
  g.font = '11px ' + cssv('--font-num'); g.fillStyle = ink2; g.strokeStyle = grid; g.lineWidth = 1; g.textAlign = 'right';
  for (let d = YMIN + 5; d <= YMAX; d += 10) { const y = Math.round(fy(d)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.fillText(String(d).replace('-', '−'), x0 - 5, y + 4); }
  g.textAlign = 'center';
  for (const f of [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
    const x = Math.round(fx(f)) + 0.5; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke();
    g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), x, h - 8);
  }
  const line = (fc, db, col, width, dash) => {
    g.beginPath(); g.setLineDash(dash || []); g.strokeStyle = col; g.lineWidth = width;
    for (let i = 0; i < fc.length; i++) { const x = fx(fc[i]), y = fy(db[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke(); g.setLineDash([]);
  };
  // هدف: با میان‌یابی ساده روی نقاط اکتاو (همتراز با نرمال‌سازی طیف)
  const tgt = normOctUI(S.refOct || TARGET_UI);
  line(OCT_UI, tgt, cssv('--target'), 1.8, [6, 4]);
  line(S.an.spec.fc, normThird(S.an.spec), cssv('--wave-a'), 2);
  const mainSp = S.man ? S.man.spec : S.an.spec, mainDb = normThird(mainSp);
  const gx = g.createLinearGradient(x0, 0, x1, 0);
  gx.addColorStop(0, cssv('--red') || '#ff2d3f'); gx.addColorStop(0.5, cssv('--ember') || '#ff7a1f'); gx.addColorStop(1, cssv('--violet') || '#a35bff');
  g.beginPath(); mainSp.fc.forEach((f, i) => { const x = fx(f), y = fy(mainDb[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  g.lineTo(fx(mainSp.fc[mainSp.fc.length - 1]), y1); g.lineTo(fx(mainSp.fc[0]), y1); g.closePath();
  g.save(); g.fillStyle = gx; g.globalAlpha = 0.34; g.fill(); g.restore();
  g.save(); g.shadowColor = cssv('--red') || '#ff2d3f'; g.shadowBlur = 10; line(mainSp.fc, mainDb, gx, 2.6); g.restore();
  $('specNote').textContent = S.refOct ? 'منحنی زرد طیف آهنگ مرجع توست.' : 'منحنی هدف یک مرجع عمومی برای موسیقی پاپ و راک است و قانون نیست. ژانر و سلیقه‌ات مهم‌تر است.';
}

/* ---- لودنس کوتاه‌مدت در طول زمان (پنجره ۳ ثانیه‌ای، گام ۰٫۱ ثانیه) ---- */
function drawLT() {
  const cv = $('lt'); if (!S.an || !S.an.st || !S.an.st.length) return;
  const { g, w, h } = fitCanvas(cv), padL = 38, padR = 10, padT = 8, padB = 22, x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const A = S.an.st, M = S.man && S.man.st && S.man.st.length ? S.man.st : null, dur = S.an.duration, tg = S.P ? S.P.target : -14;
  let lo = Infinity, hi = -Infinity;
  for (const arr of [A, M]) if (arr) for (let i = 0; i < arr.length; i += 3) { const v = arr[i]; if (v > -60) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (!isFinite(lo)) { lo = -40; hi = -10; }
  lo = Math.min(lo, tg - 6); hi = Math.max(hi, tg + 3);
  const YMIN = Math.floor((lo - 2) / 5) * 5, YMAX = Math.ceil((hi + 1) / 5) * 5;
  const fx = (t) => x0 + clamp(t / dur, 0, 1) * (x1 - x0), fy = (v) => y1 - (clamp(v, YMIN, YMAX) - YMIN) / (YMAX - YMIN) * (y1 - y0);
  const grid = cssv('--grid'), ink2 = cssv('--ink-2');
  g.font = '11px ' + cssv('--font-num'); g.fillStyle = ink2; g.strokeStyle = grid; g.lineWidth = 1; g.textAlign = 'right';
  for (let d = YMIN; d <= YMAX; d += 5) { const y = Math.round(fy(d)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.fillText(String(d).replace('-', '−'), x0 - 5, y + 4); }
  g.textAlign = 'center';
  const step = dur > 600 ? 120 : dur > 240 ? 60 : dur > 90 ? 30 : dur > 40 ? 10 : 5;
  for (let t = 0; t <= dur; t += step) { const x = Math.round(fx(t)) + 0.5; g.beginPath(); g.moveTo(x, y1); g.lineTo(x, y1 + 4); g.stroke(); g.fillText(fmtT(t), clamp(x, x0 + 8, x1 - 8), h - 6); }
  const line = (arr, col, width) => {
    g.beginPath(); g.strokeStyle = col; g.lineWidth = width; g.lineJoin = 'round'; let on = false;
    const stride = Math.max(1, Math.floor(arr.length / (x1 - x0)));
    for (let j = 0; j < arr.length; j += stride) { const v = arr[j]; if (v <= -69) { on = false; continue; } const x = fx(j * 0.1 + 1.5), y = fy(v); if (on) g.lineTo(x, y); else { g.moveTo(x, y); on = true; } }
    g.stroke();
  };
  g.setLineDash([6, 4]); g.strokeStyle = cssv('--target'); g.lineWidth = 1.6; g.beginPath(); g.moveTo(x0, fy(tg)); g.lineTo(x1, fy(tg)); g.stroke(); g.setLineDash([]);
  line(A, cssv('--wave-a'), 1.6);
  if (M) line(M, cssv('--wave-b'), 2);
  const x = fx(clamp(currentPos(), 0, dur)); g.strokeStyle = cssv('--ink'); g.lineWidth = 1; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke(); g.globalAlpha = 1;
}

/* ===== بخش ۵: زبانه‌ها و استودیو هارمونی وکال ===== */
