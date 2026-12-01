
/* ===== core.js ===== */
'use strict';
/* ===== منطق رابط، بخش ۱: وضعیت، Worker، بارگذاری و تحلیل ===== */
const $ = (id) => document.getElementById(id);
const S = {
  fs: 44100, L: null, R: null, name: '', isExample: true,
  an: null, mL: null, mR: null, man: null, refOct: null,
  P: null, preset: 'streaming', dirty: false, busy: false, ctx: null,
  bufA: null, bufB: null, which: 'B', playing: false, startAt: 0, offset: 0, src: null, gain: null, raf: 0
};
const fmt = (v, d = 1) => (isFinite(v) ? (Math.abs(v) < 0.05 && d > 0 ? 0 : v).toFixed(d) : '—');
const fmtT = (s) => { s = Math.max(0, s | 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ltr = (s) => '\u2066' + s + '\u2069';

/* ---- Worker پردازش DSP (فایل جدا: workers/audio-worker.js) ---- */
let worker = null, jobId = 0; const jobs = new Map();
function settleWorkerJobs(error) {
  for (const [id, job] of jobs) { jobs.delete(id); try { job.rej(error); } catch (_) { /* promise callback must not block cleanup */ } }
}
function invalidateWorker(instance, error) {
  // رویداد دیررس Worker قدیمی نباید نمونه‌ی جدید را از کار بیندازد.
  if (worker === instance) worker = null;
  try { instance.terminate(); } catch (_) { /* already terminated */ }
  settleWorkerJobs(error || new Error('ارتباط با موتور پردازش صوتی قطع شد.'));
}
function ensureWorker() {
  if (worker) return worker;
  const instance = new Worker('./workers/audio-worker.js');
  worker = instance;
  instance.onmessage = (ev) => {
    const m = ev && ev.data;
    if (!m || !Number.isInteger(m.id)) return;
    const j = jobs.get(m.id); if (!j) return;
    if (m.type === 'progress') { if (j.onp) { try { j.onp(m.p, m.t); } catch (_) { /* UI progress callback is non-fatal */ } } return; }
    jobs.delete(m.id);
    if (m.type === 'done') j.res(m.result);
    else if (m.type === 'error') j.rej(new Error(m.message || 'خطای پردازش صوتی'));
    else j.rej(new Error('پاسخ نامعتبر از موتور پردازش صوتی دریافت شد.'));
  };
  const fail = (e) => invalidateWorker(instance, new Error((e && e.message) || 'خطای ارتباط با موتور پردازش صوتی'));
  instance.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); fail(e); };
  instance.onmessageerror = () => fail(new Error('پاسخ موتور پردازش صوتی قابل خواندن نیست.'));
  return instance;
}
function callWorker(msg, transfer, onp) {
  return new Promise((res, rej) => {
    const id = ++jobId;
    jobs.set(id, { res, rej, onp });
    try { ensureWorker().postMessage(Object.assign({ id }, msg), transfer || []); }
    catch (error) { jobs.delete(id); rej(error instanceof Error ? error : new Error(String(error))); }
  });
}
function setStatus(t, p) {
  $('status').textContent = t || '';
  if (typeof p === 'number') $('progBar').style.width = Math.round(p * 100) + '%';
}

/* ---- آهنگ نمونه: ترکیب ساده‌ی کیک، باس، لید و های‌هت تا صفحه از ابتدا کار کند ---- */
function synthExample(fs, sec) {
  const N = Math.floor(fs * sec), L = new Float32Array(N), R = new Float32Array(N); let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
  const notes = [220, 261.63, 329.63, 293.66], TP = 2 * Math.PI;
  let ph1 = 0, ph2 = 0, phk = 0;
  for (let n = 0; n < N; n++) {
    const t = n / fs, beat = (t % 0.5) / 0.5, bar = Math.floor(t / 2) % 4, f0 = notes[bar];
    const kenv = Math.exp(-beat * 8); phk += TP * (45 + 90 * Math.exp(-beat * 22)) / fs;
    const kick = kenv * Math.sin(phk);
    const bass = 0.22 * Math.sin(TP * (f0 / 4) * t) * (0.6 + 0.4 * Math.exp(-((t % 0.5) / 0.5) * 3));
    ph1 += TP * f0 * (1 + 0.003 * Math.sin(t * 5)) / fs; ph2 += TP * f0 * 1.5 / fs;
    const lead = 0.09 * Math.sin(ph1) + 0.05 * Math.sin(2 * ph1) + 0.035 * Math.sin(ph2) + 0.02 * Math.sin(5 * ph1);
    const hat = 0.05 * rnd() * Math.exp(-(((t + 0.125) % 0.25) / 0.25) * 28);
    const snare = (((t / 0.5) | 0) % 2 === 1) ? 0.14 * rnd() * Math.exp(-beat * 12) : 0;
    L[n] = 0.32 * kick + bass + lead + hat + snare; R[n] = 0.32 * kick + bass + lead * 0.75 - hat + snare * 0.9;
  }
  for (let n = 0; n < N; n++) { L[n] *= 0.85; R[n] *= 0.85; }
  return [L, R];
}

/* ---- خواندن فایل: دیکد، تبدیل به استریو، تحلیل در Worker ---- */
function getCtx() {
  if (!S.ctx) { try { const C = window.AudioContext || window.webkitAudioContext; S.ctx = new C(); } catch (e) { S.ctx = null; } }
  return S.ctx;
}
/* decodeAudioData همیشه خروجی را به نرخ AudioContext بازنمونه می‌کند (مثلاً ۴۴٫۱ ← ۴۸ کیلوهرتز) و نرخ واقعی فایل از دست می‌رود.
   نرخ فایل از سرآیند WAV / FLAC / MP3 / OGG خوانده می‌شود تا با یک OfflineAudioContext هم‌نرخ دیکد شود. اگر نشناخت ۰ برمی‌گرداند. */
function sniffRate(ab) {
  const n = ab.byteLength, u = new Uint8Array(ab, 0, Math.min(n, 1 << 16)), dv = new DataView(ab, 0, Math.min(n, 1 << 16));
  const tag = (o, s) => { if (o < 0 || o + s.length > u.length) return false; for (let i = 0; i < s.length; i++) if (u[o + i] !== s.charCodeAt(i)) return false; return true; };
  if (tag(0, 'RIFF') && tag(8, 'WAVE')) { // WAV: بخش «fmt »
    for (let o = 12; o + 16 <= u.length;) {
      const sz = dv.getUint32(o + 4, true);
      if (tag(o, 'fmt ')) return dv.getUint32(o + 12, true);
      o += 8 + sz + (sz & 1);
    }
    return 0;
  }
  if (tag(0, 'fLaC')) return u.length > 21 ? (u[18] << 12) | (u[19] << 4) | (u[20] >> 4) : 0; // FLAC: STREAMINFO
  if (tag(0, 'OggS')) { // OGG: Vorbis نرخ را دارد؛ Opus همیشه ۴۸ کیلوهرتز دیکد می‌شود
    for (let o = 0; o < Math.min(u.length - 16, 512); o++) {
      if (tag(o, 'OpusHead')) return 48000;
      if (u[o] === 1 && tag(o + 1, 'vorbis')) return dv.getUint32(o + 12, true);
    }
    return 0;
  }
  let o = 0; // MP3: بعد از برچسب ID3 اولین قاب معتبر
  if (tag(0, 'ID3') && u.length > 10) o = 10 + (((u[6] & 127) << 21) | ((u[7] & 127) << 14) | ((u[8] & 127) << 7) | (u[9] & 127));
  const T = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  for (let i = o; i + 4 <= Math.min(n, o + 65536) && i + 4 <= u.length; i++) {
    if (u[i] === 0xFF && (u[i + 1] & 0xE0) === 0xE0) {
      const ver = (u[i + 1] >> 3) & 3, layer = (u[i + 1] >> 1) & 3, idx = (u[i + 2] >> 2) & 3;
      if (ver !== 1 && layer !== 0 && idx !== 3 && (u[i + 2] >> 4) !== 15) return T[ver][idx];
    }
  }
  return 0;
}
async function decodeToBuffer(file) {
  const ctx = getCtx(); if (!ctx) throw new Error('no audio');
  if (file.size > 250 * 1024 * 1024) throw new Error('big');
  const ab = await file.arrayBuffer(), rate = sniffRate(ab);
  const dec = (c, data) => new Promise((res, rej) => { const p = c.decodeAudioData(data, res, rej); if (p && p.catch) p.catch(rej); });
  const O = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (O && rate >= 8000 && rate <= 96000 && rate !== ctx.sampleRate) {
    try { return await dec(new O(1, 1, rate), ab.slice(0)); } catch (_) { /* نرخ پشتیبانی نشد؛ دیکد معمولی */ }
  }
  return dec(ctx, ab);
}
async function decodeFile(file) {
  const buf = await decodeToBuffer(file);
  const L = new Float32Array(buf.getChannelData(0));
  const R = buf.numberOfChannels > 1 ? new Float32Array(buf.getChannelData(1)) : new Float32Array(L);
  return { L, R, fs: buf.sampleRate };
}
let fileLoadSequence = 0;
async function loadFile(file) {
  if (!file) return;
  const sequence = ++fileLoadSequence;
  stopPlay(); setStatus('در حال خواندن فایل…', 0.02);
  try {
    const d = await decodeFile(file);
    if (sequence !== fileLoadSequence) return;
    if (d.L.length < d.fs * 2) { setStatus('فایل خیلی کوتاه است. حداقل دو ثانیه لازم است.'); return; }
    if (d.L.length > d.fs * 900) { setStatus('آهنگ بیشتر از ۱۵ دقیقه است. برای جلوگیری از پر شدن حافظه، فایل کوتاه‌تری را امتحان کن.', 0); return; }
    S.fs = d.fs; S.L = d.L; S.R = d.R; S.name = file.name; S.isExample = false;
    await afterLoad(sequence);
  } catch (e) { if (sequence === fileLoadSequence) setStatus(e && e.message === 'big' ? 'فایل بزرگ‌تر از ۲۵۰ مگابایت است و خوانده نمی‌شود.' : 'این فایل خوانده نشد. یک WAV، MP3 یا FLAC دیگر را امتحان کن.', 0); }
}
async function afterLoad(sequence) {
  S.mL = S.mR = S.man = null; S.bufA = S.bufB = null; S.offset = 0;
  $('fileName').textContent = S.isExample ? 'آهنگ نمونه' : S.name;
  $('exampleTag').hidden = !S.isExample;
  $('fileMeta').textContent = (S.fs / 1000) + ' kHz · ' + fmtT(S.L.length / S.fs);
  $('playBtn').disabled = true; $('masterBtn').disabled = true; $('saveBtn').disabled = true;
  setStatus('در حال تحلیل آهنگ…', 0.05);
  const aL = S.L.slice(), aR = S.R.slice();
  const analysis = await callWorker({ cmd: 'analyze', L: aL, R: aR, fs: S.fs }, [aL.buffer, aR.buffer], (p, t) => { if (sequence == null || sequence === fileLoadSequence) setStatus(t + '…', p * 0.9); });
  if (sequence != null && sequence !== fileLoadSequence) return;
  S.an = analysis;
  S.bufA = makeBuf(S.L, S.R);
  // پیشنهاد EQ بر پایه هدف عمومی یا مرجع
  applyPreset(S.preset, true);
  setRestoreDefaults(); rpAutoApply();
  renderAll(); S.dirty = false; updateDirty();
  $('playBtn').disabled = false; $('masterBtn').disabled = false;
  if (typeof window.MAS_onTrackReady === 'function') window.MAS_onTrackReady(); // مدیریت پروژه: تنظیمات ذخیره‌شده بعد از پریست و تنظیم خودکار اعمال می‌شود
  await runMaster();
}
function suggestEqLocal() {
  const oct = S.an.oct, ref = S.refOct;
  // هم‌ارز suggestEQ در Worker (تکرار کوچک برای پاسخ بدون رفت‌وبرگشت)
  const T = [-9, -3, 0, 1, 0.5, 0, -2, -4.5, -7.5, -12];
  const nm = (o) => { let m = 0; for (let i = 2; i <= 7; i++) m += o[i]; m /= 6; return o.map((v) => v - m); };
  const a = nm(oct), b = nm(ref || T), d = a.map((v, i) => b[i] - v);
  const cl = (v, m) => Math.max(-m, Math.min(m, v)), rd = (v) => Math.round(v * 0.7 * 2) / 2;
  return { ls: rd(cl(0.2 * d[0] + 0.4 * d[1] + 0.4 * d[2], 4)), lm: rd(cl((d[3] + d[4]) / 2, 3)), pr: rd(cl((d[6] + d[7]) / 2, 3)), hs: rd(cl((d[8] + d[9]) / 2, 4)) };
}
function setEq(e) {
  $('eqLow').value = e.ls; $('eqLowMid').value = e.lm; $('eqPres').value = e.pr; $('eqAir').value = e.hs; syncOutputs();
}
async function loadRef(file) {
  if (!file) return;
  try {
    setStatus('در حال تحلیل مرجع…', 0.05);
    const d = await decodeFile(file);
    const r = await callWorker({ cmd: 'analyze', L: d.L, R: d.R, fs: d.fs }, [d.L.buffer, d.R.buffer], (p) => setStatus('در حال تحلیل مرجع…', p));
    S.refOct = r.oct; $('refName').textContent = 'مرجع: ' + file.name;
    if (S.an) { setEq(suggestEqLocal()); markDirty(); drawSpec(); }
    setStatus('EQ بر اساس مرجع پیشنهاد شد.', 0);
  } catch (e) { setStatus('فایل مرجع خوانده نشد.', 0); }
}

/* ---- ساخت بافر پخش ---- */
function makeBuf(L, R) {
  const ctx = getCtx(); if (!ctx) return null;
  const b = ctx.createBuffer(2, L.length, S.fs);
  b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b;
}

/* ===== بخش ۲: کنترل‌ها، اجرای مسترینگ، جدول‌ها ===== */


/* ===== mastering.js ===== */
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


/* ===== report.js ===== */
'use strict';
/* ===== کارنامه‌ی آهنگ، تنظیم خودکار مستر و شبیه‌سازی سیستم‌های پخش =====
   بخش اول (بین دو نشانه) توابع خالص است و بدون مرورگر هم اجرا می‌شود (تست‌ها از همین بخش استفاده می‌کنند).
   بخش دوم رابط کاربری و اتصال به پخش است.
   همه‌ی نمره‌ها و پاسخ سیستم‌ها «مدل تقریبی»‌اند، نه اندازه‌گیری یک دستگاه واقعی. */

/* REPORT-PURE-BEGIN */
const RP_OCT = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const RP_TARGET = [-9, -3, 0, 1, 0.5, 0, -2, -4.5, -7.5, -12];
const rpC = (v, a, b) => Math.max(a, Math.min(b, v));
const rpL = (s) => '⁦' + s + '⁩';
const rpN = (v, d) => (isFinite(v) ? Math.abs(v).toFixed(d === undefined ? 1 : d) : '—');
const rpM = (v, d) => (v < 0 ? '−' : '') + rpN(v, d);
const rpS = (v, d) => (v < 0 ? '−' : v > 0 ? '+' : '') + rpN(v, d);
const rpPw = (db) => Math.pow(10, db / 10);
const rpDbOf = (p) => 10 * Math.log10(p + 1e-14);

/* ---------- ۱) فیلتر بایکوآد RBJ؛ همان فرمول‌هایی که BiquadFilterNode در WebAudio دارد ---------- */
function rpBiquad(type, f, q, gainDb, fs) {
  const w0 = 2 * Math.PI * f / fs, cw = Math.cos(w0), sw = Math.sin(w0), A = Math.pow(10, (gainDb || 0) / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass' || type === 'highpass') {
    const al = sw / (2 * q), hp = type === 'highpass';
    b0 = (hp ? 1 + cw : 1 - cw) / 2; b1 = hp ? -(1 + cw) : 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
  } else if (type === 'peaking') {
    const al = sw / (2 * q);
    b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
  } else { // lowshelf / highshelf با شیب S=1
    const sq = 2 * Math.sqrt(A) * (sw / 2) * Math.SQRT2;
    if (type === 'lowshelf') {
      b0 = A * ((A + 1) - (A - 1) * cw + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sq);
      a0 = (A + 1) + (A - 1) * cw + sq; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sq;
    } else {
      b0 = A * ((A + 1) + (A - 1) * cw + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sq);
      a0 = (A + 1) - (A - 1) * cw + sq; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sq;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function rpMagDb(x, f, fs) {
  fs = fs || 48000; const c = rpBiquad(x.type, x.f, x.q, x.g, fs), w = 2 * Math.PI * f / fs;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2, ni = -(c.b1 * s1 + c.b2 * s2), dr = 1 + c.a1 * c1 + c.a2 * c2, di = -(c.a1 * s1 + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di + 1e-30) + 1e-30);
}
function rpResp(list, f, fs) { let s = 0; for (const x of list) s += rpMagDb(x, f, fs); return s; }
/* وزن‌دهی A برای تخمین بلندی ادراکی */
function rpAw(f) {
  const f2 = f * f, ra = (12194 * 12194 * f2 * f2) / ((f2 + 20.6 * 20.6) * Math.sqrt((f2 + 107.7 * 107.7) * (f2 + 737.9 * 737.9)) * (f2 + 12194 * 12194));
  return 20 * Math.log10(ra) + 2;
}

/* ---------- ۲) سیستم‌های پخش (منحنی‌های نمونه‌ی رایج، نه اندازه‌گیری دستگاه شما) ----------
   filters: پاسخ کامل سیستم؛ expect: بخشی از آن که سازنده عمداً می‌دهد (مثل تقویت باس ماشین) و ایراد حساب نمی‌شود. */
const rpF = (type, f, q, g) => ({ type, f, q: q === undefined ? 0.707 : q, g: g || 0 });
const RP_SYSTEMS = [
  { id: 'studio', name: 'مانیتور استودیو', desc: 'مرجع بدون رنگ‌دهی؛ همان چیزی که با هدفون یا مانیتور خوب می‌شنوی.', filters: [], expect: [], mono: false, sat: 0 },
  { id: 'car', name: 'ضبط ماشین', desc: 'بلندگوهای درب، تویتر داشبورد و تقویت باس معمول کابین.', mono: false, sat: 0, noise: true,
    filters: [rpF('highpass', 38, 0.75), rpF('lowshelf', 90, 0.707, 5), rpF('peaking', 420, 0.9, -2), rpF('peaking', 3600, 1, 2.5), rpF('highshelf', 8500, 0.707, -3), rpF('lowpass', 15000, 0.7)],
    expect: [rpF('lowshelf', 90, 0.707, 4), rpF('peaking', 3600, 1, 1.5)] },
  { id: 'home', name: 'باند خانگی / هایفای', desc: 'بلندگوی کامل اتاق نشیمن با کمی تقویت باس از اثر اتاق.', mono: false, sat: 0,
    filters: [rpF('highpass', 42, 0.7), rpF('lowshelf', 80, 0.707, 2.5), rpF('peaking', 2500, 1, -1), rpF('highshelf', 10000, 0.707, -1.5), rpF('lowpass', 19000, 0.7)],
    expect: [rpF('lowshelf', 80, 0.707, 2)] },
  { id: 'desk', name: 'باند کامپیوتری کوچک', desc: 'دو بلندگوی ۲٫۰ کوچک روی میز؛ باس از حدود ۷۵ هرتز می‌افتد.', mono: false, sat: 0,
    filters: [rpF('highpass', 75, 1.1), rpF('peaking', 120, 1.4, 3), rpF('peaking', 2200, 1.2, 1.5), rpF('highshelf', 7000, 0.707, -2), rpF('lowpass', 16000, 0.7)], expect: [] },
  { id: 'bt', name: 'اسپیکر بلوتوثی', desc: 'اسپیکر قابل‌حمل: تقریباً مونو، باس تقویت‌شده و گرد شدن اوج‌ها.', mono: true, sat: 0.15,
    filters: [rpF('highpass', 80, 1.2), rpF('peaking', 120, 1.6, 3.5), rpF('peaking', 1500, 1, 2), rpF('highshelf', 6000, 0.707, -3), rpF('lowpass', 14000, 0.7)],
    expect: [rpF('peaking', 120, 1.6, 3)] },
  { id: 'phone', name: 'بلندگوی گوشی', desc: 'مونو و بدون باس زیر حدود ۳۰۰ هرتز، با قله‌ی تیز در ۳ تا ۴ کیلوهرتز.', mono: true, sat: 0.3,
    filters: [rpF('highpass', 320, 0.9), rpF('highpass', 320, 0.7), rpF('peaking', 1200, 1, 2), rpF('peaking', 3500, 1.6, 4), rpF('lowpass', 11000, 0.7)], expect: [] },
  { id: 'buds', name: 'ایرفون معمولی', desc: 'تنظیم رایج لوازم مصرفی: باس بیشتر و قله‌ی بالا در ۶ تا ۷ کیلوهرتز.', mono: false, sat: 0,
    filters: [rpF('lowshelf', 100, 0.707, 3), rpF('peaking', 3000, 1.1, 2), rpF('peaking', 6500, 3, 3), rpF('highshelf', 10000, 0.707, -2), rpF('lowpass', 17000, 0.7)],
    expect: [rpF('lowshelf', 100, 0.707, 3)] }
];
const rpSys = (id) => RP_SYSTEMS.find((s) => s.id === id) || RP_SYSTEMS[0];

/* صدای جاده: چگالی توان تخت تا ۱۰۰ هرتز، بعد افت ۶ دسی‌بل در هر اکتاو و از ۱٫۵ کیلوهرتز ۱۲ دسی‌بل؛ یعنی سطح هر باند اکتاو حدود ۳ تا ۹ دسی‌بل در هر اکتاو پایین می‌آید
   (نزدیک به طیف واقعی کابین). سطحش ۱۲ دسی‌بل زیر سطح کل برنامه است. */
const RP_ROAD_DB = -12;
function rpNoiseOct() {
  const P = new Array(10).fill(0);
  for (let k = 0; k < 10; k++) { const lo = RP_OCT[k] / Math.SQRT2, hi = RP_OCT[k] * Math.SQRT2; for (let f = lo; f < hi; f += 0.5) P[k] += 1 / ((1 + (f / 100) * (f / 100)) * (1 + (f / 1500) * (f / 1500))); }
  const tot = P.reduce((a, b) => a + b, 0); return P.map((p) => rpDbOf(p / tot));
}
function rpOctFromThirds(fc, db) {
  const P = new Array(10).fill(0);
  for (let i = 0; i < fc.length; i++) { const k = Math.round(Math.log2(fc[i] / 31.25)); if (k >= 0 && k < 10) P[k] += rpPw(db[i]); }
  return P.map(rpDbOf);
}

/* ---------- ۳) تحلیل یک آهنگ روی یک سیستم ---------- */
/* هسته: سطح هر اکتاو پس از عبور از سیستم (پایه همان A.oct است و فقط تغییر انرژی هر اکتاو از روی باندهای ریزتر اضافه می‌شود)
   و انحراف تعادل تُن نسبت به هدف (+ رنگ‌دهی مورد انتظار همان سیستم)، با وزن شنیدنی بودن هر باند. */
function rpSysCore(A, sys, refT) {
  const sp = A.spec, fc = sp.fc;
  const H = fc.map((f) => rpResp(sys.filters, f)), Ho = RP_OCT.map((f) => rpResp(sys.filters, f)), Eo = RP_OCT.map((f) => rpResp(sys.expect, f));
  const gb = new Array(10).fill(0), ga = new Array(10).fill(0);
  for (let i = 0; i < fc.length; i++) { const k = Math.round(Math.log2(fc[i] / 31.25)); if (k >= 0 && k < 10) { const pw = rpPw(sp.db[i]); gb[k] += pw; ga[k] += pw * rpPw(H[i]); } }
  const ob = A.oct && A.oct.length === 10 ? A.oct.slice() : rpOctFromThirds(fc, sp.db);
  const oa = ob.map((v, k) => v + (gb[k] > 0 ? rpDbOf(ga[k]) - rpDbOf(gb[k]) : Ho[k]));
  const Href = rpResp(sys.filters, 1000);
  const nb = (v) => { const m = (v[4] + v[5] + v[6]) / 3; return v.map((x) => x - m); };
  const na = nb(oa), nt = nb(refT.map((v, i) => v + Eo[i])), dev = na.map((v, i) => v - nt[i]);
  const w = Ho.map((h, i) => { const rel = h - Href; const a = rel >= -6 ? 1 : Math.max(0.1, 1 - (-6 - rel) / 8.9); return a * ((i === 0 || i === 9) ? 0.5 : 1); });
  let sw = 0, se = 0; for (let i = 0; i < 10; i++) { sw += w[i]; se += w[i] * dev[i] * dev[i]; }
  const grp = (x, y) => { let s = 0, ww = 0; for (let i = x; i <= y; i++) { s += w[i] * dev[i]; ww += w[i]; } return { v: ww ? s / ww : 0, w: ww / (y - x + 1) }; };
  return { H, Ho, Href, ob, oa, dev, w, rms: Math.sqrt(se / Math.max(1e-6, sw)), g: { bass: grp(1, 2), lowmid: grp(3, 4), pres: grp(6, 7), air: grp(8, 9) } };
}
function rpAnalyzeSystem(A, sys, o) {
  o = o || {}; const sp = A && A.spec; if (!sp || !sp.fc || !sp.fc.length) return null;
  const refT = o.refOct || RP_TARGET, fc = sp.fc, isRef = !sys.filters.length;
  const C = rpSysCore(A, sys, refT), R0 = isRef ? C : rpSysCore(A, RP_SYSTEMS[0], refT);
  const { H, Href, oa, ob } = C;
  const corner = (dir, drop) => { // پایین‌ترین/بالاترین فرکانسی که هنوز در محدوده‌ی «افت drop دسی‌بل» است
    if (dir < 0) { for (let f = 500; f >= 20; f /= Math.pow(2, 1 / 12)) if (rpResp(sys.filters, f) < Href - drop) return f; return 20; }
    for (let f = 2000; f <= 20000; f *= Math.pow(2, 1 / 12)) if (rpResp(sys.filters, f) < Href - drop) return f; return 20000;
  };
  const f3 = corner(-1, 3), f10 = corner(-1, 10), fh3 = corner(1, 3);
  // سهم انرژی آهنگ در ناحیه‌ای که سیستم بیش از ۱۰ دسی‌بل ضعیف‌تر می‌دهد
  let tot = 0, lost = 0; for (let i = 0; i < fc.length; i++) { const p = rpPw(sp.db[i]); tot += p; if (fc[i] < 1000 && H[i] < Href - 10) lost += p; }
  const lowShare = tot > 0 ? lost / tot : 0;
  // بلندی ادراکی (وزن A)
  let pa = 0, pb = 0; for (let i = 0; i < fc.length; i++) { const w = rpAw(fc[i]); pb += rpPw(sp.db[i] + w); pa += rpPw(sp.db[i] + H[i] + w); }
  const drop = rpDbOf(pa) - rpDbOf(pb);
  // سازگاری مونو
  const corr = isFinite(A.corr) ? rpC(A.corr, -1, 1) : 1, monoLoss = sys.mono ? Math.max(-30, 10 * Math.log10(Math.max(1e-3, (1 + corr) / 2))) : 0;
  // هارمونیک باس: انرژی ۱۵۰ تا ۷۰۰ هرتز نسبت به زیر ۱۸۰ هرتز
  const lowE = rpPw(ob[0]) + rpPw(ob[1]) + rpPw(ob[2]), harmE = rpPw(ob[3]) + rpPw(ob[4]), harmGap = rpDbOf(harmE) - rpDbOf(lowE);
  // پوشانده شدن با صدای جاده
  let mask = null;
  if (sys.noise) {
    const nz = rpNoiseOct(), totA = rpDbOf(oa.reduce((s, v) => s + rpPw(v), 0));
    const margin = oa.map((v, i) => (v - totA) - (RP_ROAD_DB + nz[i]));
    let hi = -1; for (let k = 0; k <= 3; k++) if (margin[k] < 3) hi = k;
    mask = { margin, hiBand: hi, hz: hi >= 0 ? Math.round(RP_OCT[hi] * Math.SQRT2) : 0 };
  }
  // نمره: ایرادهای ذاتی خود آهنگ (تعادل تُن روی مرجع) فقط تا حدی روی همه‌ی سیستم‌ها اثر دارد؛ بقیه‌ی کسر فقط از اثر خود سیستم می‌آید
  const penBase = Math.min(35, 7 * Math.max(0, R0.rms - 2));
  let pen = 0.35 * penBase + (isRef ? 0 : Math.min(30, 6 * Math.max(0, C.rms - R0.rms)));
  const penLoss = Math.min(30, 60 * Math.max(0, lowShare - 0.3)); pen += penLoss;
  const harmBad = f3 > 110 && harmGap < -9; if (harmBad) pen += 8;
  const penMono = sys.mono ? Math.min(20, 6 * Math.max(0, -2 - monoLoss)) : 0; pen += penMono;
  let penMask = 0; if (mask) { for (let k = 0; k <= 2; k++) penMask += Math.max(0, Math.min(1, (6 - mask.margin[k]) / 6)) * 3; pen += penMask; }
  const score = Math.round(rpC(100 - pen, 0, 100));
  // یافته‌ها
  const nm = sys.name, fi = [];
  const add = (sev, text, tip) => fi.push({ sev, text, tip: tip || '' });
  if (f3 > 110) {
    add(lowShare > 0.55 ? 'bad' : 'warn', 'زیر حدود ' + rpL(Math.round(f3 / 5) * 5 + ' Hz') + ' تقریباً چیزی پخش نمی‌شود و حدود ' + rpL(Math.round(lowShare * 100) + '٪') + ' انرژی آهنگ در همین ناحیه است.', '');
    if (harmBad) add('bad', 'هارمونیک‌های باس (۱۵۰ تا ۷۰۰ هرتز) ضعیف‌اند، برای همین کیک و باس روی این سیستم تقریباً محو می‌شود.', 'کمی ساچوریشن «لامپی» یا هارمونیک باس اضافه کن تا باس با هارمونیک‌هایش شنیده شود.');
    else if (lowShare > 0.3) add('info', 'باس از راه هارمونیک‌ها شنیده می‌شود و جان کمی دارد، ولی گم نمی‌شود.', '');
  }
  // ایرادهای تُنی: روی مرجع همه نشان داده می‌شوند؛ روی بقیه‌ی سیستم‌ها فقط وقتی خود سیستم ایراد را بدتر کند
  const show = (k) => { const s = C.g[k], r = R0.g[k]; if (f3 > 110 && (k === 'bass' || k === 'lowmid')) return false; if (s.w < 0.6 || Math.abs(s.v) <= (k === 'air' ? 4 : 3.5)) return false; return isRef || Math.abs(s.v) - Math.abs(r.v) >= 1.5 || s.v * r.v < 0; };
  const sev = (v) => (Math.abs(v) > 6 ? 'bad' : 'warn'), at = isRef ? '' : ' روی ' + nm, worse = isRef ? '' : ' (این سیستم بدترش می‌کند)';
  if (show('bass')) { const v = C.g.bass.v; if (v > 0) add(sev(v), 'باس' + at + ' پُرتر از حد است (' + rpL(rpS(v) + ' dB') + ' نسبت به تعادل مناسب)؛ احتمال گنگی و بوم' + worse + '.', 'باس ۶۰ تا ۱۲۰ هرتز را در میکس کمی کم کن یا EQ باس مستر را منفی بگذار.'); else add(sev(v), 'باس' + at + ' کم‌جان است (' + rpL(rpS(v) + ' dB') + ')' + worse + '.', 'باس ۶۰ تا ۱۲۰ هرتز را در میکس کمی بیشتر کن.'); }
  if (show('lowmid')) { const v = C.g.lowmid.v; if (v > 0) add('warn', 'ناحیه‌ی ۲۵۰ تا ۷۰۰ هرتز' + at + ' پُر است (' + rpL(rpS(v) + ' dB') + ')؛ صدا مات و گرفته می‌شود' + worse + '.', 'حدود ۳۰۰ هرتز را کمی کم کن.'); else add('warn', 'بدنه‌ی صدا (۲۵۰ تا ۷۰۰ هرتز)' + at + ' کم است و توخالی به گوش می‌آید' + worse + '.', 'حدود ۳۰۰ هرتز را کمی بیشتر کن.'); }
  if (show('pres')) { const v = C.g.pres.v; if (v > 0) add(sev(v), 'ناحیه‌ی ۲ تا ۶ کیلوهرتز' + at + ' بلند می‌شود (' + rpL(rpS(v) + ' dB') + ')؛ صدا تیز است و گوش را خسته می‌کند' + worse + '.', 'کاهش زبری مستر یا یک EQ ملایم حدود ۳٫۵ کیلوهرتز کمک می‌کند.'); else add('warn', 'حضور و وضوح (۲ تا ۶ کیلوهرتز)' + at + ' کم است و وکال عقب می‌افتد' + worse + '.', 'حدود ۳٫۵ کیلوهرتز را کمی بیشتر کن.'); }
  if (show('air')) { const v = C.g.air.v; if (v > 0) add('warn', 'بالاها (۸ کیلوهرتز به بالا)' + at + ' زیاد است و ریزه‌ی تیز شنیده می‌شود' + worse + '.', 'دی‌اسر یا کاهش «هوا» در مستر.'); else add('info', 'جزئیات بالا' + at + ' کم است و صدا تیره‌تر شنیده می‌شود' + worse + '.', ''); }
  if (sys.mono && monoLoss < -2) add(monoLoss < -4 ? 'bad' : 'warn', 'در مونو حدود ' + rpL(rpN(monoLoss) + ' dB') + ' افت می‌کند؛ بخشی از صدا با هم‌فازی ضعیف خنثی می‌شود.', 'عرض استریو و افکت‌های استریویی را کمتر کن و با «شنیدن مونو» بسنج.');
  if (mask && mask.hiBand >= 0) add(mask.margin[0] < 0 ? 'warn' : 'info', 'با صدای جاده (حدود ۱۰۰ کیلومتر در ساعت) زیر ' + rpL(mask.hz + ' Hz') + ' صدا تقریباً زیر نویز می‌رود.', '');
  if (Math.abs(drop) >= 3 && !isRef) add('info', 'کل صدا حدود ' + rpL(rpN(drop) + ' dB') + (drop < 0 ? ' آرام‌تر' : ' بلندتر') + ' از مرجع شنیده می‌شود (در پخش شبیه‌سازی‌شده بلندی برابر می‌شود تا فقط تُن را مقایسه کنی).', '');
  const sevRank = { bad: 0, warn: 1, info: 2, ok: 3 };
  if (!fi.some((x) => x.sev === 'bad' || x.sev === 'warn')) {
    const inherent = ['bass', 'lowmid', 'pres', 'air'].some((k) => R0.g[k].w >= 0.6 && Math.abs(R0.g[k].v) > (k === 'air' ? 4 : 3.5));
    fi.unshift(isRef ? { sev: 'ok', text: 'تعادل تُن نزدیک به هدف است.', tip: '' }
      : inherent ? { sev: 'info', text: 'ایراد تعادل تُن آهنگ (که در کارنامه آمده) روی ' + nm + ' هم می‌ماند، ولی این سیستم بدترش نمی‌کند.', tip: '' }
        : { sev: 'ok', text: 'تعادل آهنگ روی ' + nm + ' خوب حفظ می‌شود.', tip: '' });
  }
  fi.sort((a, b) => sevRank[a.sev] - sevRank[b.sev]);
  return { id: sys.id, score, drop, f3, f10, fh3, lowShare, monoLoss, harmGap, rms: C.rms, rmsRef: R0.rms, dev: C.dev, w: C.w, ob, oa, H, mask, findings: fi.slice(0, 5) };
}

/* ---------- ۴) کارنامه‌ی آهنگ (نمره‌ی ۰ تا ۱۰۰ و پنج زیرنمره) ---------- */
function rpGrade(s) { return s >= 90 ? 'آماده‌ی انتشار' : s >= 80 ? 'خیلی خوب' : s >= 65 ? 'خوب، با چند نکته' : s >= 50 ? 'نیاز به کار' : 'مشکل جدی'; }
function rpScoreTrack(A, o) {
  o = o || {}; if (!A) return null;
  const target = o.target !== undefined ? o.target : -14, refOct = o.refOct || RP_TARGET, parts = [], issues = [];
  const add = (id, name, w, score, note) => parts.push({ id, name, w, score: Math.round(rpC(score, 0, 100)), note });
  const iss = (part, sev, text, tip) => issues.push({ part, sev, text, tip: tip || '' });
  const tl = rpL(rpM(target) + ' LUFS');
  // لودنس
  const dL = A.lufs - target, aL = Math.abs(dL), sL = aL <= 1 ? 100 : 100 - 9 * (aL - 1), lufsTxt = rpL(rpM(A.lufs) + ' LUFS');
  if (!isFinite(A.lufs)) add('loud', 'بلندی', 0.22, 0, 'آهنگ ساکت است');
  else {
    add('loud', 'بلندی', 0.22, sL, aL <= 1 ? 'بلندی ' + lufsTxt + '، روی هدف' : 'بلندی ' + lufsTxt + '، ' + rpN(aL) + ' dB ' + (dL < 0 ? 'کمتر' : 'بیشتر') + ' از هدف');
    if (dL < -1) iss('loud', aL > 5 ? 'bad' : 'warn', 'آهنگ ' + rpN(aL) + ' دسی‌بل از هدف (' + tl + ') آرام‌تر است و کنار آهنگ‌های دیگر ضعیف شنیده می‌شود.', 'مسترینگ بلندی را به هدف می‌رساند.');
    else if (dL > 1) iss('loud', aL > 4 ? 'bad' : 'warn', 'آهنگ ' + rpN(aL) + ' دسی‌بل از هدف (' + tl + ') بلندتر است؛ پلتفرم‌ها صدا را پایین می‌آورند و این بلندی فایده‌ای ندارد.', 'مسترینگ بلندی را به هدف برمی‌گرداند.');
  }
  // دینامیک
  const plr = A.plr, lra = A.lra;
  const sP = !isFinite(plr) ? 50 : plr >= 9 && plr <= 15 ? 100 : plr < 9 ? 100 - 14 * (9 - plr) : 100 - 5 * (plr - 15);
  const sR = !isFinite(lra) ? 100 : lra >= 3 && lra <= 10 ? 100 : lra < 3 ? 100 - 20 * (3 - lra) : 100 - 6 * (lra - 10);
  add('dyn', 'دینامیک', 0.22, 0.75 * sP + 0.25 * rpC(sR, 0, 100), isFinite(plr) ? (plr < 6 ? 'به‌شدت فشرده' : plr < 9 ? 'فشرده' : plr <= 15 ? 'دینامیک سالم' : 'دینامیک زیاد') + ' (PLR ' + rpL(rpN(plr) + ' dB') + ')' : '—');
  if (isFinite(plr) && plr < 9) iss('dyn', plr < 6 ? 'bad' : 'warn', 'آهنگ از قبل فشرده است (PLR ' + rpL(rpN(plr) + ' dB') + ')؛ ضربه‌ها له شده‌اند و پلتفرم‌ها هم بلندیش را پایین می‌آورند.', 'مسترینگ دینامیک را برنمی‌گرداند. اگر ممکن است لیمیتر یا کلیپر میکس را کمتر بگیر.');
  else if (isFinite(plr) && plr > 15) iss('dyn', 'info', 'دینامیک خیلی زیاد است (PLR ' + rpL(rpN(plr) + ' dB') + ')؛ بخش‌های آرام کنار بخش‌های بلند گم می‌شوند.', 'کمپرسور ملایم مولتی‌باند مستر کمک می‌کند.');
  if (isFinite(lra) && lra > 12) iss('dyn', 'info', 'بلندی بین بخش‌های آهنگ خیلی فرق می‌کند (LRA ' + rpL(rpN(lra) + ' LU') + ').', 'برای پخش در ماشین و گوشی کمی فشرده‌سازی لازم است.');
  // تعادل تُن
  if (A.oct && A.oct.length === 10) {
    const nm = (v) => { let m = 0; for (let i = 2; i <= 7; i++) m += v[i]; m /= 6; return v.map((x) => x - m); };
    const a = nm(A.oct), b = nm(refOct), d = a.map((x, i) => x - b[i]);
    let se = 0, sw = 0; d.forEach((x, i) => { const w = (i === 0 || i === 9) ? 0.5 : 1; se += w * x * x; sw += w; });
    const rms = Math.sqrt(se / sw), who = o.refOct ? 'نسبت به آهنگ مرجع' : 'نسبت به تعادل معمول';
    add('tone', 'تعادل تُن', 0.24, 100 - 8 * Math.max(0, rms - 1.5), rms < 2.5 ? 'تعادل نزدیک به هدف است' : rms < 4 ? 'کمی انحراف ' + who : 'انحراف زیاد ' + who);
    const g = (x, y) => { let s = 0; for (let i = x; i <= y; i++) s += d[i]; return s / (y - x + 1); };
    const bass = g(0, 2), lm = g(3, 4), pr = g(6, 7), air = g(8, 9), sv = (v) => (Math.abs(v) > 6 ? 'bad' : 'warn');
    const eqTip = 'EQ مستر تا حدود ۴ دسی‌بل اصلاح می‌کند؛ انحراف بیشتر را بهتر است در میکس درست کنی.';
    if (bass > 3.5) iss('tone', sv(bass), 'باس و ساب از حد معمول پُرتر است (' + rpL(rpS(bass) + ' dB') + ')؛ روی بلندگوی کوچک و ماشین گنگ می‌شود.', eqTip);
    else if (bass < -3.5) iss('tone', sv(bass), 'باس کم‌جان است (' + rpL(rpS(bass) + ' dB') + ').', eqTip);
    if (lm > 3.5) iss('tone', 'warn', 'ناحیه‌ی ۲۵۰ تا ۷۰۰ هرتز پُر است (' + rpL(rpS(lm) + ' dB') + ')؛ صدا گرفته و مات می‌شود.', eqTip);
    else if (lm < -3.5) iss('tone', 'warn', 'بدنه‌ی صدا کم است و توخالی شنیده می‌شود.', eqTip);
    if (pr > 3.5) iss('tone', sv(pr), 'ناحیه‌ی ۲ تا ۶ کیلوهرتز بلند است (' + rpL(rpS(pr) + ' dB') + ')؛ ممکن است تیز و خسته‌کننده باشد.', 'کاهش زبری و EQ حضور مستر کمک می‌کند.');
    else if (pr < -3.5) iss('tone', 'warn', 'حضور و وضوح (۲ تا ۶ کیلوهرتز) کم است و وکال عقب می‌افتد.', eqTip);
    if (air > 4) iss('tone', 'warn', 'بالاها (۸ کیلوهرتز به بالا) زیاد است و ریزه‌ی تیز شنیده می‌شود.', 'کاهش «هوا» یا کاهش زبری.');
    else if (air < -4) iss('tone', 'info', 'بالاها کم است و صدا تیره یا خفه به نظر می‌رسد.', 'بازسازی روشنی و «هوا» در مستر کمک می‌کند، ولی جزئیات واقعی را برنمی‌گرداند.');
  }
  // استریو
  const corr = isFinite(A.corr) ? A.corr : 1, wd = isFinite(A.widthDb) ? A.widthDb : -20;
  let sS = corr >= 0.6 ? 100 : corr >= 0 ? 50 + 83 * corr : Math.max(0, 50 + 100 * corr);
  if (wd > -3) sS -= 15; if (Math.abs(A.dc || 0) > 0.01) sS -= 10;
  add('stereo', 'استریو و مونو', 0.12, sS, corr >= 0.6 ? 'سازگار با مونو' : corr >= 0.2 ? 'کمی عرض زیاد، هنوز مونو‌پذیر' : 'خطر خنثی شدن در مونو');
  if (corr < 0.2) iss('stereo', corr < 0 ? 'bad' : 'warn', 'همبستگی استریو ' + rpL(rpN(corr, 2)) + ' است؛ روی بلندگوی مونو (گوشی، بلوتوث) بخشی از صدا کم می‌شود یا از بین می‌رود.', 'عرض استریو را کمتر کن و با «شنیدن مونو» گوش بده.');
  if (Math.abs(A.dc || 0) > 0.01) iss('stereo', 'warn', 'آفست DC دارد و اوج‌ها را بی‌دلیل بالا می‌برد.', 'مستر آن را حذف می‌کند.');
  // سلامت فنی
  // روی نسخه‌ی مسترشده، سقف لیمیتر «سطح صاف» می‌سازد که آشکارساز ترکیدگی را گول می‌زند؛ پس آنجا فقط نمونه‌های رد شده از سقف دیجیتال شمرده می‌شوند
  let pn = 0; const runs = o.mastered ? 0 : (A.clipRuns || 0), over = o.mastered ? (A.clip || 0) : 0;
  if (runs >= 50) pn += 45; else if (runs >= 5) pn += 25; else if (runs >= 1) pn += 8;
  if (over > 0) pn += over >= 50 ? 40 : 20;
  if (A.tp > 0) pn += 25; else if (A.tp > -0.5) pn += 12; else if (A.tp > -0.9) pn += 5;
  if (A.cut > 0) pn += A.cut >= 16000 ? 0 : A.cut >= 12000 ? 10 : 25;
  add('tech', 'سلامت فنی', 0.2, 100 - pn, runs >= 5 || over > 0 ? 'ترکیدگی دیجیتال دارد' : A.tp > -0.9 ? 'پیک بالاتر از ' + rpL('−1 dBTP') : A.cut > 0 && A.cut < 16000 ? 'پهنای باند محدود' : 'بدون ترکیدگی و بدون برش');
  if (runs >= 5) iss('tech', runs >= 50 ? 'bad' : 'warn', 'حدود ' + runs + ' نقطه ترکیده (کلیپ) پیدا شد.', 'ترمیم کلیپ مستر روشن می‌شود؛ بهتر است ورودی را با هدروم بیشتر بگیری.');
  if (over > 0) iss('tech', 'bad', over + ' نمونه‌ی خروجی به سقف دیجیتال خورده و ترکیده است.', 'سقف True Peak را پایین‌تر بیاور.');
  if (A.tp > -0.9) iss('tech', A.tp > 0 ? 'bad' : 'warn', 'پیک واقعی ' + rpL(rpM(A.tp) + ' dBTP') + ' است و بعد از تبدیل به MP3/AAC ممکن است اعوجاج بدهد.', 'مستر سقف را روی ' + rpL('−1 dBTP') + ' می‌گذارد.');
  if (A.cut > 0 && A.cut < 16000) iss('tech', A.cut < 12000 ? 'warn' : 'info', 'صدا از حدود ' + rpL(rpN(A.cut / 1000) + ' kHz') + ' به بالا بریده شده؛ نشانه‌ی فایل فشرده یا کم‌کیفیت.', 'روشنی بازسازی می‌شود ولی جزئیات واقعی برنمی‌گردد.');
  // جمع‌بندی: میانگین وزنی، ولی ضعیف‌ترین بخش نمی‌گذارد نمره بیش از ۳۵ امتیاز از خودش بالاتر برود
  let tw = 0, ts = 0, lo = 100; for (const p of parts) { tw += p.w; ts += p.w * p.score; if (p.score < lo) lo = p.score; }
  const total = Math.round(Math.min(ts / tw, lo + 35));
  const rank = { bad: 0, warn: 1, info: 2 }, sc = {}; for (const p of parts) sc[p.id] = p.score;
  issues.sort((x, y) => (rank[x.sev] - rank[y.sev]) || (sc[x.part] - sc[y.part]));
  return { total, grade: rpGrade(total), parts, issues: issues.slice(0, 7), target };
}

/* ---------- ۵) تنظیم خودکار مستر از روی تحلیل ----------
   o.base: تنظیمات فعلی (هدف، سقف، رهایی، نوع گرما)، o.eq: پیشنهاد EQ ({ls,lm,pr,hs}). */
function rpAutoParams(A, o) {
  o = o || {}; const b = o.base || {}, why = [], p = {};
  const T = b.target !== undefined ? b.target : -14, plr = A.plr, lra = A.lra, clipped = (A.clipRuns || 0) >= 5, loud = T > -11;
  p.target = T; p.satType = b.satType || 'soft'; p.release = b.release !== undefined ? b.release : 120;
  p.ceiling = loud ? -1.5 : (b.ceiling !== undefined ? b.ceiling : -1);
  if (loud) why.push('هدف بلند است، پس سقف را روی ' + rpL('−1.5 dBTP') + ' گذاشتم تا بعد از تبدیل به MP3 اعوجاج نکند.');
  // کمپرسور و گرما بر پایه‌ی دینامیک فعلی
  let comp = !isFinite(plr) ? 0.4 : plr < 8 ? 0.1 : plr < 10 ? 0.25 : plr < 13 ? 0.4 : plr < 16 ? 0.5 : 0.65, sat = 0.12;
  if (isFinite(plr) && plr < 8) { sat = 0.04; why.push('آهنگ از قبل فشرده است (PLR ' + rpL(rpN(plr) + ' dB') + ')، پس کمپرسور و ساچوریشن را کم گذاشتم.'); }
  else if (isFinite(plr) && plr >= 16) why.push('دینامیک زیاد است (PLR ' + rpL(rpN(plr) + ' dB') + ')، پس کمپرسور را بیشتر گذاشتم.');
  else why.push('دینامیک سالم است، پس کمپرسور متوسط (' + comp.toFixed(2) + ') گذاشتم.');
  if (isFinite(lra) && lra > 12) { comp = Math.min(0.8, comp + 0.1); why.push('بلندی بین بخش‌ها زیاد فرق می‌کند، پس کمپرسور کمی بیشتر شد.'); }
  if (loud) { comp = Math.max(comp, 0.6); sat = Math.max(sat, 0.25); why.push('برای هدف بلند، کمپرسور و ساچوریشن بیشتر لازم است.'); }
  p.comp = Math.round(rpC(comp, 0, 1) * 20) / 20; p.sat = Math.round(sat * 50) / 50;
  // استریو
  const corr = isFinite(A.corr) ? A.corr : 1, wd = isFinite(A.widthDb) ? A.widthDb : -20;
  if (corr < 0.2) { p.width = corr < 0 ? 0.9 : 1; why.push('همبستگی استریو کم است (' + rpL(rpN(corr, 2)) + ')، پس عرض را زیاد نکردم تا در مونو نیفتد.'); }
  else if (corr > 0.85 && wd < -14) { p.width = 1.12; why.push('تصویر استریو باریک است، پس عرض را کمی باز کردم.'); }
  else p.width = b.width !== undefined ? b.width : 1.05;
  // ترمیم
  p.declip = clipped; if (clipped) why.push('حدود ' + A.clipRuns + ' نقطه ترکیده پیدا شد، پس ترمیم کلیپ روشن شد.');
  let air = 0, pr = 0;
  if (A.oct && A.oct.length === 10) {
    const nm = (v) => { let m = 0; for (let i = 2; i <= 7; i++) m += v[i]; m /= 6; return v.map((x) => x - m); };
    const d = nm(A.oct).map((x, i) => x - nm(o.refOct || RP_TARGET)[i]); air = (d[8] + d[9]) / 2; pr = (d[6] + d[7]) / 2;
  }
  if (A.cut > 0) { p.bright = 0.7; why.push('صدا از حدود ' + rpL(rpN(A.cut / 1000) + ' kHz') + ' بریده شده، پس بازسازی روشنی را بالا بردم.'); }
  else if (air < -3) { p.bright = 0.4; why.push('بالاها کم است، پس کمی روشنی اضافه شد.'); }
  else p.bright = 0.15;
  p.harsh = clipped || pr + air > 6 ? 0.3 : 0; if (p.harsh) why.push('برای کم کردن زبری و تیزی، کاهش زبری را کمی بالا بردم.');
  p.denoise = 0;
  if (o.eq) { p.eqLow = o.eq.ls; p.eqLowMid = o.eq.lm; p.eqPres = o.eq.pr; p.eqAir = o.eq.hs; if (o.eq.ls || o.eq.lm || o.eq.pr || o.eq.hs) why.push('EQ را از روی طیف آهنگ پیشنهاد دادم (حداکثر ' + rpL('±4 dB') + ').'); }
  return { p, why };
}
/* REPORT-PURE-END */

/* ===== بخش دوم: رابط کاربری کارنامه، تنظیم خودکار و پخش با سیستم شبیه‌سازی‌شده ===== */
const SYS = { id: 'studio', listen: false, road: false, chain: null, noise: null, res: {}, nbuf: null, nctx: null };
const RP_LV = (v) => (v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad');
const RP_SEV_ICON = { bad: '×', warn: '!', info: 'i', ok: '✓' };

function rpCur() { return S.which === 'B' && S.man ? S.man : S.an; }
function rpOpts() { const t = parseFloat($('target').value); return { target: isFinite(t) ? t : -14, refOct: S.refOct || null }; }

/* --- کارنامه --- */
function rpSetScore(id, sc, label) {
  const el = $(id), ring = el.querySelector('.ring'), lab = el.querySelector('.lab'), gr = el.querySelector('.gr');
  if (!sc) { el.hidden = true; return; }
  el.hidden = false; ring.style.setProperty('--v', String(sc.total)); ring.dataset.lv = RP_LV(sc.total);
  ring.querySelector('.num').textContent = String(sc.total); lab.textContent = label; gr.textContent = sc.grade;
}
function rpEl(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
function renderReport() {
  if (!S.an) return;
  const o = rpOpts(), A = rpScoreTrack(S.an, o), M = S.man ? rpScoreTrack(S.man, Object.assign({ mastered: true }, o)) : null;
  S.rep = { A, M };
  rpSetScore('scoreA', A, 'آهنگ اصلی'); rpSetScore('scoreB', M, 'مسترشده');
  const d = $('scoreDelta'); if (M) { const x = M.total - A.total; d.textContent = (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x); d.dataset.dir = x > 0 ? 'up' : x < 0 ? 'down' : 'same'; d.hidden = false; } else d.hidden = true;
  $('partsLegend').hidden = !M;
  const box = $('reportParts'); box.textContent = '';
  for (const p of A.parts) {
    const q = M && M.parts.find((x) => x.id === p.id), r = rpEl('div', 'part');
    const nm = rpEl('div', 'pn'); nm.append(rpEl('b', '', p.name), rpEl('span', 'small muted', (q || p).note));
    const bars = rpEl('div', 'bars'), b1 = rpEl('i', 'b1'), b2 = rpEl('i', 'b2'); b1.style.width = p.score + '%'; b1.dataset.lv = RP_LV(p.score);
    bars.append(b1); if (q) { b2.style.width = q.score + '%'; b2.dataset.lv = RP_LV(q.score); bars.append(b2); }
    const v = rpEl('div', 'pv'); v.append(rpEl('b', 'num', String((q || p).score))); if (q) v.append(rpEl('span', 'small muted', 'قبلاً ' + p.score));
    r.append(nm, bars, v); box.appendChild(r);
  }
  const ul = $('reportTips'); ul.textContent = '';
  const src = A.issues;
  if (!src.length) ul.appendChild(rpEl('li', 'iss ok', 'ایراد مهمی پیدا نشد.'));
  for (const it of src) {
    const before = A.parts.find((x) => x.id === it.part).score, after = M ? M.parts.find((x) => x.id === it.part).score : 0, fixed = !!M && after >= 80 && after >= before + 5;
    const li = rpEl('li', 'iss ' + (fixed ? 'ok' : it.sev));
    li.append(rpEl('span', 'ic', fixed ? '✓' : RP_SEV_ICON[it.sev]));
    const t = rpEl('div', 'it'); t.append(rpEl('span', '', it.text)); if (it.tip) t.append(rpEl('span', 'small muted', it.tip));
    if (fixed) t.append(rpEl('span', 'small fixed', 'با مسترینگ بهتر شد'));
    li.appendChild(t); ul.appendChild(li);
  }
  renderSystems();
}
function rpRenderWhy() {
  const ul = $('autoWhy'); ul.textContent = ''; const w = S.autoWhy || [];
  for (const t of w) ul.appendChild(rpEl('li', '', t));
  $('autoWhyWrap').hidden = !w.length;
}
/* تنظیم خودکار: از روی تحلیل، همه‌ی لغزنده‌ها را می‌چیند (بدون اجرای مسترینگ) */
function rpAutoApply() {
  if (!S.an) return null;
  const g = (id) => parseFloat($(id).value);
  const base = { target: g('target'), ceiling: g('ceiling'), release: g('release'), width: g('width'), satType: getSatType() };
  const r = rpAutoParams(S.an, { base, eq: suggestEqLocal(), refOct: S.refOct || null });
  for (const k of ['target', 'ceiling', 'release', 'comp', 'sat', 'width', 'bright', 'harsh', 'denoise', 'eqLow', 'eqLowMid', 'eqPres', 'eqAir']) {
    if (r.p[k] === undefined) continue; const el = $(k); el.value = clamp(r.p[k], parseFloat(el.min), parseFloat(el.max));
  }
  setSatType(r.p.satType); $('declip').checked = !!r.p.declip; syncOutputs();
  S.autoWhy = r.why; rpRenderWhy();
  if (typeof paintFaders === 'function') paintFaders();
  return r;
}
async function rpAutoMaster() { if (!S.an || S.busy) return; rpAutoApply(); await runMaster(); }

/* --- سیستم‌های پخش --- */
function buildSystems() {
  const box = $('sysChips'); box.textContent = '';
  for (const s of RP_SYSTEMS) {
    const id = 'sys_' + s.id, inp = document.createElement('input'); inp.type = 'radio'; inp.name = 'sysSel'; inp.id = id; inp.value = s.id; inp.checked = s.id === SYS.id;
    const lb = document.createElement('label'); lb.htmlFor = id; lb.className = 'sys-chip'; lb.dataset.id = s.id;
    lb.append(rpEl('span', 'nm', s.name), rpEl('span', 'sc num', '—'));
    inp.addEventListener('change', () => { SYS.id = s.id; renderSystems(); if (SYS.listen) routeSystem(S.playing); });
    box.append(inp, lb);
  }
}
function renderSystems() {
  if (!S.an || !$('sysChips').children.length) return;
  const cur = rpCur(), o = rpOpts(); SYS.res = {};
  let best = null, worst = null;
  for (const s of RP_SYSTEMS) {
    const r = rpAnalyzeSystem(cur, s, o); if (!r) continue; SYS.res[s.id] = r;
    const lb = $('sysChips').querySelector('label[data-id="' + s.id + '"]'), sc = lb.querySelector('.sc');
    sc.textContent = String(r.score); sc.dataset.lv = RP_LV(r.score);
    if (s.id !== 'studio') { if (!best || r.score > best.r.score) best = { s, r }; if (!worst || r.score < worst.r.score) worst = { s, r }; }
  }
  const sys = rpSys(SYS.id), r = SYS.res[sys.id]; if (!r) return;
  $('sysDesc').textContent = sys.desc;
  $('sysSum').textContent = best && worst ? 'بهترین ترجمه: ' + best.s.name + ' (' + best.r.score + ') · ضعیف‌ترین: ' + worst.s.name + ' (' + worst.r.score + ')' : '';
  $('roadRow').hidden = !sys.noise;
  const ul = $('sysFind'); ul.textContent = '';
  for (const f of r.findings) {
    const li = rpEl('li', 'iss ' + f.sev); li.append(rpEl('span', 'ic', RP_SEV_ICON[f.sev]));
    const t = rpEl('div', 'it'); t.append(rpEl('span', '', f.text)); if (f.tip) t.append(rpEl('span', 'small muted', f.tip)); li.appendChild(t); ul.appendChild(li);
  }
  $('sysVer').textContent = 'تحلیل روی نسخه‌ی ' + (cur === S.man ? 'مسترشده' : 'اصلی');
  drawSys(); rpBanner();
}
function drawSys() {
  const cv = $('sysCv'); if (!S.an || !cv) return; const cur = rpCur(), r = SYS.res[SYS.id], sys = rpSys(SYS.id); if (!r || !cur || !cur.spec) return;
  const { g, w, h } = fitCanvas(cv), padL = 34, padR = 10, padT = 10, padB = 22, x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const sp = cur.spec, fc = sp.fc; let off = 0, c = 0; for (let i = 0; i < fc.length; i++) if (fc[i] >= 500 && fc[i] <= 2000) { off += sp.db[i]; c++; } off = c ? off / c : 0;
  const base = sp.db.map((v) => v - off), aft = sp.db.map((v, i) => v + r.H[i] - off);
  let lo = Infinity, hi = -Infinity; for (let i = 0; i < fc.length; i++) { if (fc[i] < 40) continue; lo = Math.min(lo, base[i], aft[i]); hi = Math.max(hi, base[i], aft[i]); }
  const YMIN = Math.max(-60, Math.floor((lo - 2) / 10) * 10), YMAX = Math.min(25, Math.ceil((hi + 2) / 10) * 10);
  const fx = (f) => x0 + (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * (x1 - x0), fy = (d) => y1 - (clamp(d, YMIN, YMAX) - YMIN) / (YMAX - YMIN) * (y1 - y0);
  const grid = cssv('--grid'), ink2 = cssv('--ink-2');
  g.font = '11px ' + cssv('--font-num'); g.fillStyle = ink2; g.strokeStyle = grid; g.lineWidth = 1; g.textAlign = 'right';
  for (let d = YMIN; d <= YMAX; d += 10) { const y = Math.round(fy(d)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.fillText(String(d).replace('-', '−'), x0 - 5, y + 4); }
  g.textAlign = 'center';
  for (const f of [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) { const x = Math.round(fx(f)) + 0.5; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke(); g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), x, h - 7); }
  if (r.f10 > 60) { // ناحیه‌ای که سیستم بیش از ۱۰ دسی‌بل ضعیف می‌دهد
    g.fillStyle = 'rgba(255,93,82,.12)'; g.fillRect(x0, y0, fx(r.f10) - x0, y1 - y0); g.fillStyle = ink2; g.textAlign = 'left'; g.fillText('شنیده نمی‌شود', x0 + 6, y0 + 13);
  }
  const line = (arr, col, wd) => { g.beginPath(); g.strokeStyle = col; g.lineWidth = wd; g.lineJoin = 'round'; for (let i = 0; i < fc.length; i++) { const x = fx(fc[i]), y = fy(arr[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); };
  line(base, cssv('--wave-a'), 2);
  if (sys.filters.length) line(aft, cssv('--wave-b'), 2.6);
}

/* --- زنجیره‌ی پخش --- */
function rpSatCurve(a) { const n = 2048, c = new Float32Array(n), k = 1 + 2 * a; for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / k; } return c; }
function rpSoftClip() { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2)); } return c; }
function rpBuildChain(ctx, sys, o) {
  o = o || {}; const input = ctx.createGain();
  if (sys.mono) { input.channelCount = 1; input.channelCountMode = 'explicit'; input.channelInterpretation = 'speakers'; }
  let node = input; const nodes = [input];
  for (const f of sys.filters) {
    const b = ctx.createBiquadFilter(); b.type = f.type; b.frequency.value = f.f;
    if (f.type === 'highpass' || f.type === 'lowpass') b.Q.value = 20 * Math.log10(f.q); else if (f.type === 'peaking') b.Q.value = f.q;
    if (f.type === 'peaking' || f.type === 'lowshelf' || f.type === 'highshelf') b.gain.value = f.g;
    node.connect(b); node = b; nodes.push(b);
  }
  if (sys.sat > 0) { const ws = ctx.createWaveShaper(); ws.curve = rpSatCurve(sys.sat); ws.oversample = '2x'; node.connect(ws); node = ws; nodes.push(ws); }
  const trim = ctx.createGain(); trim.gain.value = Math.pow(10, (o.trimDb || 0) / 20); node.connect(trim); node = trim; nodes.push(trim);
  const safe = ctx.createWaveShaper(); safe.curve = rpSoftClip(); safe.oversample = '2x'; node.connect(safe); nodes.push(safe);
  return { input, output: safe, nodes };
}
function rpNoiseBuf(ctx) {
  if (SYS.nbuf && SYS.nctx === ctx) return SYS.nbuf;
  const rate = ctx.sampleRate, n = Math.round(rate * 4), fade = Math.round(rate * 0.05), b = ctx.createBuffer(1, n, rate), d = b.getChannelData(0);
  const a = 1 - 2 * Math.PI * 100 / rate, bb = 1 - Math.exp(-2 * Math.PI * 1500 / rate), x = new Float32Array(n + fade); let seed = 987654321, y = 0, z = 0, m = 0;
  for (let i = 0; i < n + fade + 4000; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; y = a * y + (seed / 4294967296 * 2 - 1); z += bb * (y - z); if (i >= 4000) x[i - 4000] = z; }
  // حلقه‌ی بی‌درز: ابتدای بافر با ادامه‌ی طبیعیِ انتهای آن (نمونه‌های n تا n+fade) هم‌توان محو می‌شود
  for (let i = 0; i < n; i++) { if (i < fade) { const t = i / fade; d[i] = x[i] * Math.sqrt(t) + x[n + i] * Math.sqrt(1 - t); } else d[i] = x[i]; m += d[i]; }
  m /= n; let e = 0; for (let i = 0; i < n; i++) { d[i] -= m; e += d[i] * d[i]; } const k = 1 / Math.sqrt(e / n); for (let i = 0; i < n; i++) d[i] *= k;
  SYS.nbuf = b; SYS.nctx = ctx; return b;
}
function rpNoiseGain() { const Leff = activeLufs() + 20 * Math.log10(Math.max(1e-6, matchGainLin())); return Math.pow(10, (Leff + 0.7 + RP_ROAD_DB) / 20); }
function rpStopNoise() { if (SYS.noise) { try { SYS.noise.src.stop(); } catch (e) {} try { SYS.noise.src.disconnect(); SYS.noise.gain.disconnect(); } catch (e) {} SYS.noise = null; } }
function rpUpdateNoise() { if (SYS.noise && S.ctx) SYS.noise.gain.gain.value = rpNoiseGain(); }
function rpDropChain() { rpStopNoise(); if (SYS.chain) { try { SYS.chain.output.disconnect(); } catch (e) {} try { SYS.chain.input.disconnect(); } catch (e) {} SYS.chain = null; } }
function sysActive() { return SYS.listen && SYS.id !== 'studio'; }
function routeSystem(playingNow) {
  const ctx = S.ctx; if (!ctx || !S.gain) return;
  rpDropChain(); try { S.gain.disconnect(); } catch (e) {}
  if (!sysActive()) { S.gain.connect(ctx.destination); rpBanner(); return; }
  const sys = rpSys(SYS.id), r = rpAnalyzeSystem(rpCur(), sys, rpOpts()), ch = rpBuildChain(ctx, sys, { trimDb: r ? clamp(-r.drop, -9, 9) : 0 });
  S.gain.connect(ch.input); ch.output.connect(ctx.destination); SYS.chain = ch;
  if (sys.noise && SYS.road && playingNow) {
    const src = ctx.createBufferSource(), gn = ctx.createGain(); src.buffer = rpNoiseBuf(ctx); src.loop = true; gn.gain.value = rpNoiseGain();
    src.connect(gn); gn.connect(ctx.destination); src.start(); SYS.noise = { src, gain: gn };
  }
  rpBanner();
}
function rpBanner() {
  const b = $('sysBanner'); if (!b) return; const on = sysActive(); b.hidden = !on;
  if (on) $('sysBannerTxt').textContent = 'شنیدن روی «' + rpSys(SYS.id).name + '»' + (SYS.road && rpSys(SYS.id).noise ? ' با صدای جاده' : '') + ' (شبیه‌سازی)';
  const lc = $('sysListen'); if (lc) lc.checked = SYS.listen;
}
function wireReport() {
  buildSystems();
  $('autoMasterBtn').addEventListener('click', rpAutoMaster);
  $('sysListen').addEventListener('change', (e) => { SYS.listen = e.target.checked; routeSystem(S.playing); });
  $('roadNoise').addEventListener('change', (e) => { SYS.road = e.target.checked; if (SYS.listen) routeSystem(S.playing); rpBanner(); });
  $('sysOff').addEventListener('click', () => { SYS.listen = false; routeSystem(S.playing); });
  const ro = window.ResizeObserver ? new ResizeObserver(() => drawSys()) : null; if (ro) ro.observe($('sysCv'));
}


/* ===== navigation.js ===== */
const VIEWS = ['home', 'master', 'tune', 'vocal', 'studio'], VIEW_ID = { home: 'Home', master: 'Master', tune: 'Tune', vocal: 'Vocal', studio: 'Studio' };
const TITLES = { home: 'خانه', master: 'مسترینگ', tune: 'اتوتیون', vocal: 'هارمونی وکال', studio: 'استودیو' };
const TAGLINES = {
  home: 'مسترینگ هوشمند · اتوتیون · هارمونی وکال · استودیوی ضبط و میکس',
  master: 'اندازه‌گیری استاندارد BS.1770 · لیمیتر با True Peak · مقایسه با لودنس برابر',
  tune: 'اتوتیون با چند مدل · طبیعی، مدرن، رباتی، ایرانی · تغییر رنگ صدا',
  vocal: 'هم‌صداهای وکال از روی خود صدای تو · هماهنگ با گام آهنگ',
  studio: 'ضبط وکال روی بیت · تحلیل وکال · تطبیق اولیهٔ تمپو و گام'
};
let curView = 'home';
function setView(v, opts) {
  opts = opts || {};
  for (const k of VIEWS) { const on = k === v; $('view' + VIEW_ID[k]).hidden = !on; $('tab' + VIEW_ID[k]).setAttribute('aria-selected', String(on)); }
  document.body.dataset.view = v; $('screenTitle').textContent = TITLES[v];
  $('fileLine').hidden = v !== 'master';
  $('tagline').textContent = TAGLINES[v];
  vPause(); if (v !== 'master') pausePlay();
  if (v === 'tune' && V.which === 'B') vSetWhich(V.tL ? 'T' : 'A');
  vUpdateButtons();
  if (v !== curView && !opts.keepScroll) window.scrollTo(0, 0);
  // دکمه‌ی برگشت اندروید: هر صفحه یک گام تاریخچه دارد تا «برگشت» اول به صفحه‌ی قبلی ببرد، نه از برنامه بیرون
  if (!opts.fromPop) { try { if (v !== curView || opts.init) history[opts.init ? 'replaceState' : 'pushState']({ v: v }, '', '#' + v); } catch (e) { /* file:// */ } }
  curView = v;
  requestAnimationFrame(() => { drawWave(); drawSpec(); drawLT(); drawVocal(); window.dispatchEvent(new Event('mas:view')); });
}
function initTabs() {
  VIEWS.forEach((k, i) => {
    const id = 'tab' + VIEW_ID[k];
    $(id).addEventListener('click', () => setView(k));
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const to = VIEWS[(i + (e.key === 'ArrowLeft' ? 1 : VIEWS.length - 1)) % VIEWS.length];
      $('tab' + VIEW_ID[to]).focus(); setView(to); e.preventDefault();
    });
  });
  window.addEventListener('popstate', (e) => { const v = e.state && VIEWS.includes(e.state.v) ? e.state.v : 'home'; setView(v, { fromPop: true }); });
  setView('home', { init: true });
}

/* ---------- وضعیت استودیو هارمونی ---------- */


/* ===== vocal-core.js ===== */
const V = { fs: 44100, L: null, R: null, name: '', info: null, midi: null, hL: null, hR: null, tracks: null, trackVoices: [], bufA: null, bufB: null, bufT: null, tL: null, tR: null, tOut: null, tStats: null, custom: new Array(24).fill(0), tShift: 0, hTuned: false, which: 'A', playing: false, startAt: 0, offset: 0, dur: 0, src: null, gain: null, raf: 0, busy: false, gA: 1, gB: 1, gT: 1 };
const VOICES = [
  { id: 't3u', name: 'سوم بالا', steps: 2, level: -4, pan: -0.4 },
  { id: 't5u', name: 'پنجم بالا', steps: 4, level: -6, pan: 0.4 },
  { id: 't3d', name: 'سوم پایین', steps: -2, level: -5, pan: 0.5 },
  { id: 'o8d', name: 'اکتاو پایین', semis: -12, level: -7, pan: -0.2 },
  { id: 'o8u', name: 'اکتاو بالا', semis: 12, level: -9, pan: 0.2 }
];
const VSETS = [
  { name: 'دوصدایی', on: ['t3u'] },
  { name: 'سه‌صدایی', on: ['t3u', 't5u'] },
  { name: 'کر پهن', on: ['t3u', 't3d', 'o8d'] },
  { name: 'دوبله اکتاو', on: ['o8d'] }
];
const setVStatus = (t, p, only) => { // only: 'v' یا 't' برای نوشتن فقط در همان زبانه؛ بدون آن در هر دو (بارگذاری وکال)
  for (const pre of ['v', 't']) {
    if (only && only !== pre) continue;
    $(pre + 'Status').textContent = t || ''; if (typeof p === 'number') $(pre + 'Prog').style.width = Math.round(p * 100) + '%';
  }
};
const setHStatus = (t, p) => setVStatus(t, p, 'v'), setTStatus = (t, p) => setVStatus(t, p, 't');
const vBoth = (suf, fn) => { for (const pre of ['v', 't']) { const e = $(pre + suf); if (e) fn(e); } }; // عنصرهای هم‌نام در دو زبانه (vName و tName ...)
const noteName = (m) => NOTES_UI[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
const makeBufFs = (L, R, fs) => { const c = getCtx(); if (!c) return null; const b = c.createBuffer(2, L.length, fs); b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b; };
const rmsOf = (L, R) => { let s = 0; for (let i = 0; i < L.length; i += 2) s += L[i] * L[i] + R[i] * R[i]; return Math.sqrt(s / Math.max(1, L.length)) + 1e-9; };

function vOut(id, txt) { const o = $(id); if (o) o.textContent = txt.replace('-', '−'); }
function vSyncOutputs() {
  vOut('vTuneO', parseFloat($('vTune').value).toFixed(2)); vOut('vHumanO', parseFloat($('vHuman').value).toFixed(2)); vOut('vSoftO', parseFloat($('vSoft').value).toFixed(2));
  vOut('vLeadDbO', parseFloat($('vLeadDb').value).toFixed(1) + ' dB'); $('vLeadDb').disabled = !$('vLead').checked;
  for (const v of VOICES) {
    vOut('vv_' + v.id + '_lvO', parseFloat($('vv_' + v.id + '_lv').value).toFixed(1) + ' dB');
    const pn = parseFloat($('vv_' + v.id + '_pn').value); vOut('vv_' + v.id + '_pnO', Math.abs(pn) < 0.05 ? 'وسط' : (pn < 0 ? 'چپ ' : 'راست ') + Math.round(Math.abs(pn) * 100) + '٪');
    $('vv_' + v.id).classList.toggle('off', !$('vv_' + v.id + '_on').checked);
  }
}
function vMarkDirty() { if (V.hL) $('vDirty').hidden = false; }
function readVoices() {
  const human = parseFloat($('vHuman').value), out = [];
  for (const v of VOICES) {
    if (!$('vv_' + v.id + '_on').checked) continue;
    const i = out.length;
    const o = { id: v.id, level: parseFloat($('vv_' + v.id + '_lv').value), pan: parseFloat($('vv_' + v.id + '_pn').value), delay: human * (8 + 7 * i), detune: human * (4 + 2 * i) };
    if (v.steps !== undefined) o.steps = v.steps; else o.semis = v.semis;
    out.push(o);
  }
  return out;
}
const vKey = () => ({ tonic: $('vTonic').value | 0, minor: $('vMode').value === 'min' });

/* ---------- اتوتیون: نت‌های مجاز (۲۴ خانه ربع‌پرده، همان قاعده dsp6) ---------- */
const QT_UI = { maj: [0, 4, 8, 10, 14, 18, 22], min: [0, 4, 6, 10, 14, 16, 20], shur: [0, 3, 6, 10, 14, 16, 20] };
function currentAllowed() {
  const sc = $('vTuneScale').value, key = vKey(), a = new Array(24).fill(0);
  if (sc === 'chromatic') { for (let k = 0; k < 24; k += 2) a[k] = 1; return a; }
  if (sc === 'quarter') return a.fill(1);
  if (sc === 'custom') return V.custom.slice();
  for (const q of QT_UI[sc === 'follow' ? (key.minor ? 'min' : 'maj') : 'shur']) a[(q + key.tonic * 2) % 24] = 1;
  return a;
}
const tuneOffset = () => parseFloat($('vTuneRef').value) / 100;
const TUNE_MODELS = [
  { id: 'natural', name: 'طبیعی', desc: 'اصلاح نامحسوس، ویبراتو حفظ می‌شود', scale: 'follow', amt: 0.8, speed: 130, vib: 1, note: 'نزدیک‌ترین حالت به صدای خام. برای وکالی که فقط چند نتش کمی کج است.' },
  { id: 'pop', name: 'پاپ مدرن', desc: 'صاف و براق، اصلاح کمی شنیده می‌شود', scale: 'follow', amt: 1, speed: 35, vib: 0.5, note: 'صدای صاف و مدرن پاپ. ویبراتو کم می‌شود و نت‌ها سریع روی پله می‌نشینند.' },
  { id: 'rnb', name: 'R&B', desc: 'نرم و سُرخورنده، ویبراتو زنده', scale: 'follow', amt: 0.9, speed: 95, vib: 1, note: 'اصلاح نرم با سُر خوردن بین نت‌ها و ویبراتوی کامل. برای ملودی‌های کشیده.' },
  { id: 'trap', name: 'ترپ / رباتی (لیزری)', desc: 'پرش پله‌ای و فوری، افکت واضح', scale: 'follow', amt: 1, speed: 0, vib: 0, note: 'افکت عمدی لیزری: هر نت فوراً روی پله می‌پرد و ویبراتو حذف می‌شود. اگر گام آهنگ اشتباه تشخیص داده شده باشد، خیلی بد شنیده می‌شود، پس اول گام را چک کن.' },
  { id: 'iran', name: 'ایرانی (شور و ربع‌پرده)', desc: 'نت‌های شور با کرن، اصلاح ملایم', scale: 'shur', amt: 0.7, speed: 150, vib: 1, note: 'نت اصلی را روی نت شاهد دستگاه بگذار. شور اینجا تقریبی است. اگر نتی درست ننشست، «انتخاب دستی» را بزن و ربع‌پرده‌ها را خودت بچین.' }
];
const MODEL_NOTE_DEFAULT = 'یک مدل را انتخاب کن تا همه تنظیمات زیر برایت چیده شود. بعد می‌توانی هرکدام را دستی تغییر بدهی.';
const VOICE_PRESETS = [
  { name: 'بدون تغییر', form: 0, shift: 0 },
  { name: 'دخترانه', form: 3.5, shift: 3 },
  { name: 'پسرانه', form: -3, shift: -3 },
  { name: 'غول', form: -6, shift: -5 }
];
function vRefreshKeys() {
  const al = currentAllowed();
  if ($('vTuneScale').value !== 'custom') V.custom = al.slice(); // «انتخاب دستی» از آخرین مجموعه شروع می‌شود
  for (let k = 0; k < 24; k++) $('vk' + k).setAttribute('aria-pressed', String(!!al[k]));
}
const sgn = (v) => (v > 0 ? '+' : '') + v;
function vSyncTune() {
  vOut('vTuneAmtO', Math.round(parseFloat($('vTuneAmt').value) * 100) + '%'); vOut('vTuneSpeedO', Math.round($('vTuneSpeed').value) + ' ms');
  vOut('vTuneVibO', Math.round(parseFloat($('vTuneVib').value) * 100) + '%'); vOut('vTuneRefO', sgn(parseFloat($('vTuneRef').value)) + ' سنت');
  const f = parseFloat($('vTuneForm').value), sh = parseFloat($('vTuneShift').value);
  vOut('vTuneFormO', sgn(f) + ' نیم‌پرده'); vOut('vTuneShiftO', sgn(sh) + ' نیم‌پرده');
  vRefreshKeys();
  const sc = $('vTuneScale').value, amt = parseFloat($('vTuneAmt').value), sp = parseFloat($('vTuneSpeed').value), vb = parseFloat($('vTuneVib').value);
  let active = null;
  for (const m of TUNE_MODELS) {
    const on = m.scale === sc && Math.abs(m.amt - amt) < 1e-6 && m.speed === sp && Math.abs(m.vib - vb) < 1e-6, b = $('tm_' + m.id);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); if (on) active = m;
  }
  $('tModelNote').textContent = active ? active.note : MODEL_NOTE_DEFAULT;
  VOICE_PRESETS.forEach((v, i) => $('tv_' + i).setAttribute('aria-pressed', String(Math.abs(v.form - f) < 1e-6 && v.shift === sh)));
}
function vTuneMarkDirty() { if (V.tL) $('vTuneDirty').hidden = false; }
function vKeyChanged() { // گام آهنگ عوض شد: هم‌صداها همیشه، اتوتیون فقط وقتی نت‌ها از گام می‌آیند
  vSyncTune(); vSyncOutputs(); vMarkDirty();
  if (['follow', 'shur'].includes($('vTuneScale').value)) vTuneMarkDirty();
}
function vSyncKeySel(from) { // دو جفت منوی گام در دو زبانه همیشه یکی‌اند
  const [a, b] = from === 't' ? ['t', 'v'] : ['v', 't'];
  $(b + 'Tonic').value = $(a + 'Tonic').value; $(b + 'Mode').value = $(a + 'Mode').value;
}
function vSetWhich(w) { // نسخه پخش‌شونده در هر دو زبانه
  V.which = w;
  $('vabA').checked = w === 'A'; $('vabT').checked = w === 'T'; $('vabB').checked = w === 'B';
  $('tvA').checked = w === 'A'; $('tvT').checked = w === 'T';
}
function vUpdateButtons() {
  const sel = vOutSel(), hasT = !!V.tL;
  $('vSave').disabled = !sel; $('vToMaster').disabled = !sel;
  $('vabT').disabled = !hasT; $('vabB').disabled = !V.hL; $('vUseTuned').disabled = !hasT; $('tvT').disabled = !hasT;
  $('tSave').disabled = !hasT; $('tToMaster').disabled = !hasT; $('tToHarmony').disabled = !(hasT && V.info);
  const nm = sel ? (V.which === 'T' ? ' (اصلاح‌شده)' : ' (با هم‌صدا)') : '';
  $('vSave').textContent = 'ذخیره WAV' + nm; $('vToMaster').textContent = 'ارسال به مسترینگ' + nm;
}
function vOutSel() { // نسخه‌ای که پخش می‌شود همان است که ذخیره یا به مسترینگ فرستاده می‌شود
  if (V.which === 'T' && V.tL) return tuneSel();
  if (V.which === 'B' && V.hL) return { L: V.hL, R: V.hR, suffix: $('vLead').checked ? '_harmony' : '_harmonies-only' };
  return null;
}
const tuneSel = () => (V.tL ? { L: V.tL, R: V.tR, suffix: '_tuned' } : null);



/* ===== autotune.js ===== */
function initVocal() {
  for (const id of ['vTonic', 'tTonic']) {
    const sel = $(id); sel.textContent = '';
    NOTES_UI.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; sel.appendChild(o); });
  }
  const box = $('vVoices'); box.textContent = '';
  for (const v of VOICES) {
    const d = document.createElement('div'); d.className = 'voice'; d.id = 'vv_' + v.id;
    const lb = document.createElement('label'); lb.className = 'check';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = 'vv_' + v.id + '_on'; cb.checked = v.id === 't3u';
    lb.append(cb, document.createTextNode(' ' + v.name)); d.appendChild(lb);
    for (const [k, lab, min, max, step, val] of [['lv', 'ولوم', -18, 0, 0.5, v.level], ['pn', 'جای استریو', -1, 1, 0.1, v.pan]]) {
      const c = document.createElement('div'); c.className = 'ctl';
      const l = document.createElement('label'); l.htmlFor = 'vv_' + v.id + '_' + k; l.textContent = lab;
      const o = document.createElement('output'); o.id = 'vv_' + v.id + '_' + k + 'O'; o.className = 'num'; o.htmlFor = l.htmlFor;
      const r = document.createElement('input'); r.type = 'range'; r.id = 'vv_' + v.id + '_' + k; r.min = min; r.max = max; r.step = step; r.value = val;
      c.append(l, o, r); d.appendChild(c);
    }
    box.appendChild(d);
  }
  const sets = $('vSets'); sets.textContent = '';
  for (const s of VSETS) { const b = document.createElement('button'); b.type = 'button'; b.textContent = s.name; b.addEventListener('click', () => { for (const v of VOICES) $('vv_' + v.id + '_on').checked = s.on.includes(v.id); vSyncOutputs(); vMarkDirty(); }); sets.appendChild(b); }
  // دکمه‌های نت‌ها: ردیف بالا نیم‌پرده‌ها، ردیف پایین ربع‌پرده‌ها (خانه فرد k بین نت (k-1)/2 و بعدی)
  for (const [boxId, odd] of [['vKeysMain', 0], ['vKeysQ', 1]]) {
    const box = $(boxId); box.textContent = '';
    for (let i = 0; i < 12; i++) {
      const k = i * 2 + odd, b = document.createElement('button'); b.type = 'button'; b.id = 'vk' + k; b.textContent = NOTES_UI[i] + (odd ? '+' : '');
      b.title = odd ? 'ربع‌پرده بالاتر از ' + NOTES_UI[i] : NOTES_UI[i]; b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { const cur = currentAllowed(); V.custom = cur; V.custom[k] = V.custom[k] ? 0 : 1; $('vTuneScale').value = 'custom'; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
      box.appendChild(b);
    }
  }
  const tm = $('tModels'); tm.textContent = '';
  for (const m of TUNE_MODELS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'preset'; b.id = 'tm_' + m.id; b.setAttribute('aria-pressed', 'false');
    const t = document.createElement('b'); t.textContent = m.name; const d = document.createElement('span'); d.textContent = m.desc; b.append(t, d);
    b.addEventListener('click', () => { $('vTuneScale').value = m.scale; $('vTuneAmt').value = m.amt; $('vTuneSpeed').value = m.speed; $('vTuneVib').value = m.vib; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
    tm.appendChild(b);
  }
  const tv = $('vTuneVoices'); tv.textContent = '';
  VOICE_PRESETS.forEach((v, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.id = 'tv_' + i; b.textContent = v.name; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => { $('vTuneForm').value = v.form; $('vTuneShift').value = v.shift; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
    tv.appendChild(b);
  });
  vSyncOutputs(); vSyncTune();
  const aside = document.querySelector('#viewVocal aside'), tAside = document.querySelector('#viewTune aside');
  const onAside = (e, draw) => {
    if (e.target.name === 'vbits') return;
    if (e.target.id === 'vTonic' || e.target.id === 'vMode') { vSyncKeySel('v'); vKeyChanged(); } else { vSyncOutputs(); vMarkDirty(); }
    if (draw) drawVocal();
  };
  const onTune = (e, draw) => {
    if (e.target.name === 'tbits') return;
    if (e.target.id === 'tTonic' || e.target.id === 'tMode') { vSyncKeySel('t'); vKeyChanged(); } else { vSyncTune(); vTuneMarkDirty(); }
    if (draw) drawVocal();
  };
  aside.addEventListener('input', (e) => onAside(e, false)); aside.addEventListener('change', (e) => onAside(e, true));
  tAside.addEventListener('input', (e) => onTune(e, false)); tAside.addEventListener('change', (e) => onTune(e, true));
  $('vTuneBtn').addEventListener('click', vTune);
  $('vTuneAuto').addEventListener('click', () => {
    const t = V.info && V.info.tuning;
    if (!t || t.conf < 0.35) { $('vTuneNote').textContent = 'کوک مشخصی پیدا نشد. احتمالاً خواننده با ربع‌پرده می‌خواند یا وکال خیلی بی‌ثبات است. کوک مرجع را صفر نگه دار.'; return; }
    $('vTuneRef').value = clamp(Math.round(t.offset * 100), -50, 50); vSyncTune(); vTuneMarkDirty(); drawVocal();
  });
  for (const id of ['vIn', 'tIn']) $(id).addEventListener('change', (e) => { loadVocal(e.target.files[0]); e.target.value = ''; });
  $('vBuild').addEventListener('click', vBuild);
  for (const id of ['vPlay', 'tPlay']) $(id).addEventListener('click', () => { if (V.playing) vPause(); else vStart(); });
  for (const [id, w] of [['vabA', 'A'], ['vabT', 'T'], ['vabB', 'B'], ['tvA', 'A'], ['tvT', 'T']]) $(id).addEventListener('change', () => vSwitch(w));
  $('vMatch').addEventListener('change', () => { $('tMatch').checked = $('vMatch').checked; vApplyGain(); });
  $('tMatch').addEventListener('change', () => { $('vMatch').checked = $('tMatch').checked; vApplyGain(); });
  $('vSave').addEventListener('click', vSave); $('vToMaster').addEventListener('click', vToMaster);
  $('tSave').addEventListener('click', tSave); $('tToMaster').addEventListener('click', tToMaster);
  $('tToHarmony').addEventListener('click', () => { $('vUseTuned').checked = true; setView('vocal'); });
  for (const cv of [$('vpitch'), $('tpitch')]) { // لمس یا کشیدن روی نمودار، جابه‌جایی در زمان
    let drag = false;
    const at = (ev) => { const r = cv.getBoundingClientRect(), pad = 38; vSeek((ev.clientX - r.left - pad) / Math.max(1, r.width - pad - 10)); };
    cv.addEventListener('pointerdown', (ev) => { drag = true; cv.setPointerCapture(ev.pointerId); at(ev); });
    cv.addEventListener('pointermove', (ev) => { if (drag) at(ev); });
    cv.addEventListener('pointerup', () => { drag = false; }); cv.addEventListener('pointercancel', () => { drag = false; });
  }
  drawVocal();
}

/* ---------- بارگذاری و تحلیل وکال ---------- */
async function loadVocal(file) {
  if (!file) return;
  vStop(); setVStatus('در حال خواندن فایل…', 0.02);
  try {
    const d = await decodeFile(file);
    if (d.L.length < d.fs * 2) { setVStatus('فایل خیلی کوتاه است. حداقل دو ثانیه لازم است.', 0); return; }
    if (d.L.length > d.fs * 600) { setVStatus('وکال بیشتر از ۱۰ دقیقه است. بخش کوتاه‌تری را امتحان کن.', 0); return; }
    Object.assign(V, { fs: d.fs, L: d.L, R: d.R, name: file.name, hL: null, hR: null, tracks: null, bufB: null, tL: null, tR: null, tOut: null, tStats: null, bufT: null, which: 'A', info: null, midi: null, offset: 0, dur: d.L.length / d.fs });
    V.tShift = 0; V.hTuned = false; vSetWhich('A'); $('vTuneDirty').hidden = true; $('vTuneNote').textContent = ''; $('vTuneRef').value = 0; vSyncTune(); vUpdateButtons();
    vBoth('Name', (e) => { e.textContent = file.name; }); vBoth('Meta', (e) => { e.textContent = (d.fs / 1000) + ' kHz · ' + fmtT(V.dur); });
    ['vBuild', 'vPlay', 'tPlay', 'vSave', 'vToMaster', 'vTuneBtn', 'vTuneAuto', 'tSave', 'tToMaster', 'tToHarmony'].forEach((id) => { $(id).disabled = true; }); vBoth('Info', (e) => { e.hidden = true; }); $('vDirty').hidden = true;
    V.bufA = makeBufFs(V.L, V.R, V.fs); drawVocal();
    setVStatus('در حال تحلیل پیچ… برای وکال طولانی چند ده ثانیه طول می‌کشد.', 0.1);
    const vL = V.L.slice(), vR = V.R.slice();
    const info = await callWorker({ cmd: 'vocal', L: vL, R: vR, fs: V.fs }, [vL.buffer, vR.buffer], (p, t) => setVStatus(t + '…', p));
    V.info = info; V.midi = new Float32Array(info.f0.length); for (let i = 0; i < info.f0.length; i++) V.midi[i] = info.f0[i] > 0 ? 69 + 12 * Math.log2(info.f0[i] / 440) : 0;
    const k = info.key;
    for (const id of ['vTonic', 'vMode', 'tTonic', 'tMode', 'vTuneScale']) $(id).disabled = false;
    $('vTuneBtn').disabled = false; $('vTuneAuto').disabled = false;
    $('vTonic').value = k ? k.tonic : 0; $('vMode').value = k && k.minor ? 'min' : 'maj'; vSyncKeySel('v'); vSyncTune();
    $('vKeyNote').textContent = k ? 'گام از روی ملودی تشخیص داده شد و ممکن است اشتباه باشد. اگر آهنگ در گام دیگری است، دستی درستش کن، چون هم‌صداها از روی آن ساخته می‌شوند.' : 'نت‌های کافی برای تشخیص گام پیدا نشد. گام آهنگ را خودت انتخاب کن.';
    $('tKeyNote').textContent = k ? 'گام از روی ملودی تشخیص داده شد و ممکن است اشتباه باشد. اگر آهنگ در گام دیگری است، دستی درستش کن، چون «هم‌گام با گام آهنگ» و مدل‌ها نت‌ها را از روی آن می‌چینند.' : 'نت‌های کافی برای تشخیص گام پیدا نشد. گام آهنگ را خودت انتخاب کن.';
    vBoth('Info', (ci) => {
      ci.textContent = '';
      const add = (t) => { const s = document.createElement('span'); s.className = 'chip'; s.textContent = t; ci.appendChild(s); };
      if (info.lo !== null) add('محدوده صدا: ' + ltr(noteName(info.lo) + ' – ' + noteName(info.hi)));
      add('بخش خوانده‌شده: ' + ltr(Math.round(info.voicedRatio * 100) + '%'));
      ci.hidden = false;
    });
    const low = info.voicedRatio < 0.1;
    vBoth('Note', (e) => { e.textContent = low ? 'تقریباً هیچ بخش خوانده‌شده‌ای پیدا نشد. مطمئنی فایل وکال خشک و بدون موسیقی است؟' : ''; e.className = 'small ' + (low ? 'warnline' : 'muted'); });
    const tu = info.tuning;
    if (tu && tu.conf >= 0.6 && Math.abs(tu.offset) > 0.08) $('vTuneNote').textContent = 'کوک این وکال حدود ' + ltr((tu.offset > 0 ? '+' : '−') + Math.round(Math.abs(tu.offset) * 100) + ' سنت') + ' نسبت به ۴۴۰ هرتز است. اگر می‌خواهی اصلاح روی کوک خود وکال انجام شود، «تشخیص کوک این وکال» را بزن.';
    else if (tu && tu.conf < 0.35 && info.voicedRatio >= 0.1) $('vTuneNote').textContent = 'نت‌های این وکال روی نیم‌پرده‌های استاندارد نمی‌نشینند (ربع‌پرده یا بی‌کوکی). برای موسیقی ایرانی «شور» یا «انتخاب دستی» را به کار ببر و کروماتیک را نه.';
    $('vBuild').disabled = false; $('vPlay').disabled = false; $('tPlay').disabled = false;
    setVStatus(low ? 'تحلیل انجام شد، اما نتیجه احتمالاً ضعیف است.' : 'تحلیل انجام شد. اتوتیون یا هم‌صدا را انتخاب کن.', 0);
    drawVocal(); vTime();
  } catch (e) { setVStatus('این فایل خوانده نشد: ' + (e && e.message ? e.message : ''), 0); }
}

/* ---------- ساخت هم‌صداها ---------- */
async function vBuild() {
  if (!V.info || V.busy) return;
  const vs = readVoices(); if (!vs.length) { setHStatus('حداقل یک هم‌صدا را روشن کن.', 0); return; }
  V.busy = true; $('vBuild').disabled = true; $('vSave').disabled = true; $('vToMaster').disabled = true;
  const wasPlaying = V.playing, pos = vPos();
  const opt = { key: vKey(), tune: parseFloat($('vTune').value), soft: parseFloat($('vSoft').value), lead: $('vLead').checked ? parseFloat($('vLeadDb').value) : null, voices: vs };
  try {
    setHStatus('در حال ساخت هم‌صداها…', 0.05);
    const useT = !!(V.tL && $('vUseTuned').checked);
    const r = await callWorker({ cmd: 'harmony', opt, tuned: useT }, null, (p, t) => setHStatus(t + '…', p));
    V.hL = r.L; V.hR = r.R; V.tracks = r.tracks; V.trackVoices = vs.map((v) => v.id);
    V.bufB = makeBufFs(V.hL, V.hR, V.fs); vGains();
    $('vDirty').hidden = true; vSetWhich('B'); V.hTuned = useT; vUpdateButtons();
    setHStatus('هم‌صداها ساخته شد' + (useT ? ' (از روی وکال اصلاح‌شده)' : '') + '. نسخه‌ها را با هم مقایسه کن.', 1);
    if (wasPlaying) { V.offset = pos; vStart(); }
    vUpdateButtons();
  } catch (e) { setHStatus('ساخت هم‌صدا ناموفق بود: ' + (e && e.message ? e.message : ''), 0); }
  V.busy = false; $('vBuild').disabled = false; vUpdateButtons(); drawVocal();
}

/* ---------- اعمال اتوتیون ---------- */
async function vTune() {
  if (!V.info || V.busy) return;
  const al = currentAllowed(); if (!al.some((x) => x)) { setTStatus('حداقل یک نت مجاز را روشن کن.', 0); return; }
  V.busy = true; $('vTuneBtn').disabled = true; $('vBuild').disabled = true;
  const wasPlaying = V.playing, pos = vPos();
  try {
    setTStatus('در حال اصلاح پیچ…', 0.05);
    const r = await callWorker({ cmd: 'tune', overrides: noteOverrides(), allowed: al, offset: tuneOffset(), amount: parseFloat($('vTuneAmt').value), speed: parseFloat($('vTuneSpeed').value), vib: parseFloat($('vTuneVib').value), maxShift: 3, shift: parseFloat($('vTuneShift').value), formant: parseFloat($('vTuneForm').value) }, null, (p, t) => setTStatus(t + '…', p));
    V.tL = r.L; V.tR = r.R; V.tOut = r.out; V.tStats = r.stats; V.tShift = parseFloat($('vTuneShift').value); V.bufT = makeBufFs(V.tL, V.tR, V.fs);
    $('vTuneDirty').hidden = true; if (V.hL) $('vDirty').hidden = false; // هم‌صداهای قبلی از روی نسخه قدیمی بودند
    vSetWhich('T'); vGains(); vUpdateButtons();
    setTStatus('اتوتیون اعمال شد. میانگین اصلاح ' + ltr(Math.round(r.stats.meanAbsCents) + ' سنت') + ' و ' + Math.round(r.stats.changedPct * 100) + '٪ نت‌ها بیش از ده سنت جابه‌جا شدند. «صدای اصلی» و «اصلاح‌شده» را مقایسه کن.', 1);
    if (wasPlaying) { V.offset = pos; vStart(); }
  } catch (e) { setTStatus('اتوتیون ناموفق بود: ' + (e && e.message ? e.message : ''), 0); }
  V.busy = false; $('vTuneBtn').disabled = false; $('vBuild').disabled = false; vUpdateButtons(); drawVocal();
}

/* ---------- پخش ---------- */


/* ===== note-editor.js ===== */
/* ویرایش دستی نت‌ها: نت‌ها از مسیر پیچ جدا می‌شوند و هر نت را می‌شود نیم‌پرده‌نیم‌پرده بالا/پایین برد. اعمال با «اعمال اتوتیون». */
const NE = { info: null, notes: [], ov: new Map() };
function neSegment(info, fs) {
  const f0 = info.f0, hopT = info.hop / fs, minF = Math.max(2, Math.ceil(0.06 / hopT)), notes = [], midi = (f) => Math.round(69 + 12 * Math.log2(f / 440));
  const close = (a, b, m) => { if ((b - a + 1) * hopT >= 0.08) notes.push({ a, b, m }); };
  for (let f = 0; f < f0.length;) {
    if (!(f0[f] > 0)) { f++; continue; }
    let g = f; while (g + 1 < f0.length && f0[g + 1] > 0) g++;
    let a = f, cur = midi(f0[f]), pend = null, ps = 0, cnt = 0;
    for (let i = f + 1; i <= g; i++) {
      const r = midi(f0[i]);
      if (r === cur) pend = null;
      else if (pend !== null && r === pend) { if (++cnt >= minF) { close(a, ps - 1, cur); a = ps; cur = pend; pend = null; } }
      else { pend = r; ps = i; cnt = 1; }
    }
    close(a, g, cur); f = g + 1;
  }
  return notes;
}
function noteOverrides() { return NE.info === V.info ? [...NE.ov].map(([i, m]) => ({ a: NE.notes[i].a, b: NE.notes[i].b, m })) : []; }
function neBuild() {
  if (!V.info) { $('nEdInfo').textContent = 'ابتدا وکال را بارگذاری و تحلیل کن.'; return; }
  NE.info = V.info; NE.ov = new Map(); NE.notes = neSegment(V.info, V.fs);
  const box = $('nEdList'), hopT = V.info.hop / V.fs; box.textContent = '';
  NE.notes.forEach((n, i) => {
    const row = document.createElement('div'), lab = document.createElement('span'); row.className = 'row small'; lab.style.flex = '1';
    const upd = () => { lab.textContent = (i + 1) + '. ' + ltr(noteName(n.m)) + ' · ' + (n.a * hopT).toFixed(1) + 's' + (NE.ov.has(i) ? ' ← ' + ltr(noteName(NE.ov.get(i))) : ''); };
    const mk = (txt, d) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = txt; b.addEventListener('click', () => { const t = (NE.ov.has(i) ? NE.ov.get(i) : n.m) + d; if (t === n.m) NE.ov.delete(i); else NE.ov.set(i, t); upd(); vTuneMarkDirty(); }); return b; };
    row.append(lab, mk('−', -1), mk('+', 1)); box.append(row); upd();
  });
  $('nEdInfo').textContent = NE.notes.length + ' نت پیدا شد. هر نت را بالا/پایین ببر و بعد «اعمال اتوتیون» را بزن؛ نت‌های ویرایش‌شده دقیقاً به همان نت می‌روند و مستقل از گام مجاز هستند (حداکثر ۱۲ نیم‌پرده).';
}
$('nEdOpen').addEventListener('click', neBuild);


/* ===== harmony.js ===== */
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


/* ===== playback.js ===== */
function currentPos() {
  if (!S.an) return 0;
  if (!S.playing || !S.ctx) return S.offset;
  return clamp(S.ctx.currentTime - S.startAt, 0, S.an.duration);
}
function activeLufs() { return S.which === 'B' && S.man ? S.man.lufs : S.an.lufs; }
function matchGainLin() {
  if (!S.an || !S.man || !$('match').checked) return 1;
  return dbLin(Math.min(S.an.lufs, S.man.lufs) - activeLufs());
}
function updateMatchNote() {
  const el = $('matchNote'); if (!S.an) return;
  if (!S.man) { el.textContent = ''; return; }
  const ref = Math.min(S.an.lufs, S.man.lufs);
  el.textContent = $('match').checked ? 'هر دو نسخه روی ' + ltr(ref.toFixed(1).replace('-', '−') + ' LUFS') + ' پخش می‌شوند تا فقط تُن و دینامیک را مقایسه کنی.' : 'نسخه بلندتر معمولاً بهتر به گوش می‌آید، حتی اگر بهتر نباشد.';
  if (S.gain) S.gain.gain.value = matchGainLin();
  rpUpdateNoise();
}
function startPlay() {
  const ctx = getCtx(); if (!ctx || !S.bufA) return;
  if (ctx.state === 'suspended') ctx.resume();
  killSrc();
  const buf = S.which === 'B' && S.bufB ? S.bufB : S.bufA;
  if (S.gain) { try { S.gain.disconnect(); } catch (e) {} }
  S.gain = ctx.createGain(); S.gain.gain.value = matchGainLin(); applyMono(); routeSystem(true);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(S.gain);
  const off = clamp(S.offset, 0, buf.duration - 0.05);
  S.startAt = ctx.currentTime - off; src.start(0, off); S.src = src; S.playing = true;
  src.onended = () => { if (S.src === src && S.playing && currentPos() >= S.an.duration - 0.1) { S.offset = 0; S.playing = false; S.src = null; setPlayLabel(); drawWave(); } };
  setPlayLabel(); cancelAnimationFrame(S.raf); tick();
}
/* شنیدن مونو: گره گین با کانال صریح ۱ ورودی را به مونو می‌ریزد (میانگین L و R) و خروجی روی هر دو بلندگو پخش می‌شود */
function applyMono() {
  if (!S.gain) return;
  try { S.gain.channelCountMode = 'explicit'; S.gain.channelInterpretation = 'speakers'; S.gain.channelCount = $('mono').checked ? 1 : 2; } catch (e) {}
}
function killSrc() { rpStopNoise(); if (S.src) { S.src.onended = null; try { S.src.stop(); } catch (e) {} try { S.src.disconnect(); } catch (e) {} S.src = null; } }
function pausePlay() { if (!S.playing) return; S.offset = currentPos(); S.playing = false; killSrc(); setPlayLabel(); drawWave(); }
function stopPlay() { if (S.playing) { S.playing = false; killSrc(); } S.offset = 0; setPlayLabel(); }
function setPlayLabel() { $('playBtn').textContent = S.playing ? 'توقف' : 'پخش'; }
function tick() {
  if (!S.playing) return;
  const p = currentPos(); $('timeLbl').textContent = fmtT(p) + ' / ' + fmtT(S.an.duration); drawWave(); drawLT();
  S.raf = requestAnimationFrame(tick);
}
function seekTo(frac) {
  if (!S.an) return; S.offset = clamp(frac, 0, 1) * S.an.duration;
  $('timeLbl').textContent = fmtT(S.offset) + ' / ' + fmtT(S.an.duration);
  if (S.playing) startPlay(); else drawWave();
}
function switchTo(w) {
  S.which = w; const pos = currentPos();
  if (S.playing) { S.offset = pos; startPlay(); } else updateMatchNote();
  updateMatchNote();
}


/* ===== android-bridge.js ===== */
const isNativeApp = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
/* ---- WAV تکه‌تکه: کل فایل هیچ‌وقت یک‌جا در حافظه ساخته نمی‌شود (برای گوشی‌های با حافظه کم) ---- */
function wavHeader(N, fs, bits) {
  const bytes = bits / 8, dataLen = N * 2 * bytes, dv = new DataView(new ArrayBuffer(44));
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, fs, true); dv.setUint32(28, fs * 2 * bytes, true); dv.setUint16(32, 2 * bytes, true); dv.setUint16(34, bits, true);
  ws(36, 'data'); dv.setUint32(40, dataLen, true);
  return new Uint8Array(dv.buffer);
}
function pcmBlock(L, R, a, b, bits, dither, st) { // هم‌ارز دقیق encodeWav در Worker (همان دیدر TPDF و همان ترتیب نمونه‌ها)
  const bytes = bits / 8, out = new Uint8Array((b - a) * 2 * bytes), dv = new DataView(out.buffer), max = Math.pow(2, bits - 1) - 1, min = -max - 1;
  const rnd = () => { st.seed = (st.seed * 1664525 + 1013904223) >>> 0; return st.seed / 4294967296; };
  let o = 0;
  for (let n = a; n < b; n++) for (let c = 0; c < 2; c++) {
    let v = (c ? R[n] : L[n]) * max;
    if (dither) v += rnd() - rnd();
    v = Math.round(v); if (v > max) v = max; else if (v < min) v = min;
    if (bits === 16) { dv.setInt16(o, v, true); o += 2; } else { dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255); o += 3; }
  }
  return out;
}
function* wavChunks(L, R, fs, bits, dither) { // هر تکه مضرب ۳ بایت است (جز آخری) تا base64 هر تکه مستقل باشد
  const N = L.length, F = 49152, st = { seed: 123456789 }; let pend = wavHeader(N, fs, bits);
  for (let a = 0; a < N; a += F) {
    const blk = pcmBlock(L, R, a, Math.min(N, a + F), bits, dither, st), m = new Uint8Array(pend.length + blk.length);
    m.set(pend); m.set(blk, pend.length);
    const cut = m.length - (m.length % 3); pend = m.slice(cut); yield m.subarray(0, cut);
  }
  if (pend.length) yield pend;
}
const errMsg = (e) => String(e && (e.message || e.errorMessage) || e || '').slice(0, 160);
async function stage(label, fn) { // خطا را با نام مرحله برمی‌گرداند تا معلوم شود کجا خراب شده
  try { return await fn(); } catch (e) { const m = errMsg(e), x = new Error(label + ': ' + m); x.code = e && e.code; x.cancel = /cancel/i.test(m); x.stage = label; throw x; }
}
function saveErrText(e) {
  if (e && (e.cancel || e.code === 'declined' || /cancel/i.test(String(e.message)))) return 'ذخیره لغو شد.';
  const m = errMsg(e); return 'ذخیره انجام نشد. ' + (m ? ltr(m) : '') + (e && e.code ? ' ' + ltr('(' + e.code + ')') : '');
}
function asciiName(n) { // نام فایل در حافظه موقت اندروید فقط حروف لاتین، تا مشکل نام فارسی در FileProvider پیش نیاید
  const s = n.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+/, '');
  if (s === n) return n;
  const d = new Date(), t = String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  return (s || 'song') + '_' + t;
}
function getCapacitorPlugin(name) {
  const cap = window.Capacitor;
  if (!cap) throw new Error('محیط اندروید Capacitor شناسایی نشد.');
  // Capacitor 2/3/4 معمولاً پلاگین‌ها را از Plugins در دسترس می‌گذارد.
  const legacy = cap.Plugins && cap.Plugins[name];
  if (legacy) return legacy;
  // در بعضی نسخه‌ها/باندل‌ها پلاگین به‌صورت global ثبت شده است.
  const globalPlugin = window[name];
  if (globalPlugin) return globalPlugin;
  // در نسخه‌های جدید registerPlugin متعلق به runtime است؛ فقط اگر واقعاً موجود باشد.
  if (typeof cap.registerPlugin === 'function') {
    try { return cap.registerPlugin(name); } catch (_) {}
  }
  throw new Error('پلاگین ' + name + ' در WebView ثبت نشده است. نسخه Capacitor و نصب پلاگین را بررسی کن.');
}
/* نوشتن تکه‌تکه‌ی هر فایل (WAV، MP3 و ...) در حافظه موقت و باز کردن پنجره اشتراک‌گذاری.
   chunks می‌تواند generator همگام یا ناهمگام باشد؛ هر تکه (جز آخری) باید مضرب ۳ بایت باشد */
async function nativeSave(name, chunks, total, st) {
  st = st || setStatus;
  const FSY = getCapacitorPlugin('Filesystem'), SH = getCapacitorPlugin('Share');
  if (!FSY.writeFile || !FSY.appendFile || !FSY.getUri) throw new Error('رابط Filesystem ناقص است؛ متدهای writeFile/appendFile/getUri در دسترس نیستند.');
  if (!SH.share) throw new Error('رابط Share ناقص است؛ متد share در دسترس نیست.');
  try { // پاک‌کردن خروجی‌های قبلی حافظه موقت تا فضا پر نشود
    if (FSY.readdir && FSY.deleteFile) { const ls = await FSY.readdir({ path: '', directory: 'CACHE' }); for (const f of (ls.files || [])) { const n = f.name || f; if (/\.(wav|mp3)$/i.test(n) && n !== name) { try { await FSY.deleteFile({ path: n, directory: 'CACHE' }); } catch (_) {} } } }
  } catch (_) {}
  let done = 0, first = true;
  for await (const chunk of chunks) {
    const data = toB64(chunk);
    await stage('نوشتن فایل', () => first ? FSY.writeFile({ path: name, data, directory: 'CACHE' }) : FSY.appendFile({ path: name, data, directory: 'CACHE' }));
    first = false; done += chunk.length;
    st('در حال نوشتن فایل… ' + Math.round(done / total * 100) + '٪', 0.3 + 0.6 * done / total);
  }
  const uri = (await stage('آدرس فایل', () => FSY.getUri({ path: name, directory: 'CACHE' }))).uri;
  try { await stage('اشتراک‌گذاری', () => SH.share({ title: name, url: uri, dialogTitle: 'ذخیره یا ارسال فایل' })); }
  catch (e) { if (e.cancel) throw e; await stage('اشتراک‌گذاری (روش دوم)', () => SH.share({ title: name, files: [uri], dialogTitle: 'ذخیره یا ارسال فایل' })); }
}
function saveNativeWav(L, R, fs, bits, dither, name, st) {
  return nativeSave(name, wavChunks(L, R, fs, bits, dither), 44 + L.length * 2 * (bits / 8), st);
}
async function* blobChunks(blob) { // ۳×۹۸۳۰۴ بایت: مضرب ۳، پس base64 هر تکه مستقل است
  const CH = 3 * 98304;
  for (let a = 0; a < blob.size; a += CH) yield new Uint8Array(await blob.slice(a, a + CH).arrayBuffer());
}
function saveNativeBlob(blob, name, st) { return nativeSave(name, blobChunks(blob), Math.max(1, blob.size), st); }


/* ===== export-actions.js ===== */
const SHARE_DONE = 'فایل ساخته شد. در پنجره اشتراک‌گذاری محل ذخیره را انتخاب کن.';
function browserDownload(blob, name) { // فقط در مرورگر وب؛ در WebView اندروید دانلود با <a download> کار نمی‌کند
  const url = URL.createObjectURL(blob), el = document.createElement('a'); el.href = url; el.download = name;
  document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function deliverWav(L, R, fs, bits, dither, name, st) {
  st = st || setStatus;
  if (isNativeApp()) { await saveNativeWav(L, R, fs, bits, dither, asciiName(name) + '.wav', st); st(SHARE_DONE, 1); return; }
  st('در حال ساخت فایل WAV…', 0.3);
  const a = L.slice(), b = R.slice();
  const wav = await stage('ساخت WAV', () => callWorker({ cmd: 'encode', L: a, R: b, fs, bits, dither }, [a.buffer, b.buffer]));
  browserDownload(new Blob([wav], { type: 'audio/wav' }), name + '.wav');
  st('فایل WAV ساخته شد و دانلود می‌شود.', 1);
}
/* هر Blob (خروجی استودیو: WAV یا MP3): در اپ اندروید با Filesystem+Share، در وب با دانلود */
async function deliverBlob(blob, name, st) {
  st = st || setStatus;
  if (isNativeApp()) {
    const dot = name.lastIndexOf('.'), ext = dot > 0 ? name.slice(dot) : '', base = dot > 0 ? name.slice(0, dot) : name;
    await saveNativeBlob(blob, asciiName(base) + ext, st); st(SHARE_DONE, 1); return;
  }
  browserDownload(blob, name);
}
const safeBase = (n) => (n || 'track').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'track';
async function saveMaster() {
  if (!S.mL) return;
  const bits = document.querySelector('input[name="bits"]:checked').value | 0, dither = $('dither').checked;
  $('saveBtn').disabled = true;
  try {
    const base = S.isExample ? 'example' : safeBase(S.name);
    await deliverWav(S.mL, S.mR, S.fs, bits, dither, base + '_master');
  } catch (e) { setStatus(saveErrText(e), 0); }
  $('saveBtn').disabled = false;
}

/* ---- رویدادها ---- */


/* ===== bootstrap.js ===== */
function wire() {
  $('fileIn').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('refIn').addEventListener('change', (e) => { loadRef(e.target.files[0]); e.target.value = ''; });
  for (const id of SLIDERS) $(id).addEventListener('input', () => { syncOutputs(); markDirty(); if (id === 'ceiling') drawWave(); });
  $('declip').addEventListener('change', markDirty);
  for (const r of document.querySelectorAll('input[name="satType"]')) r.addEventListener('change', markDirty);
  $('presetSave').addEventListener('click', saveMyPreset);
  $('presetName').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveMyPreset(); });
  $('mono').addEventListener('change', applyMono);
  $('masterBtn').addEventListener('click', runMaster);
  $('saveBtn').addEventListener('click', saveMaster);
  $('autoEq').addEventListener('click', () => { if (S.an) { setEq(suggestEqLocal()); markDirty(); } });
  $('playBtn').addEventListener('click', () => { if (S.playing) pausePlay(); else startPlay(); });
  $('abA').addEventListener('change', () => switchTo('A'));
  $('abB').addEventListener('change', () => switchTo('B'));
  $('match').addEventListener('change', updateMatchNote);
  wireReport();
  const wv = $('wave'); let drag = false;
  const at = (ev) => { const r = wv.getBoundingClientRect(); seekTo((ev.clientX - r.left) / r.width); };
  wv.addEventListener('pointerdown', (ev) => { drag = true; wv.setPointerCapture(ev.pointerId); at(ev); });
  wv.addEventListener('pointermove', (ev) => { if (drag) at(ev); });
  wv.addEventListener('pointerup', () => { drag = false; }); wv.addEventListener('pointercancel', () => { drag = false; });
  let dc = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dc++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { if (--dc <= 0) { dc = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('drop', (e) => { e.preventDefault(); dc = 0; document.body.classList.remove('dragging'); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) loadFile(f); });
  const redraw = () => { drawWave(); drawSpec(); drawLT(); drawSys(); if (typeof drawVocal === 'function') drawVocal(); };
  if (window.ResizeObserver) { const ro = new ResizeObserver(redraw); ro.observe($('wave')); ro.observe($('spec')); ro.observe($('lt')); ro.observe($('vpitch')); ro.observe($('tpitch')); } else window.addEventListener('resize', redraw);
  if (window.matchMedia) { const mq = matchMedia('(prefers-color-scheme: dark)'); (mq.addEventListener ? mq.addEventListener('change', redraw) : mq.addListener(redraw)); }
  new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
function start() {
  buildPresets(); applyPreset('streaming', true); syncOutputs(); loadMy(); renderMy(); wire(); initVocal(); initTabs();
  const directNote = () => { $('saveNote').textContent = isNativeApp() ? 'بعد از ساخت فایل، پنجره اشتراک‌گذاری باز می‌شود. از آن «ذخیره در فایل‌ها» یا ارسال را انتخاب کن. دیدر را فقط برای 16 بیت روشن کن.' : 'فایل WAV مستقیم دانلود می‌شود. دیدر را فقط برای 16 بیت روشن کن.'; };
  directNote();
  const fs = 44100, ex = synthExample(fs, 16);
  S.fs = fs; S.L = ex[0]; S.R = ex[1]; S.isExample = true; S.name = 'آهنگ نمونه';
  afterLoad().catch((e) => setStatus('خطا در راه‌اندازی: ' + e.message, 0));
}
// فِیدر: CSS خودش نمی‌داند مقدار لغزنده چقدر است؛ نسبت مقدار را در --pn می‌گذاریم تا مسیر پرشده تا دسته بیاید.
function paintFader(el) { const mn = Number(el.min) || 0, mx = el.max === '' ? 100 : Number(el.max), v = (Number(el.value) - mn) / ((mx - mn) || 1); el.style.setProperty('--pn', String(Math.max(0, Math.min(1, v)))); }
function paintFaders() { document.querySelectorAll('input[type="range"]').forEach(paintFader); if (window.knobsRefresh) window.knobsRefresh(); }
document.addEventListener('input', (e) => { if (e.target && e.target.type === 'range') paintFader(e.target); }, true);
document.addEventListener('click', () => setTimeout(paintFaders, 0), true); // پیش‌تنظیم‌ها و پیشنهادها مقدار را با کد عوض می‌کنند
paintFaders();
window.getSharedAudioContext = getCtx; // beat-engine از همین AudioContext استفاده می‌کند
window.decodeToBuffer = decodeToBuffer;  // دیکد با نرخ واقعی فایل (برای استودیوی بیت و وکال)
window.sendToMaster = (L, R, fs, name) => {  // استودیو ← مستر: میکس نهایی را (با کپی) به تب مستر می‌فرستد؛ همان مسیر «ارسال به مستر» وکال
  if (!L || !R || !L.length || L.length !== R.length || !(fs > 0)) return false;
  vPause(); stopPlay();
  S.fs = fs; S.L = Float32Array.from(L); S.R = Float32Array.from(R); S.name = safeBase(name || 'mix') + '.wav'; S.isExample = false;
  setView('master');
  afterLoad().catch((e) => setStatus('خطا: ' + (e && e.message ? e.message : ''), 0));
  return true;
};
window.deliverBlob = deliverBlob;        // ذخیره‌ی بومی در اندروید / دانلود در وب (برای استودیوی بیت و وکال)
start();
