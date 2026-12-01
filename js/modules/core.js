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
