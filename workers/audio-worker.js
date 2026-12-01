'use strict';
/* ===== هسته پردازش صدا (داخل Worker اجرا می‌شود؛ در Node هم برای تست بارگذاری می‌شود) ===== */
const TWO_PI = Math.PI * 2;
const dbToLin = (db) => Math.pow(10, db / 20);
const linToDb = (x) => 20 * Math.log10(Math.max(x, 1e-12));

/* ورودی مشترک تمام مسیرهای DSP: جلوگیری از ورود کانال‌های ناسازگار، نرخ نامعتبر و NaN/Infinity */
function validateAudioInput(L, R, fs, label = 'audio') {
  if (!(L instanceof Float32Array) || !(R instanceof Float32Array)) throw new TypeError(label + ': کانال‌ها باید Float32Array باشند.');
  if (!L.length || L.length !== R.length) throw new RangeError(label + ': طول کانال‌های چپ و راست باید برابر و غیرصفر باشد.');
  if (!Number.isFinite(fs) || fs < 8000 || fs > 96000) throw new RangeError(label + ': نرخ نمونه‌برداری باید بین ۸ تا ۹۶ کیلوهرتز باشد.');
  for (let i = 0; i < L.length; i++) {
    if (!Number.isFinite(L[i]) || !Number.isFinite(R[i])) throw new TypeError(label + ': نمونه غیرمعتبر در موقعیت ' + i + '.');
  }
  return L.length;
}

/* ---------- بای‌کوآد (فیلتر مرتبه دوم) با حالت داخلی ---------- */
class Biq {
  constructor(c) { this.b0 = c.b0; this.b1 = c.b1; this.b2 = c.b2; this.a1 = c.a1; this.a2 = c.a2; this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0; }
  process(x, y, s, e) {
    let x1 = this.x1, x2 = this.x2, y1 = this.y1, y2 = this.y2;
    const b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2;
    for (let n = s; n < e; n++) {
      const xn = x[n];
      const yn = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xn; y2 = y1; y1 = yn; y[n] = yn;
    }
    this.x1 = x1; this.x2 = x2; this.y1 = y1; this.y2 = y2;
  }
}

/* فرمول‌های RBJ برای فیلترهای lp/hp/peak/lowshelf/highshelf */
function rbj(type, fs, f0, Q, gainDb) {
  const A = Math.pow(10, gainDb / 40), w0 = TWO_PI * f0 / fs, cw = Math.cos(w0), sw = Math.sin(w0), al = sw / (2 * Q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  else if (type === 'peak') { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
  else if (type === 'ls') {
    const s = 2 * Math.sqrt(A) * al;
    b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s);
    a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s;
  } else { // 'hs'
    const s = 2 * Math.sqrt(A) * al;
    b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s);
    a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/* ---------- وزن‌دهی K مطابق ITU-R BS.1770 (برای هر نرخ نمونه‌برداری) ---------- */
function kWeightCoeffs(fs) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / fs);
  a0 = 1 + K / Q + K * K;
  const hp = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, hp];
}

/* ---------- لودنس‌متر جریانی (LUFS یکپارچه، کوتاه‌مدت، LRA) با گیت 400ms/75% ---------- */
class KMeter {
  constructor(fs) {
    this.fs = fs; this.step = Math.round(fs * 0.1);
    const k = kWeightCoeffs(fs); this.sh = k[0]; this.hp = k[1];
    this.s = new Float64Array(16); this.seg = []; this.acc = 0; this.cnt = 0;
  }
  push(l, r) {
    const sh = this.sh, hp = this.hp, s = this.s;
    let y = sh.b0 * l + sh.b1 * s[0] + sh.b2 * s[1] - sh.a1 * s[2] - sh.a2 * s[3]; s[1] = s[0]; s[0] = l; s[3] = s[2]; s[2] = y;
    let z = hp.b0 * y + hp.b1 * s[4] + hp.b2 * s[5] - hp.a1 * s[6] - hp.a2 * s[7]; s[5] = s[4]; s[4] = y; s[7] = s[6]; s[6] = z;
    let p = z * z;
    y = sh.b0 * r + sh.b1 * s[8] + sh.b2 * s[9] - sh.a1 * s[10] - sh.a2 * s[11]; s[9] = s[8]; s[8] = r; s[11] = s[10]; s[10] = y;
    z = hp.b0 * y + hp.b1 * s[12] + hp.b2 * s[13] - hp.a1 * s[14] - hp.a2 * s[15]; s[13] = s[12]; s[12] = y; s[15] = s[14]; s[14] = z;
    p += z * z;
    this.acc += p;
    if (++this.cnt === this.step) { this.seg.push(this.acc / this.step); this.acc = 0; this.cnt = 0; }
  }
  finish() {
    const e = this.seg, S = e.length;
    const toL = (v) => -0.691 + 10 * Math.log10(Math.max(v, 1e-12));
    const nb = Math.max(0, S - 3), mom = new Float32Array(nb), be = new Float64Array(nb);
    let momMax = -70;
    for (let j = 0; j < nb; j++) { const v = (e[j] + e[j + 1] + e[j + 2] + e[j + 3]) / 4; be[j] = v; mom[j] = toL(v); if (mom[j] > momMax) momMax = mom[j]; }
    let sum = 0, c = 0;
    for (let j = 0; j < nb; j++) if (mom[j] > -70) { sum += be[j]; c++; }
    let integ = -70;
    if (c) {
      const gate = toL(sum / c) - 10; let s2 = 0, c2 = 0;
      for (let j = 0; j < nb; j++) if (mom[j] > -70 && mom[j] > gate) { s2 += be[j]; c2++; }
      if (c2) integ = toL(s2 / c2);
    }
    const W = 30, ns = Math.max(0, S - W + 1), st = new Float32Array(ns);
    let run = 0; for (let j = 0; j < Math.min(W, S); j++) run += e[j];
    let stMax = -70;
    for (let j = 0; j < ns; j++) {
      if (j > 0) run += e[j + W - 1] - e[j - 1];
      st[j] = toL(run / W); if (st[j] > stMax) stMax = st[j];
    }
    if (!ns) stMax = integ;
    // LRA (EBU Tech 3342): گیت مطلق ‎-70 و گیت نسبی ‎-20 LU
    let lra = 0;
    if (ns > 4) {
      let pe = 0, pc = 0;
      for (let j = 0; j < ns; j++) if (st[j] > -70) { pe += Math.pow(10, (st[j] + 0.691) / 10); pc++; }
      if (pc) {
        const g2 = toL(pe / pc) - 20, arr = [];
        for (let j = 0; j < ns; j++) if (st[j] > -70 && st[j] > g2) arr.push(st[j]);
        arr.sort((a, b) => a - b);
        if (arr.length > 2) lra = arr[Math.floor(0.95 * (arr.length - 1))] - arr[Math.floor(0.10 * (arr.length - 1))];
      }
    }
    return { integrated: integ, momMax, stMax, lra, st };
  }
}
function measureLoudness(L, R, fs) {
  const km = new KMeter(fs);
  for (let n = 0; n < L.length; n++) km.push(L[n], R[n]);
  return km.finish();
}

/* ---------- پیک واقعی (True Peak) با ۴ برابر بیش‌نمونه‌برداری ---------- */
/* هسته‌ی sinc با پنجره‌ی کایزر (۱۶ نمونه، β=۵)؛ با مرجع scipy (۴ و ۸ برابر) مقایسه و انتخاب شده است */
const TP_T = 16, TP_BETA = 5;
/* تعداد پاس‌های اصلاحی بعد از لیمیتر (۰ = خاموش؛ فقط برای تست مقایسه‌ای) */
const TP_GUARD_PASSES = 3;
/* مترهای مختلف (libebur128، ffmpeg، scipy) پیک واقعیِ مواد بسیار لیمیت‌شده را تا ≈۰٫۶ dB بالاتر از پیک نمونه‌ای می‌خوانند (ffmpeg و بازسازی ایده‌آل)؛ این حاشیه همه‌ی آن‌ها را زیر سقف نگه می‌دارد */
const TP_MARGIN_DB = 0.6, MASTER_MAX_GAIN_DB = 30;
function bessI0(x) { let s = 1, t = 1; for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-14 * s) break; } return s; }
function tpKernel(frac) {
  const H = TP_T / 2, h = new Float64Array(TP_T), i0b = bessI0(TP_BETA); let s = 0;
  for (let k = 0; k < TP_T; k++) {
    const t = (k - (H - 1)) - frac, u = t / H;
    const sinc = Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const w = Math.abs(u) < 1 ? bessI0(TP_BETA * Math.sqrt(1 - u * u)) / i0b : 0;
    h[k] = sinc * w; s += h[k];
  }
  for (let k = 0; k < TP_T; k++) h[k] /= s;
  return h;
}
const TP_F = [0.25, 0.5, 0.75].map(tpKernel);              // ۴ برابر (استاندارد BS.1770)
const TP_F8 = [0.125, 0.375, 0.625, 0.875].map(tpKernel);  // فازهای میانیِ ۸ برابر، فقط نزدیک سقف استفاده می‌شود
/* فیلتر ۴ برابرِ ۴۹نمونه‌ای با پنجره‌ی هن، همان که libebur128 و بسیاری از مترهای BS.1770 دارند؛
   فاز p (۱ تا ۳) در زمان n+p/4 برابر Σ TP_STD[p-1][i]·x[n+6−i] است. لیمیتر خروجی را با هر دو هسته می‌سنجد تا با مترهای استاندارد هم هم‌خوان باشد */
const TP_STD = (() => {
  const taps = 49, h = new Float64Array(taps);
  for (let j = 0; j < taps; j++) { let m = j - (taps - 1) / 2, c = 1; if (Math.abs(m) > 1e-9) { m *= Math.PI / 4; c = Math.sin(m) / m; } h[j] = c * 0.5 * (1 - Math.cos(2 * Math.PI * j / (taps - 1))); }
  return [1, 2, 3].map((p) => { const o = []; for (let i = 0; p + 4 * i < taps; i++) o.push(h[p + 4 * i]); return Float64Array.from(o); });
})();
function stdPeak(x, n) { // فقط وقتی n دور از لبه‌هاست صدا زده می‌شود
  let m = 0;
  for (let p = 0; p < 3; p++) { const h = TP_STD[p]; let a = 0; for (let i = 0; i < h.length; i++) a += h[i] * x[n + 6 - i]; a = Math.abs(a); if (a > m) m = a; }
  return m;
}
/* نُرم ℓ1 هسته‌ها: هر نقطه‌ی میان‌یابی‌شده حداکثر این‌قدر بزرگ‌تر از بزرگ‌ترین نمونه‌ی پنجره‌اش می‌شود */
const TP_L1 = Math.max(...TP_F.concat(TP_F8).map((h) => h.reduce((a, v) => a + Math.abs(v), 0)));
/* بزرگ‌ترین مقدار قدرمطلق در چهار فاز میانی بین نمونه‌ی n و n+1 */
function finePeak(x, n) {
  const N = x.length, T = TP_T, H1 = T / 2 - 1, edge = n < H1 || n >= N - (T - H1 - 1);
  let m = 0;
  for (let j = 0; j < 4; j++) {
    const h = TP_F8[j]; let a = 0;
    if (!edge) { for (let k = 0; k < T; k++) a += h[k] * x[n - H1 + k]; }
    else { for (let k = 0; k < T; k++) { const i = n - H1 + k; if (i >= 0 && i < N) a += h[k] * x[i]; } }
    a = Math.abs(a); if (a > m) m = a;
  }
  return m;
}
/* بیشینه قدرمطلق؛ اگر env داده شود پیک هر نمونه (در صورت tp شامل نقاط میان‌یابی‌شده) نوشته می‌شود */
/* gate (اختیاری): اگر کران بالای پنجره × نُرم ℓ1 از gate کمتر باشد، میان‌یابی لازم نیست؛
   dirty (اختیاری): فقط جاهایی که علامت دارند بررسی می‌شوند (سایر جاها همان پیک نمونه‌ای را می‌گیرند) */
function peakEnv(L, R, tp, env, fineThr, gate, dirty) {
  const N = L.length, h1 = TP_F[0], h2 = TP_F[1], h3 = TP_F[2], T = TP_T, H1 = T / 2 - 1, hiEdge = N - (T - H1 - 1);
  let mx = 0, bm = null;
  const BB = 16, sh = 4; // بلوک‌های ۱۶تایی برای کران بالای سریع
  if (tp && gate !== undefined) {
    bm = new Float32Array((N >> sh) + 3);
    for (let n = 0; n < N; n++) { let v = Math.abs(L[n]); const w = Math.abs(R[n]); if (w > v) v = w; if (v > bm[n >> sh]) bm[n >> sh] = v; }
  }
  const gl = gate === undefined ? 0 : gate / TP_L1;
  for (let n = 0; n < N; n++) {
    let p = Math.abs(L[n]); const r0 = Math.abs(R[n]); if (r0 > p) p = r0;
    let work = tp;
    if (work && dirty && !dirty[n]) work = false;
    if (work && bm) {
      const j0 = Math.max(0, n - H1) >> sh, j1 = Math.min(N - 1, n + T - H1 - 1) >> sh;
      let b = bm[j0]; for (let j = j0 + 1; j <= j1; j++) if (bm[j] > b) b = bm[j];
      if (b <= gl) work = false;
    }
    if (work) {
      for (let c = 0; c < 2; c++) {
        const x = c ? R : L; let a1 = 0, a2 = 0, a3 = 0;
        if (n >= H1 && n < hiEdge) {
          for (let k = 0; k < T; k++) { const v = x[n - H1 + k]; a1 += h1[k] * v; a2 += h2[k] * v; a3 += h3[k] * v; }
        } else {
          for (let k = 0; k < T; k++) { const i = n - H1 + k; const v = (i >= 0 && i < N) ? x[i] : 0; a1 += h1[k] * v; a2 += h2[k] * v; a3 += h3[k] * v; }
        }
        a1 = Math.abs(a1); a2 = Math.abs(a2); a3 = Math.abs(a3);
        if (a1 > p) p = a1; if (a2 > p) p = a2; if (a3 > p) p = a3;
      }
      // نزدیک سقف: ۴ فاز میانیِ ۸ برابر هم بررسی می‌شود (فاصله‌ی ۴ برابر تا حدود ۰٫۲ dB می‌تواند پیک را کم ببیند)
      if (fineThr !== undefined && p > fineThr) {
        const f1 = finePeak(L, n), f2 = finePeak(R, n); if (f1 > p) p = f1; if (f2 > p) p = f2;
        if (n >= 8 && n < N - 8) { const s1 = stdPeak(L, n), s2 = stdPeak(R, n); if (s1 > p) p = s1; if (s2 > p) p = s2; }
      }
    }
    if (env) env[n] = p;
    if (p > mx) mx = p;
  }
  return mx;
}

/* ---------- FFT و طیف میانگین ---------- */
function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -TWO_PI / len, wr = Math.cos(ang), wi = Math.sin(ang), hl = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < hl; k++) {
        const a = i + k, b = a + hl;
        const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi; re[a] += vr; im[a] += vi;
        const nc = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nc;
      }
    }
  }
}
const OCT_C = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
function avgSpectrum(L, R, fs) {
  const NF = 16384, hop = 32768, N = L.length;
  const win = new Float64Array(NF); for (let i = 0; i < NF; i++) win[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / NF);
  const re = new Float64Array(NF), im = new Float64Array(NF);
  const frames = [];
  for (let s = 0; s + NF <= N; s += hop) {
    let e = 0; for (let i = 0; i < NF; i += 8) e += L[s + i] * L[s + i] + R[s + i] * R[s + i];
    frames.push([s, e]);
  }
  if (!frames.length && N > 0) frames.push([0, 1]);
  const meanE = frames.reduce((a, f) => a + f[1], 0) / Math.max(1, frames.length);
  const use = frames.filter((f) => f[1] >= meanE * 0.01);
  const pw = new Float64Array(NF / 2 + 1);
  for (const f of use) {
    const s = f[0];
    for (let i = 0; i < NF; i++) { const idx = s + i; re[i] = idx < N ? L[idx] * win[i] : 0; im[i] = idx < N ? R[idx] * win[i] : 0; }
    fftInPlace(re, im);
    for (let k = 0; k <= NF / 2; k++) {
      const k2 = (NF - k) % NF;
      pw[k] += (re[k] * re[k] + im[k] * im[k] + re[k2] * re[k2] + im[k2] * im[k2]) / 2;
    }
  }
  const cnt = Math.max(1, use.length), bw = fs / NF, scale = 1 / (cnt * NF * NF * 0.375);
  const bandSum = (lo, hi) => { let s = 0; const a = Math.max(1, Math.ceil(lo / bw)), b = Math.min(NF / 2, Math.floor(hi / bw)); for (let k = a; k <= b; k++) s += pw[k]; return s * scale; };
  const fc3 = [], db3 = [];
  for (let j = -16; j <= 13; j++) {
    const fc = 1000 * Math.pow(2, j / 3); if (fc * 1.12 > fs / 2) break;
    fc3.push(fc); db3.push(10 * Math.log10(bandSum(fc / 1.1225, fc * 1.1225) + 1e-14));
  }
  const oct = OCT_C.map((fc) => 10 * Math.log10(bandSum(fc / 1.4142, fc * 1.4142) + 1e-14));
  return { fc: fc3, db: db3, oct };
}

/* ---------- تحلیل کامل یک ترک ---------- */
function analyzeAll(L, R, fs, progress) {
  const N = L.length, pr = progress || (() => {});
  pr(0.05, 'اندازه‌گیری لودنس');
  const lo = measureLoudness(L, R, fs);
  pr(0.35, 'اندازه‌گیری True Peak');
  const tpLin = peakEnv(L, R, true, null);
  let sp = 0, clip = 0, sLR = 0, sLL = 0, sRR = 0, sM = 0, sS = 0, dc = 0;
  for (let n = 0; n < N; n++) {
    const l = L[n], r = R[n], al = Math.abs(l), ar = Math.abs(r);
    if (al > sp) sp = al; if (ar > sp) sp = ar;
    if (al >= 0.9995 || ar >= 0.9995) clip++;
    sLR += l * r; sLL += l * l; sRR += r * r;
    const m = (l + r) * 0.5, s = (l - r) * 0.5; sM += m * m; sS += s * s; dc += m;
  }
  const corr = sLL > 0 && sRR > 0 ? sLR / Math.sqrt(sLL * sRR) : 1;
  pr(0.6, 'تحلیل طیف');
  const spec = avgSpectrum(L, R, fs);
  const B = 1000, wmin = new Float32Array(B), wmax = new Float32Array(B), per = Math.max(1, Math.floor(N / B));
  for (let b = 0; b < B; b++) {
    let mn = 0, mx = 0; const s = b * per, e = Math.min(N, s + per);
    for (let i = s; i < e; i += 2) { const v = (L[i] + R[i]) * 0.5; if (v < mn) mn = v; if (v > mx) mx = v; }
    wmin[b] = mn; wmax[b] = mx;
  }
  pr(1, 'آماده');
  return {
    fs, N, duration: N / fs, lufs: lo.integrated, stMax: lo.stMax, momMax: lo.momMax, lra: lo.lra, st: lo.st,
    tp: linToDb(tpLin), samplePeak: linToDb(sp), plr: linToDb(tpLin) - lo.integrated,
    corr, widthDb: 10 * Math.log10((sS + 1e-18) / (sM + 1e-18)), dc: dc / Math.max(1, N), clip,
    spec: { fc: spec.fc, db: spec.db }, oct: spec.oct, wave: { min: wmin, max: wmax }
  };
}

/* ---------- پیشنهاد تعادل تُن (۴ باند EQ) بر پایه طیف اکتاو و هدف ---------- */
const TARGET_OCT = [-9, -3, 0, 1, 0.5, 0, -2, -4.5, -7.5, -12];
function normOct(o) { let m = 0; for (let i = 2; i <= 7; i++) m += o[i]; m /= 6; return o.map((v) => v - m); }
function suggestEQ(srcOct, refOct) {
  const a = normOct(srcOct), b = normOct(refOct || TARGET_OCT), d = a.map((v, i) => b[i] - v);
  const cl = (v, m) => Math.max(-m, Math.min(m, v)), rd = (v) => Math.round(v * 0.7 * 2) / 2;
  return {
    ls: rd(cl(0.2 * d[0] + 0.4 * d[1] + 0.4 * d[2], 4)),
    lm: rd(cl((d[3] + d[4]) / 2, 3)),
    pr: rd(cl((d[6] + d[7]) / 2, 3)),
    hs: rd(cl((d[8] + d[9]) / 2, 4))
  };
}

'use strict';
/* ===== زنجیره مسترینگ: EQ، مولتی‌باند، عرض استریو، ساچوریشن، لیمیتر ===== */

/* فیلتر لینکویتز-رایلی مرتبه ۴ (دو بایکوآد باترورث پشت‌سرهم) */
class LR4 {
  constructor(fs, f0) {
    const c = rbj('lp', fs, f0, 0.70710678, 0), d = rbj('hp', fs, f0, 0.70710678, 0);
    this.lp1 = new Biq(c); this.lp2 = new Biq(c); this.hp1 = new Biq(d); this.hp2 = new Biq(d);
  }
  split(x, lo, hi, tmp, n) {
    const N = n === undefined ? x.length : n;
    this.lp1.process(x, tmp, 0, N); this.lp2.process(tmp, lo, 0, N);
    this.hp1.process(x, tmp, 0, N); this.hp2.process(tmp, hi, 0, N);
  }
}

/* کمپرسور ساده با آشکارساز RMS لینک‌شده بین دو کانال و زانوی نرم؛ حالت داخلی بین بلوک‌ها حفظ می‌شود */
function makeCompressor(fs, p) {
  const thr = p.thr, ratio = p.ratio, knee = 6;
  const aA = Math.exp(-1 / (fs * p.atk / 1000)), aR = Math.exp(-1 / (fs * p.rel / 1000));
  const aRms = Math.exp(-1 / (fs * 0.01));
  let ms = 0, gr = 0;
  const mk = Math.pow(10, p.makeup / 20);
  return (a, b, s, e) => {
    for (let n = s; n < e; n++) {
      const l = a[n], r = b[n];
      ms = aRms * ms + (1 - aRms) * (l * l + r * r) * 0.5;
      const lv = 10 * Math.log10(ms + 1e-14), over = lv - thr;
      let red = 0;
      if (2 * over < -knee) red = 0;
      else if (2 * Math.abs(over) <= knee) { const t = over + knee / 2; red = (1 - 1 / ratio) * t * t / (2 * knee); }
      else red = (1 - 1 / ratio) * over;
      gr = red > gr ? aA * gr + (1 - aA) * red : aR * gr + (1 - aR) * red;
      const g = Math.pow(10, -gr / 20) * mk;
      a[n] = l * g; b[n] = r * g;
    }
  };
}
function compressBand(a, b, fs, p) { makeCompressor(fs, p)(a, b, 0, a.length); }

/* اندازه‌ی بلوک پردازش جریانی: حافظه‌ی کاری مستقل از طول ترک می‌ماند */
const BLK = 1 << 16;

/* مولتی‌باند ۳ باندی: برش‌ها در ۱۵۰ و ۴۰۰۰ هرتز (بلوکی؛ خروجی با نسخه‌ی تمام‌آرایه یکسان است) */
function multiband(L, R, fs, amt, cuts) {
  if (amt <= 0.001) return;
  const N = L.length, c1 = cuts ? cuts[0] : 150, c2 = cuts ? cuts[1] : 4000;
  const k = amt; // ۰ تا ۱
  const P = [
    { thr: -24 + 0 * k, ratio: 1 + 1.6 * k, atk: 30, rel: 180, makeup: 0.6 * k },
    { thr: -26, ratio: 1 + 1.2 * k, atk: 15, rel: 120, makeup: 0.5 * k },
    { thr: -30, ratio: 1 + 1.0 * k, atk: 5, rel: 90, makeup: 0.4 * k }
  ];
  const comp = P.map((p) => makeCompressor(fs, p));
  const nb = Math.min(BLK, N), mk = () => new Float32Array(nb);
  const xl = mk(), xr = mk(), rest = mk(), tmp = mk(), loL = mk(), midL = mk(), hiL = mk(), loR = mk(), midR = mk(), hiR = mk();
  const fl1 = new LR4(fs, c1), fl2 = new LR4(fs, c2), fr1 = new LR4(fs, c1), fr2 = new LR4(fs, c2);
  for (let s = 0; s < N; s += BLK) {
    const n = Math.min(BLK, N - s);
    xl.set(L.subarray(s, s + n)); xr.set(R.subarray(s, s + n));
    fl1.split(xl, loL, rest, tmp, n); fl2.split(rest, midL, hiL, tmp, n);
    fr1.split(xr, loR, rest, tmp, n); fr2.split(rest, midR, hiR, tmp, n);
    comp[0](loL, loR, 0, n); comp[1](midL, midR, 0, n); comp[2](hiL, hiR, 0, n);
    for (let i = 0; i < n; i++) { L[s + i] = loL[i] + midL[i] + hiL[i]; R[s + i] = loR[i] + midR[i] + hiR[i]; }
  }
}

/* ساچوریشن ملایم (tanh) با مخلوط خشک/تر */
function saturate(L, R, drive, mix) {
  if (mix <= 0.001) return;
  const g = 1 + drive * 3, inv = 1 / Math.tanh(g);
  for (let n = 0; n < L.length; n++) {
    L[n] = (1 - mix) * L[n] + mix * Math.tanh(L[n] * g) * inv;
    R[n] = (1 - mix) * R[n] + mix * Math.tanh(R[n] * g) * inv;
  }
}

/* عرض استریو با Mid/Side؛ زیر ۱۲۰ هرتز مونو می‌شود تا باس متمرکز بماند */
function widen(L, R, fs, width, monoBelow) {
  const N = L.length;
  const hp1 = new Biq(rbj('hp', fs, monoBelow, 0.70710678, 0)), hp2 = new Biq(rbj('hp', fs, monoBelow, 0.70710678, 0));
  const S = new Float32Array(N);
  for (let n = 0; n < N; n++) S[n] = (L[n] - R[n]) * 0.5;
  hp1.process(S, S, 0, N); hp2.process(S, S, 0, N);
  for (let n = 0; n < N; n++) {
    const m = (L[n] + R[n]) * 0.5, s = S[n] * width;
    L[n] = m + s; R[n] = m - s;
  }
}

/* لیمیتر بیش‌نگر با پیک واقعی. سه بخش دارد:
   limiterGains: از پیک واقعی هر نمونه (env) منحنی گین را می‌سازد (گین لازم ← کمینه‌ی پنجره ← روان‌سازی)
   limiterApply: گین را به سیگنال می‌زند و برای اطمینان قطع نهایی نمونه‌ای انجام می‌دهد
   فقط یک آرایه‌ی N‌تایی (sm) و چند بافر کوچک لازم است */
function limiterGains(env, N, fs, ceilDb, relMs, gain, sm) {
  const ceil = dbToLin(ceilDb);
  const look = Math.max(8, Math.round(fs * 0.0015));
  const W = look * 2 + 1; // پنجره‌ی کمینه‌ی لغزان (صف یکنوا روی بافر حلقوی)
  let cap = 2; while (cap < W + 2) cap <<= 1;
  const mask = cap - 1, dq = new Int32Array(cap), nv = new Float32Array(cap);
  const win = look + 1, ring = new Float32Array(win).fill(1); // میانگین متحرک علّی به طول look+1
  const aRel = Math.exp(-1 / (fs * relMs / 1000));
  let h = 0, t = 0, acc = win, ri = 0, g = 1;
  for (let n = 0; n < N + look; n++) {
    if (n < N) {
      const e = env[n] * gain; nv[n & mask] = e > ceil ? ceil / e : 1;
      const nd = nv[n & mask];
      while (t > h && nv[dq[(t - 1) & mask] & mask] >= nd) t--;
      dq[t & mask] = n; t++;
    }
    const c = n - look; if (c < 0) continue;
    while (dq[h & mask] < c - look) h++;
    const target = nv[dq[h & mask] & mask];
    g = target < g ? target : target + aRel * (g - target); // حمله فوری، رهایی نمایی
    acc += g - ring[ri]; ring[ri] = g; ri = (ri + 1) % win;
    sm[c] = Math.min(g, acc / win); // گین هرگز بالاتر از لازم نمی‌رود چون کمینه جلو افتاده
  }
}
function limiterApply(L, R, sm, gain, ceil) {
  for (let n = 0, N = L.length; n < N; n++) {
    const gg = sm[n] * gain; L[n] *= gg; R[n] *= gg;
    if (L[n] > ceil) L[n] = ceil; else if (L[n] < -ceil) L[n] = -ceil;
    if (R[n] > ceil) R[n] = ceil; else if (R[n] < -ceil) R[n] = -ceil;
  }
}
function limiterEnv(L, R, fs, ceilDb, relMs, env, gain) {
  const sm = new Float32Array(L.length);
  limiterGains(env, L.length, fs, ceilDb, relMs, gain, sm);
  limiterApply(L, R, sm, gain, dbToLin(ceilDb));
}
function limiter(L, R, fs, ceilDb, relMs, useTP) {
  const env = new Float32Array(L.length);
  peakEnv(L, R, useTP !== false, env);
  limiterEnv(L, R, fs, ceilDb, relMs, env, 1);
}
/* گین لیمیتر بین نمونه‌ها ثابت نیست، پس پیک واقعیِ بعد از گین کمی (تا حدود ۰٫۳ dB) از سقف بالاتر می‌رود.
   اینجا پیک واقعی خود خروجی دوباره اندازه‌گیری و در صورت لزوم با یک پاس کوچک اصلاح می‌شود؛ تعداد پاس‌های انجام‌شده برگردانده می‌شود */
function tpGuard(L, R, fs, ceilDb, relMs, env, sm) {
  const ceil = dbToLin(ceilDb), lim = ceil * 1.0005, N = L.length, H1 = TP_T / 2 - 1;
  let done = 0, dirty = null;
  for (let it = 0; it < TP_GUARD_PASSES; it++) {
    // پاس اول کل ترک را می‌سنجد؛ پاس‌های بعدی فقط جاهایی را که پاس قبل تغییر داده
    if (peakEnv(L, R, true, env, ceil * 0.93, lim, dirty || undefined) <= lim) break; // رواداری ۰٫۰۰۴ dB
    // فقط نمونه‌های متخلف حاشیه‌ی کوچک (۰٫۰۳۵ dB) می‌گیرند تا پاس بعد سریع همگرا شود؛ بقیه‌ی ترک دست‌نخورده می‌ماند
    for (let n = 0; n < N; n++) { const e = env[n]; env[n] = e > lim ? e * 1.004 : (e > ceil ? ceil : e); }
    limiterGains(env, N, fs, ceilDb, relMs, 1, sm);
    if (!dirty) dirty = new Uint8Array(N); else dirty.fill(0);
    for (let n = 0, upto = 0; n < N; n++) if (sm[n] < 0.99) { // نمونه‌هایی که گینشان تغییر کرد + همسایه‌هایی که هسته‌ی میان‌یاب آن‌ها را می‌بیند
      const a = Math.max(upto, n - H1 - 2), b = Math.min(N - 1, n + H1 + 2);
      for (let m = a; m <= b; m++) dirty[m] = 1;
      upto = b + 1;
    }
    limiterApply(L, R, sm, 1, ceil);
    done++;
  }
  return done;
}

/* ---------- اجرای کامل زنجیره روی کپی ورودی ---------- */
function applyPre(L, R, fs, P) {
  // ۱) فیلتر بالاگذر ۲۰ هرتز برای حذف رامبل
  const h1 = new Biq(rbj('hp', fs, 20, 0.70710678, 0)), h2 = new Biq(rbj('hp', fs, 20, 0.70710678, 0));
  for (const x of [L, R]) { h1.process(x, x, 0, x.length); h2.process(x, x, 0, x.length); h1.x1 = h1.x2 = h1.y1 = h1.y2 = 0; h2.x1 = h2.x2 = h2.y1 = h2.y2 = 0; }
  // ۲) EQ چهار باندی
  const defs = [['ls', 80, 0.7, P.eqLow], ['peak', 300, 0.9, P.eqLowMid], ['peak', 3500, 0.9, P.eqPres], ['hs', 10000, 0.7, P.eqAir]];
  for (const d of defs) {
    if (Math.abs(d[3]) < 0.05) continue;
    const c = rbj(d[0], fs, d[1], d[2], d[3]);
    for (const x of [L, R]) new Biq(c).process(x, x, 0, x.length);
  }
  // ۳) مولتی‌باند، ساچوریشن، عرض
  multiband(L, R, fs, P.comp);
  if (P.satType && P.satType !== 'soft' && typeof saturateTyped === 'function') saturateTyped(L, R, fs, P.satType, P.sat);
  else saturate(L, R, 0.5, P.sat);
  if (Math.abs(P.width - 1) > 0.005) widen(L, R, fs, P.width, 120);
}

/* گین ورودی لیمیتر را با جست‌وجوی دوبخشی طوری پیدا می‌کند که LUFS خروجی به هدف برسد.
   تکرارها فقط لودنس را جریانی اندازه می‌گیرند (بدون ساخت خروجی)، خروجی یک‌بار و درجا ساخته می‌شود */
function masterRender(srcL, srcR, fs, P, progress) {
  const pr = progress || (() => {}), N = srcL.length;
  const L = new Float32Array(srcL), R = new Float32Array(srcR);
  pr(0.03, 'ترمیم صدا');
  let rest = { declipped: 0, extended: 0 };
  if (P.declip || P.bright > 0.01 || P.harsh > 0.01 || P.denoise > 0.01) rest = restore(L, R, fs, P);
  pr(0.1, 'EQ و دینامیک');
  applyPre(L, R, fs, P);
  const ceilDb = P.ceiling - TP_MARGIN_DB, rel = P.release, ceil = dbToLin(ceilDb), ceilF = Math.fround(ceil);
  const env = new Float32Array(N); peakEnv(L, R, true, env); // پیک واقعی با گین خطی مقیاس می‌شود
  const sm = new Float32Array(N);
  const trial = (gdb) => {
    const gain = dbToLin(gdb);
    limiterGains(env, N, fs, ceilDb, rel, gain, sm);
    const km = new KMeter(fs);
    for (let n = 0; n < N; n++) { // همان محاسبه‌ی limiterApply، بی‌نوشتن روی آرایه
      const gg = sm[n] * gain;
      let a = Math.fround(L[n] * gg), b = Math.fround(R[n] * gg);
      if (a > ceil) a = ceilF; else if (a < -ceil) a = -ceilF;
      if (b > ceil) b = ceilF; else if (b < -ceil) b = -ceilF;
      km.push(a, b);
    }
    return km.finish().integrated;
  };
  // سقف گین: روی فایل تقریباً ساکت/نویز، هدف لودنس با ده‌ها dB تقویت نویز «رسیده» نمی‌شود
  const m0 = measureLoudness(L, R, fs).integrated, quiet = m0 <= -69.9;
  const g0 = quiet ? 0 : P.target - m0, gMax = quiet ? 0 : Math.min(MASTER_MAX_GAIN_DB, g0 + 12), gMin = -60;
  const clampG = (v) => Math.max(gMin, Math.min(gMax, v));
  let g = clampG(g0), bestG = g, bestL = -70, prev = null;
  if (quiet) rest.quiet = true;
  for (let it = 0; it < 6; it++) {
    pr(0.2 + it * 0.12, 'تنظیم لودنس و لیمیتر');
    const lufs = trial(g); bestG = g; bestL = lufs;
    const err = P.target - lufs;
    if (Math.abs(err) < 0.05) break;
    if (prev && g > prev.g + 0.5 && lufs - prev.l < 0.02) break; // اشباع: گین بیشتر دیگر لودنس نمی‌دهد (هدف با این سقف شدنی نیست)
    // لیمیتر جلوی افزایش لودنس را می‌گیرد؛ شیب را از دو تکرار آخر تخمین می‌زنیم
    let slope = 0.7;
    if (prev && Math.abs(g - prev.g) > 1e-6) slope = Math.max(0.15, Math.min(1.2, (lufs - prev.l) / (g - prev.g)));
    prev = { g, l: lufs };
    const gNext = clampG(g + err / slope);
    if (Math.abs(gNext - g) < 1e-6) { if (err > 0.05 && g >= gMax - 1e-6) rest.gainCapped = true; break; }
    g = gNext;
  }
  pr(0.9, 'ساخت خروجی');
  limiterGains(env, N, fs, ceilDb, rel, dbToLin(bestG), sm);
  limiterApply(L, R, sm, dbToLin(bestG), ceil);
  pr(0.94, 'کنترل پیک واقعی');
  const passes = tpGuard(L, R, fs, ceilDb, rel, env, sm);
  pr(0.97, 'اندازه‌گیری نهایی');
  const lufs = passes ? measureLoudness(L, R, fs).integrated : bestL;
  return { L, R, gainDb: bestG, lufs, rest };
}

/* ---------- دیدر TPDF و ساخت فایل WAV (۱۶ یا ۲۴ بیت) ---------- */
function encodeWav(L, R, fs, bits, dither) {
  const N = validateAudioInput(L, R, fs, 'WAV');
  if (bits !== 16 && bits !== 24) throw new RangeError('عمق خروجی WAV فقط می‌تواند ۱۶ یا ۲۴ بیت باشد.');
  const bytes = bits / 8, dataLen = N * 2 * bytes;
  if (dataLen > 0xFFFFFFFF - 36) throw new RangeError('حجم فایل از محدودیت WAV/RIFF بیشتر است.');
  const buf = new ArrayBuffer(44 + dataLen), dv = new DataView(buf);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, fs, true); dv.setUint32(28, fs * 2 * bytes, true); dv.setUint16(32, 2 * bytes, true); dv.setUint16(34, bits, true);
  ws(36, 'data'); dv.setUint32(40, dataLen, true);
  const max = Math.pow(2, bits - 1) - 1, min = -max - 1;
  let o = 44, seed = 123456789;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let n = 0; n < N; n++) {
    for (let c = 0; c < 2; c++) {
      let v = (c ? R[n] : L[n]) * max;
      if (dither) v += rnd() - rnd();
      v = Math.round(v); if (v > max) v = max; else if (v < min) v = min;
      if (bits === 16) { dv.setInt16(o, v, true); o += 2; }
      else { dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255); o += 3; }
    }
  }
  return buf;
}

/* ---------- پریست‌ها ---------- */
const PRESETS = {
  streaming: { name: 'استریمینگ', note: 'Spotify، YouTube، Tidal، Amazon', target: -14, ceiling: -1.0, release: 120, comp: 0.4, sat: 0.12, width: 1.05, dyn: 'متعادل' },
  apple: { name: 'Apple Music', note: 'هدف حدود ‎-16 LUFS (بدون رقم رسمی)', target: -16, ceiling: -1.0, release: 140, comp: 0.3, sat: 0.08, width: 1.03, dyn: 'دینامیک بیشتر' },
  loud: { name: 'قوی و فشرده', note: 'باشگاه، SoundCloud و پخش مستقیم', target: -9, ceiling: -1.0, release: 70, comp: 0.7, sat: 0.3, width: 1.1, dyn: 'فشرده' },
  gentle: { name: 'ملایم و طبیعی', note: 'آکوستیک، جاز، کلاسیک', target: -16, ceiling: -1.0, release: 200, comp: 0.15, sat: 0, width: 1.0, dyn: 'خیلی دینامیک' }
};

'use strict';
/* ===== ترمیم صدا: تشخیص قطع فرکانس، بازسازی بالاها، ترمیم کلیپ، کاهش زبری ===== */

/* طیف توان میانگین با تفکیک بالا (فریم‌های پرانرژی، هر دو کانال) */
function binPower(L, R, fs) {
  const NF = 16384, hop = 32768, N = L.length;
  const win = new Float64Array(NF); for (let i = 0; i < NF; i++) win[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / NF);
  const fr = [];
  for (let s = 0; s + NF <= N; s += hop) { let e = 0; for (let i = 0; i < NF; i += 8) e += L[s + i] * L[s + i] + R[s + i] * R[s + i]; fr.push([s, e]); }
  if (!fr.length) return null;
  const mean = fr.reduce((a, f) => a + f[1], 0) / fr.length, use = fr.filter((f) => f[1] >= mean * 0.05);
  const re = new Float64Array(NF), im = new Float64Array(NF), pw = new Float64Array(NF / 2 + 1);
  for (const f of use) {
    const s = f[0];
    for (let i = 0; i < NF; i++) { re[i] = L[s + i] * win[i]; im[i] = R[s + i] * win[i]; }
    fftInPlace(re, im);
    for (let k = 0; k <= NF / 2; k++) { const k2 = (NF - k) % NF; pw[k] += (re[k] * re[k] + im[k] * im[k] + re[k2] * re[k2] + im[k2] * im[k2]) / 2; }
  }
  return { pw, cnt: use.length, NF, bw: fs / NF };
}
function bandDb(bp, f1, f2) { // میانگین توان هر بین، بر حسب dB
  const a = Math.max(1, Math.floor(f1 / bp.bw)), b = Math.min(bp.pw.length - 1, Math.ceil(f2 / bp.bw));
  let s = 0, c = 0; for (let k = a; k <= b; k++) { s += bp.pw[k]; c++; }
  return 10 * Math.log10(s / Math.max(1, c) / bp.cnt + 1e-20);
}
/* منحنی طیف برای نمودار: باندهای یک‌ششم اکتاو تا نیکویست (مجموع انرژی هر باند) */
function spec6(bp, fs) {
  const fc = [], db = [], r = Math.pow(2, 1 / 12);
  for (let f = 31.5; f * r < fs / 2 - 100; f *= Math.pow(2, 1 / 6)) {
    const a = Math.max(1, Math.floor(f / r / bp.bw)), b = Math.min(bp.pw.length - 1, Math.ceil(f * r / bp.bw));
    let s = 0; for (let k = a; k <= b; k++) s += bp.pw[k];
    fc.push(f); db.push(10 * Math.log10(s / bp.cnt / (bp.NF * bp.NF * 0.375) + 1e-14));
  }
  return { fc, db };
}
/* قطع فرکانس: افت شدید (حداقل ۲۲ دسی‌بل در ۱٫۲ کیلوهرتز) که بعدش کف باقی بماند */
function detectCutoff(bp, fs) {
  if (!bp) return { hz: 0 };
  const W = 300, nyq = fs / 2, edges = [];
  for (let f = 6000; f + W <= nyq - 200; f += W) edges.push(f);
  const lv = edges.map((f) => bandDb(bp, f, f + W)), n = lv.length;
  for (let i = 0; i + 4 < n; i++) {
    if (lv[i] - lv[i + 4] < 22) continue;
    let ok = true; for (let j = i + 4; j < n; j++) if (lv[j] > lv[i + 4] + 10) { ok = false; break; }
    if (!ok) continue;
    let j = i; while (j + 1 < n && lv[j + 1] >= lv[i] - 8) j++;
    const hz = edges[j] + W;
    return (hz >= 8000 && hz < nyq - 1500) ? { hz } : { hz: 0 };
  }
  return { hz: 0 };
}

/* ---- ترمیم نقاط ترکیده با درون‌یابی هرمیت ---- */
function clipLevel(x) { let m = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > m) m = a; } return m; }
function declipChannel(x, apply) {
  const N = x.length, mx = clipLevel(x); if (mx < 0.2) return 0;
  const th = mx * 0.995; let runs = 0, i = 0;
  while (i < N) {
    if (Math.abs(x[i]) >= th) {
      const sign = x[i] > 0 ? 1 : -1; let j = i;
      while (j + 1 < N && x[j + 1] * sign >= th) j++;
      const len = j - i + 1;
      if (len >= 3 && len <= 64 && i >= 3 && j < N - 3) {
        runs++;
        if (apply) {
          const y0 = x[i - 1], y1 = x[j + 1], m0 = x[i - 1] - x[i - 2], m1 = x[j + 2] - x[j + 1], T = len + 1, cap = th * 1.6;
          for (let k = 1; k <= len; k++) {
            const t = k / T, t2 = t * t, t3 = t2 * t;
            let v = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * T * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * T * m1;
            if (sign > 0) { if (v < th) v = th; if (v > cap) v = cap; } else { if (v > -th) v = -th; if (v < -cap) v = -cap; }
            x[i + k - 1] = v;
          }
        }
      }
      i = j + 1;
    } else i++;
  }
  return runs;
}
function countClipRuns(L, R) { return declipChannel(L, false) + declipChannel(R, false); }

/* ---- کاهش زبری: کمپرس پویا فقط روی ۲ تا ۶٫۵ کیلوهرتز ---- */
function tameHarsh(L, R, fs, amt) {
  if (amt <= 0.01) return;
  const N = L.length, nb = Math.min(BLK, N), mk = () => new Float32Array(nb);
  const xl = mk(), xr = mk(), lL = mk(), lR = mk(), rL = mk(), rR = mk(), mL = mk(), mR = mk(), hL = mk(), hR = mk(), tmp = mk();
  const bands = (f, s, n) => { // f = [LR4 2k چپ, LR4 6.5k چپ, LR4 2k راست, LR4 6.5k راست]
    xl.set(L.subarray(s, s + n)); xr.set(R.subarray(s, s + n));
    f[0].split(xl, lL, rL, tmp, n); f[1].split(rL, mL, hL, tmp, n);
    f[2].split(xr, lR, rR, tmp, n); f[3].split(rR, mR, hR, tmp, n);
  };
  const mkF = () => [new LR4(fs, 2000), new LR4(fs, 6500), new LR4(fs, 2000), new LR4(fs, 6500)];
  // پاس ۱: انرژی میانگین باند میانی (فیلترها بی‌حالت‌ذخیره دوباره ساخته می‌شوند تا پاس ۲ دقیقاً همان باندها را بسازد)
  let f = mkF(), e = 0;
  for (let s = 0; s < N; s += BLK) { const n = Math.min(BLK, N - s); bands(f, s, n); for (let i = 0; i < n; i += 4) e += (mL[i] * mL[i] + mR[i] * mR[i]) / 2; }
  e /= Math.ceil(N / 4);
  const avgDb = 10 * Math.log10(e + 1e-14);
  const comp = makeCompressor(fs, { thr: avgDb + 1, ratio: 1 + 3 * amt, atk: 4, rel: 70, makeup: 0 });
  f = mkF();
  for (let s = 0; s < N; s += BLK) {
    const n = Math.min(BLK, N - s); bands(f, s, n); comp(mL, mR, 0, n);
    for (let i = 0; i < n; i++) { L[s + i] = lL[i] + mL[i] + hL[i]; R[s + i] = lR[i] + mR[i] + hR[i]; }
  }
}

/* ---- بازسازی بالاها: هارمونیک تولید می‌شود و با سطح باند زیر قطع تنظیم می‌گردد ---- */
function exciteChannel(x, fs, fc, fhi) {
  const N = x.length, o = new Float32Array(N), nb = Math.min(BLK, N), mk = () => new Float32Array(nb);
  const xb = mk(), t = mk(), a = mk(), b = mk(), y = mk(), h = mk(), ob = mk();
  const s1 = new LR4(fs, fc * 0.5), s2 = new LR4(fs, fc * 0.95), s3 = new LR4(fs, fc), s4 = new LR4(fs, fhi);
  const k = Math.exp(-1 / (fs * 0.015)); let env = 1e-8;
  for (let s = 0; s < N; s += BLK) {
    const n = Math.min(BLK, N - s);
    xb.set(x.subarray(s, s + n));
    s1.hp1.process(xb, t, 0, n); s1.hp2.process(t, a, 0, n);   // a = بالاتر از fc/2
    s2.lp1.process(a, a, 0, n); s2.lp2.process(a, b, 0, n);    // b = بین fc/2 و 0.95fc
    for (let i = 0; i < n; i++) { const v = b[i]; env = k * env + (1 - k) * v * v; const r = Math.sqrt(env) + 1e-6; y[i] = Math.tanh(1.5 * v / r) * r; }
    s3.hp1.process(y, t, 0, n); s3.hp2.process(t, h, 0, n);    // فقط هارمونیک‌های بالای fc
    s4.lp1.process(h, t, 0, n); s4.lp2.process(t, ob, 0, n);   // و زیر fhi
    o.set(ob.subarray(0, n), s);
  }
  return o;
}
function extendHighs(L, R, fs, amount, fcIn, bp) {
  if (amount <= 0.01 || !bp) return 0;
  const nyq = fs / 2, fc = fcIn || 12000; if (fc > nyq - 1800) return 0;
  const fhi = Math.min(fc * 1.7, nyq * 0.93);
  const eL = exciteChannel(L, fs, fc, fhi), eR = exciteChannel(R, fs, fc, fhi);
  const bpE = binPower(eL, eR, fs); if (!bpE) return 0;
  // توان مرجع هر بین زیر قطع، ۷ دسی‌بل کمتر در قطع و ۱۲ دسی‌بل افت در هر اکتاو
  const ref = Math.pow(10, bandDb(bp, fc * 0.65, fc * 0.95) / 10), a = Math.ceil(fc / bp.bw), b = Math.min(bp.pw.length - 1, Math.floor(fhi / bp.bw));
  let tgt = 0, act = 0;
  for (let kk = a; kk <= b; kk++) { const f = kk * bp.bw; tgt += ref * Math.pow(10, -0.7 - 1.2 * Math.log2(f / fc)); act += bpE.pw[kk] / bpE.cnt; }
  if (!(act > 0)) return 0;
  const g = Math.min(8, Math.sqrt(tgt / act)) * amount;
  for (let n = 0; n < L.length; n++) { L[n] += g * eL[n]; R[n] += g * eR[n]; }
  return fc;
}

/* ---- اجرای ترمیم روی کپی کار ---- */
function restore(L, R, fs, Pr) {
  const out = { declipped: 0, extended: 0, denoised: 0 };
  if (Pr.declip) out.declipped = declipChannel(L, true) + declipChannel(R, true);
  if (Pr.denoise > 0.01) { denoise(L, R, fs, Pr.denoise); out.denoised = Pr.denoise; }
  if (Pr.harsh > 0.01) tameHarsh(L, R, fs, Pr.harsh);
  if (Pr.bright > 0.01) { const bp = binPower(L, R, fs); if (bp) out.extended = extendHighs(L, R, fs, Pr.bright, detectCutoff(bp, fs).hz, bp); }
  return out;
}

'use strict';
/* ===== گرمای هارمونیک، کاهش نویز، تشخیص تُن و تمپو ===== */

function ifftInPlace(re, im) {
  const n = re.length;
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fftInPlace(re, im);
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
}

/* ---- ساچوریشن سه‌گانه: soft (متقارن)، tube (هارمونیک زوج)، tape (نرم با کاهش بالا) ---- */
function saturateTyped(L, R, fs, type, mix) {
  if (mix <= 0.001) return;
  const g = 2.5, b = 0.25, tb = Math.tanh(b);
  const invS = 1 / Math.tanh(g), invT = 1 / Math.max(Math.tanh(g + b) - tb, tb - Math.tanh(-g + b)), aLp = 1 - Math.exp(-2 * Math.PI * 9000 / fs);
  for (const x of [L, R]) {
    let xp = 0, yp = 0, lp = 0;
    for (let n = 0; n < x.length; n++) {
      const v = x[n]; let w;
      if (type === 'tube') {
        const y = (Math.tanh(g * v + b) - tb) * invT;
        const o = y - xp + 0.9995 * yp; xp = y; yp = o; w = o; // مسدودکننده DC
      } else if (type === 'tape') {
        lp += aLp * (Math.tanh(g * v) * invS - lp); w = lp;
      } else w = Math.tanh(g * v) * invS;
      x[n] = (1 - mix) * v + mix * w;
    }
  }
}

/* ---- کاهش نویز: حذف طیفی با پروفایل نویز خودکار (۱۰٪ پایین دامنه‌ها در هر بین) ---- */
function denoiseChannel(x, amt) {
  const NF = 2048, H = 512, nb = NF / 2 + 1, N0 = x.length;
  const N = N0 + 2 * NF, xp = new Float32Array(N); xp.set(x, NF);
  const frames = Math.floor((N - NF) / H) + 1;
  const win = new Float64Array(NF); for (let i = 0; i < NF; i++) win[i] = Math.sin(Math.PI * (i + 0.5) / NF);
  const re = new Float64Array(NF), im = new Float64Array(NF);
  const pick = Math.min(frames, 400), mags = new Float32Array(pick * nb);
  for (let p = 0; p < pick; p++) {
    const s = Math.floor(p * (frames - 1) / Math.max(1, pick - 1)) * H;
    for (let i = 0; i < NF; i++) { re[i] = xp[s + i] * win[i]; im[i] = 0; }
    fftInPlace(re, im);
    for (let k = 0; k < nb; k++) mags[p * nb + k] = Math.hypot(re[k], im[k]);
  }
  const noise = new Float64Array(nb), col = new Float32Array(pick), q = Math.floor(0.1 * (pick - 1));
  for (let k = 0; k < nb; k++) { for (let p = 0; p < pick; p++) col[p] = mags[p * nb + k]; col.sort(); noise[k] = col[q] * 3.2; }
  // قله‌های باریک پایدار (تُن‌های ممتد) نویز حساب نشوند: سقف نسبت به میانه همسایه‌ها
  const cap = new Float64Array(nb);
  for (let k = 0; k < nb; k++) { const w = []; for (let j = -16; j <= 16; j++) { const kk = k + j; if (kk >= 0 && kk < nb) w.push(noise[kk]); } w.sort((a, b) => a - b); cap[k] = Math.min(noise[k], 1.6 * w[w.length >> 1]); }
  const nz = new Float64Array(nb);
  for (let k = 0; k < nb; k++) { let s = 0, c = 0; for (let j = -3; j <= 3; j++) { const kk = k + j; if (kk >= 0 && kk < nb) { s += cap[kk]; c++; } } nz[k] = s / c; }
  const alpha = 1 + 2 * amt, gmin = Math.pow(10, -(6 + 18 * amt) / 20), out = new Float32Array(N);
  const G = new Float64Array(nb), gp = new Float64Array(nb).fill(1);
  for (let f = 0; f < frames; f++) {
    const s = f * H;
    for (let i = 0; i < NF; i++) { re[i] = xp[s + i] * win[i]; im[i] = 0; }
    fftInPlace(re, im);
    for (let k = 0; k < nb; k++) { const m2 = re[k] * re[k] + im[k] * im[k]; G[k] = Math.sqrt(Math.max(gmin * gmin, 1 - alpha * nz[k] * nz[k] / (m2 + 1e-20))); }
    for (let k = 0; k < nb; k++) {
      const a = G[Math.max(0, k - 1)], c = G[Math.min(nb - 1, k + 1)];
      const gs = (a + 2 * G[k] + c) / 4, gt = gs > gp[k] ? gs : 0.6 * gp[k] + 0.4 * gs; gp[k] = gt;
      re[k] *= gt; im[k] *= gt; if (k > 0 && k < NF / 2) { re[NF - k] *= gt; im[NF - k] *= gt; }
    }
    ifftInPlace(re, im);
    for (let i = 0; i < NF; i++) out[s + i] += re[i] * win[i] * 0.5;
  }
  for (let i = 0; i < N0; i++) x[i] = out[NF + i];
}
function denoise(L, R, fs, amt) { if (amt <= 0.01 || L.length < 4096) return; denoiseChannel(L, amt); denoiseChannel(R, amt); }

/* ---- تشخیص گام (کلید) با قالب‌های کرومهل-کانسلر ---- */
const KS_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function keyFromHist(h) {
  const corr = (a, b) => { let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; } ma /= 12; mb /= 12; let n = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return n / Math.sqrt(da * db + 1e-20); };
  let best = { tonic: 0, minor: false, score: -2 };
  for (let m = 0; m < 2; m++) for (let t = 0; t < 12; t++) {
    const prof = (m ? KS_MIN : KS_MAJ), rot = new Array(12); for (let i = 0; i < 12; i++) rot[i] = prof[((i - t) % 12 + 12) % 12];
    const s = corr(h, rot); if (s > best.score) best = { tonic: t, minor: !!m, score: s };
  }
  return best;
}
function mixKey(bp, fs) {
  if (!bp) return null;
  const h = new Array(12).fill(0);
  for (let k = Math.ceil(65 / bp.bw); k < Math.min(bp.pw.length, Math.floor(2100 / bp.bw)); k++) {
    const f = k * bp.bw, midi = 69 + 12 * Math.log2(f / 440), pc = ((Math.round(midi) % 12) + 12) % 12;
    h[pc] += Math.sqrt(bp.pw[k] / bp.cnt);
  }
  return keyFromHist(h);
}

/* ---- تمپو: شار طیفی + خودهمبستگی با ترجیح محدوده معمول ---- */
/* همان الگوریتم studio-worker (یک منبع حقیقت برای تمپو)؛ ۰ یعنی نامشخص */
function estimateBpmCore(L, R, fs) {
  if (!Number.isFinite(fs) || fs < 4000 || fs > 192000 || !L || !R || L.length !== R.length) return { bpm: null, confidence: 0 };
  const x = ((x) => { for (let i = 0; i < x.length; i++) x[i] = 0.5 * (L[i] + R[i]); return x; })(new Float32Array(L.length)), step = Math.max(1, Math.floor(fs / 200)), env = [];
  for (let i = 0; i + step <= x.length; i += step) { let e = 0; for (let j = 0; j < step; j++) e += x[i + j] * x[i + j]; env.push(Math.sqrt(e / step)); }
  const rate = fs / step, n = env.length, d = new Float32Array(n); let mean = 0;
  for (let i = 1; i < n; i++) { d[i] = Math.max(0, env[i] - env[i - 1]); mean += d[i]; } mean /= Math.max(1, n - 1);
  if (n < Math.ceil(rate * 1.5) || mean < 1e-6) return { bpm: null, confidence: 0 };
  for (let i = 0; i < n; i++) d[i] -= mean;
  let v0 = 0; for (let i = 0; i < n; i++) v0 += d[i] * d[i]; if (v0 <= 0) return { bpm: null, confidence: 0 };
  const acAt = (lag) => { // fractional-lag autocorrelation (linear interpolation), normalised by variance
    if (lag < 1 || lag >= n - 2) return 0; const li = Math.floor(lag), fr = lag - li; let c = 0;
    for (let i = li + 1; i < n; i++) c += d[i] * (d[i - li] * (1 - fr) + d[i - li - 1] * fr);
    return c / v0 * (n / (n - lag));
  };
  const comb = (bpm) => { const L1 = rate * 60 / bpm; let s = 0, w = 0; for (let m = 1; m <= 4; m++) { const lag = L1 * m; if (lag >= n * 0.5) break; const a = acAt(lag); s += a / m; w += 1 / m; } return w ? s / w : 0; };
  const prior = (bpm) => Math.exp(-0.5 * Math.pow(Math.log2(bpm / 130) / 0.9, 2));
  const sc = new Map(); let bestB = 0, best = -Infinity;
  for (let b = 60; b <= 190; b += 0.5) { const s = comb(b) * prior(b); sc.set(b, s); if (s > best) { best = s; bestB = b; } }
  if (!(best > 0)) return { bpm: null, confidence: 0 };
  let rb = bestB, rs = best; // refine at 0.05 BPM around the best (raw score, no prior: prior is smooth)
  for (let b = bestB - 0.6; b <= bestB + 0.6; b += 0.05) { const s = comb(b) * prior(b); if (s > rs) { rs = s; rb = b; } }
  // confidence: peak vs median of coarse scores (how much the winner stands out)
  const vals = [...sc.values()].sort((a, b) => a - b), med = vals[vals.length >> 1], top2 = (() => { let r = 0; for (const [b, s] of sc) if (Math.abs(b - bestB) > 3 && !(Math.abs(b - bestB * 2) < 3 || Math.abs(b - bestB / 2) < 3) && s > r) r = s; return r; })();
  const confidence = Math.max(0, Math.min(1, (best - Math.max(med, top2 * 0.999)) / Math.max(best, 1e-12)));
  return { bpm: Math.round(rb * 10) / 10, confidence };
}
function detectBpm(L, R, fs) { const r = estimateBpmCore(L, R, fs); return r.bpm ? r.bpm : 0; }
function analyzeMusic(L, R, fs, bp) { return { key: mixKey(bp, fs), bpm: detectBpm(L, R, fs) }; }

'use strict';
/* ===== هارمونی وکال: پیچ (YIN)، علامت‌گذاری دوره‌ها، PSOLA، هم‌صداهای هم‌گام ===== */

/* مسیر پیچ با YIN؛ همبستگی با FFT محاسبه می‌شود */
function yinTrack(x, fs, hop) {
  const W = Math.round(fs * 0.025), tauMin = Math.floor(fs / 800), tauMax = Math.ceil(fs / 70), FR = W + tauMax + 1;
  let NF = 1; while (NF < W + FR + 2) NF <<= 1;
  const N = x.length, n = Math.max(0, Math.floor((N - FR) / hop) + 1);
  const f0 = new Float32Array(n), clar = new Float32Array(n), cs = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) cs[i + 1] = cs[i] + x[i] * x[i];
  const re = new Float64Array(NF), im = new Float64Array(NF), pr = new Float64Array(NF), pi = new Float64Array(NF);
  const d = new Float64Array(tauMax + 2), dp = new Float64Array(tauMax + 2);
  for (let f = 0; f < n; f++) {
    const s = f * hop, E1 = cs[s + W] - cs[s];
    if (E1 / W < 1e-7) continue;
    re.fill(0); im.fill(0);
    for (let j = 0; j < W; j++) re[j] = x[s + j];
    for (let j = 0; j < FR; j++) im[j] = x[s + j];
    fftInPlace(re, im);
    for (let k = 0; k < NF; k++) {
      const k2 = (NF - k) & (NF - 1), zr = re[k], zi = im[k], cr = re[k2], ci = -im[k2];
      const f1r = (zr + cr) / 2, f1i = (zi + ci) / 2, f2r = (zi - ci) / 2, f2i = -(zr - cr) / 2;
      pr[k] = f1r * f2r + f1i * f2i; pi[k] = f1r * f2i - f1i * f2r;
    }
    ifftInPlace(pr, pi);
    let run = 0; dp[0] = 1;
    for (let t = 1; t <= tauMax; t++) { const E2 = cs[s + t + W] - cs[s + t]; d[t] = Math.max(0, E1 + E2 - 2 * pr[t]); run += d[t]; dp[t] = run > 0 ? d[t] * t / run : 1; }
    let tau = -1;
    for (let t = tauMin; t < tauMax; t++) if (dp[t] < 0.15) { while (t + 1 < tauMax && dp[t + 1] < dp[t]) t++; tau = t; break; }
    if (tau < 0) { let m = tauMin; for (let t = tauMin; t < tauMax; t++) if (dp[t] < dp[m]) m = t; if (dp[m] < 0.3) tau = m; }
    if (tau < 1 || tau >= tauMax) continue;
    const a = dp[tau - 1], b = dp[tau], c = dp[tau + 1], den = a - 2 * b + c;
    f0[f] = fs / (tau + (den !== 0 ? 0.5 * (a - c) / den : 0)); clar[f] = 1 - b;
  }
  return { f0, clar, W, hop };
}
/* پاک‌سازی: حذف جزیره‌های کوتاه و میانه ۵تایی روی نت‌ها */
function cleanTrack(tr) {
  const f0 = tr.f0, n = f0.length;
  for (let f = 0; f < n;) { if (!(f0[f] > 0)) { f++; continue; } let g = f; while (g + 1 < n && f0[g + 1] > 0) g++; if (g - f + 1 < 4) for (let i = f; i <= g; i++) f0[i] = 0; f = g + 1; }
  const mid = new Float32Array(n); for (let f = 0; f < n; f++) mid[f] = f0[f] > 0 ? 69 + 12 * Math.log2(f0[f] / 440) : 0;
  for (let f = 0; f < n; f++) {
    if (!(f0[f] > 0)) continue; const w = [];
    for (let j = -2; j <= 2; j++) { const k = f + j; if (k >= 0 && k < n && f0[k] > 0) w.push(mid[k]); }
    w.sort((a, b) => a - b); f0[f] = 440 * Math.pow(2, (w[w.length >> 1] - 69) / 12);
  }
}
/* علامت‌های دوره پیچ در بخش‌های دارای صدا؛ قله‌یابی روی نسخه پایین‌گذر */
function pitchMarks(x, fs, tr) {
  const f0 = tr.f0, hop = tr.hop, W2 = tr.W >> 1, n = f0.length, N = x.length; if (!n) return [];
  const c = rbj('lp', fs, 900, 0.70710678, 0), b1 = new Biq(c), b2 = new Biq(c), t1 = new Float32Array(N), lp = new Float32Array(N);
  b1.process(x, t1, 0, N); b2.process(t1, lp, 0, N);
  const segs = [];
  for (let f = 0; f < n;) {
    if (!(f0[f] > 0)) { f++; continue; }
    let g = f; while (g + 1 < n && f0[g + 1] > 0) g++;
    if (g - f + 1 >= 4) {
      const fa = f, fb = g, start = Math.max(0, fa * hop + W2 - (hop >> 1)), end = Math.min(N - 1, fb * hop + W2 + (hop >> 1));
      const T = (t) => { let u = (t - W2) / hop; u = Math.max(fa, Math.min(fb, u)); const i = Math.floor(u), j = Math.min(fb, i + 1), w = u - i; return fs / Math.exp(Math.log(f0[i]) * (1 - w) + Math.log(f0[j]) * w); };
      const T0 = T(start); let mx = 0, mn = 0;
      for (let i = start; i < Math.min(end, start + Math.round(2 * T0)); i++) { if (lp[i] > mx) mx = lp[i]; if (lp[i] < mn) mn = lp[i]; }
      const pol = mx >= -mn ? 1 : -1; let bi = start, bv = -Infinity;
      for (let i = start; i < Math.min(end, start + Math.round(1.2 * T0)); i++) { const v = pol * lp[i]; if (v > bv) { bv = v; bi = i; } }
      const m = [bi];
      for (;;) {
        const prev = m[m.length - 1], Tp = T(prev), p = prev + Tp;
        const lo = Math.max(prev + Math.round(0.6 * Tp), Math.round(p - 0.25 * Tp)), hi = Math.round(p + 0.25 * Tp);
        if (lo > end) break;
        let bj = lo, bw = -Infinity; for (let i = lo; i <= Math.min(hi, end); i++) { const v = pol * lp[i]; if (v > bw) { bw = v; bj = i; } }
        m.push(bj); if (bj >= end) break;
      }
      if (m.length >= 4) segs.push(Int32Array.from(m));
    }
    f = g + 1;
  }
  return segs;
}
/* تحلیل کامل وکال: پیچ، نت‌ها، گام و علامت‌ها */
function vocalAnalyze(x, fs) {
  const hop = Math.round(fs * 0.01), tr = yinTrack(x, fs, hop); cleanTrack(tr);
  const n = tr.f0.length, midi = new Float32Array(n), note = new Int16Array(n), h = new Array(12).fill(0); let voiced = 0;
  for (let f = 0; f < n; f++) midi[f] = tr.f0[f] > 0 ? 69 + 12 * Math.log2(tr.f0[f] / 440) : 0;
  for (let f = 0; f < n; f++) {
    if (!(tr.f0[f] > 0)) { note[f] = -1; continue; }
    const w = []; for (let j = -4; j <= 4; j++) { const k = f + j; if (k >= 0 && k < n && tr.f0[k] > 0) w.push(midi[k]); }
    w.sort((a, b) => a - b); note[f] = Math.round(w[w.length >> 1]); voiced++;
    h[((note[f] % 12) + 12) % 12] += Math.max(0.1, tr.clar[f]);
  }
  const key = voiced >= 40 ? keyFromHist(h) : null;
  return { fs, hop, W: tr.W, f0: tr.f0, clar: tr.clar, midi, note, key, marks: pitchMarks(x, fs, tr), voicedRatio: n ? voiced / n : 0 };
}

/* ---- جابه‌جایی پیچ با PSOLA (فرمانت‌ها حفظ می‌شود)؛ ratioFrame نسبت پیچ در هر فریم ---- */
function psolaVoice(x, fs, an, ratioFrame, unv, formant) {
  const N = x.length, y = new Float32Array(N), mask = new Float32Array(N).fill(1), F = Math.max(8, Math.round(fs * 0.004));
  const W2 = an.W >> 1, hop = an.hop, nfr = ratioFrame.length, rho = formant ? Math.pow(2, formant / 12) : 1; // rho: خواندن سریع‌تر یا کندتر دانه = جابه‌جایی فرمانت بدون تغییر پیچ
  const ratioAt = (t) => { let u = (t - W2) / hop; u = Math.max(0, Math.min(nfr - 1, u)); const i = Math.floor(u), j = Math.min(nfr - 1, i + 1), w = u - i; return Math.pow(2, Math.log2(ratioFrame[i]) * (1 - w) + Math.log2(ratioFrame[j]) * w); };
  for (const m of an.marks) {
    const K = m.length - 1, Tm = new Float64Array(K + 1);
    for (let i = 0; i <= K; i++) Tm[i] = i === 0 ? m[1] - m[0] : i === K ? m[K] - m[K - 1] : (m[i + 1] - m[i - 1]) / 2;
    const s = Math.max(0, m[0] - Math.round(Tm[0])), e = Math.min(N - 1, m[K] + Math.round(Tm[K]));
    // ورودی اصلی فقط بیرون از بخش دارای صدا می‌ماند؛ در نیم‌دانه اول و آخر با پنجره مکمل جای دانه‌ها محو و ظاهر می‌شود (در نسبت ۱ دقیقاً برابر اصل)
    for (let i = m[0]; i <= m[K]; i++) mask[i] = 0;
    const PL0 = Math.max(1, m[0] - s), PR0 = Math.max(1, e - m[K]);
    for (let i = s; i < m[0]; i++) mask[i] = 1 - (0.5 + 0.5 * Math.cos(Math.PI * (i - m[0]) / PL0));
    for (let i = m[K] + 1; i <= e; i++) mask[i] = 1 - (0.5 + 0.5 * Math.cos(Math.PI * (i - m[K]) / PR0));
    let t = m[0], ip = 0;
    while (t <= m[K] + 0.5) {
      while (ip < K && Math.abs(m[ip + 1] - t) <= Math.abs(m[ip] - t)) ip++;
      const c = m[ip], pl = ip > 0 ? c - m[ip - 1] : Tm[0], pr = ip < K ? m[ip + 1] - c : Tm[K];
      const r = ratioAt(t), g = 1 / r, tc = Math.round(t), PL = Math.max(8, Math.round(pl)), PR = Math.max(8, Math.round(pr));
      for (let q = -PL; q <= PR; q++) {
        const dst = tc + q; if (dst < 0 || dst >= N) continue;
        const w = q < 0 ? 0.5 + 0.5 * Math.cos(Math.PI * q / PL) : 0.5 + 0.5 * Math.cos(Math.PI * q / PR);
        if (rho === 1) { const src = c + q; if (src < 0 || src >= N) continue; y[dst] += x[src] * w * g; }
        else { const sp = c + q * rho, i0 = Math.floor(sp); if (i0 < 0 || i0 + 1 >= N) continue; const fr = sp - i0; y[dst] += (x[i0] * (1 - fr) + x[i0 + 1] * fr) * w * g; }
      }
      t += Math.max(8, pr) / r; // گام ترکیب: فاصله واقعی تا نشانه بعدی، تقسیم بر نسبت پیچ (در نسبت ۱ دقیقاً روی نشانه‌ها می‌نشیند)
    }
  }
  const ug = unv === undefined ? 0.5 : unv; // بخش‌های بی‌صدا (نفس، س، ش): برای هم‌صدا نصف دامنه، برای اتوتیون کامل
  for (let i = 0; i < N; i++) y[i] += x[i] * mask[i] * ug;
  return y;
}

/* ---- نگاشت هم‌گام در گام: پله‌های دیاتونیک بالا و پایین ---- */
const SCALE_MAJ = [0, 2, 4, 5, 7, 9, 11], SCALE_MIN = [0, 2, 3, 5, 7, 8, 10];
function scaleShift(note, tonic, minor, steps) {
  const sc = minor ? SCALE_MIN : SCALE_MAJ, rel = note - tonic, oct = Math.floor(rel / 12), pc = ((rel % 12) + 12) % 12;
  let d = 0, bd = 99; for (let i = 0; i < 7; i++) { const dist = Math.min(Math.abs(sc[i] - pc), 12 - Math.abs(sc[i] - pc)); if (dist < bd) { bd = dist; d = i; } }
  const idx = oct * 7 + d + steps, o2 = Math.floor(idx / 7), d2 = ((idx % 7) + 7) % 7;
  return tonic + o2 * 12 + sc[d2];
}
/* opt: {key:{tonic,minor}, tune:0..1, lead:dB|null, soft:0..1, voices:[{steps|semis, level, pan, delay, detune}]} */
function validateHarmonyInput(L, R, fs, an, opt) {
  validateAudioInput(L, R, fs, 'هارمونی');
  if (!an || !an.f0 || !an.midi || !an.note || !Array.isArray(an.marks) ||
      !Number.isFinite(an.hop) || an.hop <= 0 || !Number.isFinite(an.W) || an.W < 2 ||
      an.f0.length !== an.midi.length || an.f0.length !== an.note.length)
    throw new TypeError('هارمونی: داده‌های تحلیل و علامت‌های دوره ناقص یا ناسازگارند.');
  if (!opt || typeof opt !== 'object') throw new TypeError('هارمونی: تنظیمات نامعتبرند.');
  const finiteRange = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  if (opt.key && (!Number.isInteger(opt.key.tonic) || opt.key.tonic < 0 || opt.key.tonic > 11 || typeof opt.key.minor !== 'boolean'))
    throw new RangeError('هارمونی: گام انتخاب‌شده نامعتبر است.');
  if (opt.tune !== undefined && !finiteRange(opt.tune, 0, 1)) throw new RangeError('هارمونی: دقت پیچ باید بین صفر و یک باشد.');
  if (opt.soft !== undefined && !finiteRange(opt.soft, 0, 1)) throw new RangeError('هارمونی: نرمی باید بین صفر و یک باشد.');
  if (opt.lead !== undefined && opt.lead !== null && !finiteRange(opt.lead, -60, 6)) throw new RangeError('هارمونی: سطح صدای اصلی نامعتبر است.');
  if (!Array.isArray(opt.voices) || !opt.voices.length || opt.voices.length > 8) throw new RangeError('هارمونی: باید بین یک تا هشت لایه انتخاب شود.');
  for (const v of opt.voices) {
    if (!v || typeof v !== 'object') throw new TypeError('هارمونی: تنظیم یکی از لایه‌ها نامعتبر است.');
    if (!finiteRange(v.level === undefined ? 0 : v.level, -60, 6) || !finiteRange(v.pan === undefined ? 0 : v.pan, -1, 1) ||
        !finiteRange(v.delay === undefined ? 0 : v.delay, 0, 100) || !finiteRange(v.detune === undefined ? 0 : v.detune, 0, 50))
      throw new RangeError('هارمونی: سطح، پن، تأخیر یا ناهمسانی یکی از لایه‌ها خارج از محدوده است.');
    const hasSteps = Number.isInteger(v.steps), hasSemis = Number.isInteger(v.semis);
    if (hasSteps === hasSemis || (hasSteps && (v.steps < -14 || v.steps > 14)) || (hasSemis && (v.semis < -24 || v.semis > 24)))
      throw new RangeError('هارمونی: فاصله نت لایه نامعتبر است.');
  }
  for (let i = 0; i < an.f0.length; i++) {
    if (!Number.isFinite(an.f0[i]) || !Number.isFinite(an.midi[i]) || !Number.isFinite(an.note[i]))
      throw new TypeError('هارمونی: داده غیرمعتبر در تحلیل نت، فریم ' + i + '.');
  }
  for (const marks of an.marks) if (!(marks instanceof Int32Array) || marks.length < 4)
    throw new TypeError('هارمونی: علامت‌های دوره صوتی نامعتبرند.');
}
function harmonize(L, R, fs, an, opt, progress) {
  validateHarmonyInput(L, R, fs, an, opt);
  const N = L.length, mono = new Float32Array(N), key = opt.key || an.key || { tonic: 0, minor: false }, n = an.f0.length;
  for (let i = 0; i < N; i++) mono[i] = (L[i] + R[i]) * 0.5;
  const leadG = opt.lead === null || opt.lead === undefined ? 1 : Math.pow(10, opt.lead / 20), outL = new Float32Array(N), outR = new Float32Array(N);
  if (opt.lead !== null || opt.lead === undefined) for (let i = 0; i < N; i++) { outL[i] = L[i] * leadG; outR[i] = R[i] * leadG; }
  const tune = opt.tune === undefined ? 0.3 : opt.tune, tracks = [];
  opt.voices.forEach((v, vi) => {
    if (progress) progress(0.1 + 0.8 * vi / Math.max(1, opt.voices.length), 'ساخت صدای ' + (vi + 1) + ' از ' + opt.voices.length);
    const rf = new Float32Array(n).fill(1), trk = new Float32Array(n); tracks.push(trk);
    for (let f = 0; f < n; f++) {
      if (!(an.f0[f] > 0)) continue;
      const nt = an.note[f], m = an.midi[f], tgt = v.semis !== undefined && v.semis !== null ? nt + v.semis : scaleShift(nt, key.tonic, key.minor, v.steps);
      const lfo = (v.detune || 0) / 100 * Math.sin(2 * Math.PI * (0.31 + 0.17 * vi) * (f * an.hop / fs) + vi * 1.7);
      rf[f] = Math.pow(2, ((tgt - nt) + tune * (nt - m) + lfo) / 12); trk[f] = tgt + tune * (nt - m);
    }
    let y = psolaVoice(mono, fs, an, rf);
    if (opt.soft > 0.01) { const cutoff = Math.min(fs * 0.45, 9000 - 5000 * opt.soft), c = rbj('lp', fs, cutoff, 0.70710678, 0), t = new Float32Array(N), o = new Float32Array(N); new Biq(c).process(y, t, 0, N); new Biq(c).process(t, o, 0, N); y = o; }
    const dly = Math.round(fs * (v.delay || 0) / 1000), ang = ((v.pan || 0) + 1) * Math.PI / 4, g = Math.pow(10, (v.level || 0) / 20), gl = Math.cos(ang) * g * 1.414, gr = Math.sin(ang) * g * 1.414;
    for (let i = dly; i < N; i++) { const s = y[i - dly]; outL[i] += s * gl; outR[i] += s * gr; }
  });
  let pk = 0; for (let i = 0; i < N; i++) { const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i])); if (a > pk) pk = a; }
  if (pk > 0.98) { const g = 0.98 / pk; for (let i = 0; i < N; i++) { outL[i] *= g; outR[i] *= g; } }
  return { L: outL, R: outR, tracks };
}

'use strict';
/* ===== اتوتیون: اصلاح پیچ با PSOLA؛ گام تا ربع‌پرده، سرعت اصلاح، حفظ ویبراتو ===== */
/* مجموعه نت‌های مجاز: ۲۴ خانه؛ خانه k یعنی k/2 نیم‌پرده بالاتر از C. فاصله‌ها بر حسب ربع‌پرده */
const QT_MAJ = [0, 4, 8, 10, 14, 18, 22], QT_MIN = [0, 4, 6, 10, 14, 16, 20], QT_SHUR = [0, 3, 6, 10, 14, 16, 20];
function allowedSet(mode, tonic, custom) {
  const a = new Uint8Array(24);
  if (mode === 'chromatic') { for (let k = 0; k < 24; k += 2) a[k] = 1; return a; }
  if (mode === 'quarter') { a.fill(1); return a; }
  if (mode === 'custom' && custom) { for (let k = 0; k < 24; k++) a[k] = custom[k] ? 1 : 0; return a; }
  const base = mode === 'min' ? QT_MIN : mode === 'shur' ? QT_SHUR : QT_MAJ;
  for (const q of base) a[(q + tonic * 2) % 24] = 1;
  return a;
}
/* کوک مرجع: میانگین دایره‌ای فاصله پیچ تا نزدیک‌ترین نیم‌پرده (دوره ۱ نیم‌پرده). اطمینان پایین یعنی خواننده با ربع‌پرده یا بی‌کوک می‌خواند */
function detectTuning(an) {
  let sx = 0, sy = 0, sw = 0;
  for (let f = 0; f < an.f0.length; f++) {
    if (!(an.f0[f] > 0) || an.clar[f] < 0.8) continue;
    const m = an.midi[f], ang = TWO_PI * (m - Math.round(m)), w = an.clar[f];
    sx += w * Math.cos(ang); sy += w * Math.sin(ang); sw += w;
  }
  if (sw < 5) return { offset: 0, conf: 0 };
  const conf = Math.hypot(sx, sy) / sw;
  return { offset: conf >= 0.35 ? Math.atan2(sy, sx) / TWO_PI : 0, conf };
}
/* opt: {allowed:Uint8Array(24), offset:نیم‌پرده، amount:0..1، speed:ms، vib:0..1، maxShift:نیم‌پرده، shift:جابه‌جایی کلی پیچ (نیم‌پرده)، formant:جابه‌جایی رنگ صدا (نیم‌پرده)} */
function autotune(L, R, fs, an, opt) {
  // قرارداد ورودی اتوتیون: از دریافت تنظیمات ناقص/ناسازگار جلوگیری کن؛
  // این کنترل‌ها عمداً سبک‌اند چون خود فایل هنگام ورود به Worker اعتبارسنجی شده است.
  if (!(L instanceof Float32Array) || !(R instanceof Float32Array) || !L.length || L.length !== R.length)
    throw new TypeError('اتوتیون: کانال‌های صوتی نامعتبر یا ناهم‌اندازه‌اند.');
  if (!Number.isFinite(fs) || fs < 8000 || fs > 96000)
    throw new RangeError('اتوتیون: نرخ نمونه‌برداری نامعتبر است.');
  if (!an || !an.f0 || !an.midi || !an.clar || !Number.isFinite(an.hop) || an.hop <= 0 ||
      an.f0.length !== an.midi.length || an.f0.length !== an.clar.length)
    throw new TypeError('اتوتیون: داده‌های تحلیل پیچ ناقص یا ناسازگارند.');
  if (!opt || !opt.allowed || opt.allowed.length !== 24)
    throw new TypeError('اتوتیون: مجموعه ۲۴ خانه نت‌های مجاز نامعتبر است.');
  const finiteRange = (v, fallback, min, max, name) => {
    v = v === undefined ? fallback : Number(v);
    if (!Number.isFinite(v) || v < min || v > max) throw new RangeError('اتوتیون: مقدار ' + name + ' خارج از محدوده است.');
    return v;
  };
  const n = an.f0.length, N = L.length, hopT = an.hop / fs, al = opt.allowed;
  const off = finiteRange(opt.offset, 0, -0.5, 0.5, 'کوک مرجع');
  const shiftAll = finiteRange(opt.shift, 0, -24, 24, 'انتقال کلی');
  const formant = finiteRange(opt.formant, 0, -8, 8, 'فرمانت');
  const amount = finiteRange(opt.amount, 1, 0, 1, 'میزان اصلاح');
  const vib = finiteRange(opt.vib, 0.8, 0, 1, 'حفظ ویبراتو');
  const speed = finiteRange(opt.speed, 130, 0, 2000, 'سرعت اصلاح');
  const maxS = finiteRange(opt.maxShift, 3, 0, 12, 'حداکثر جابه‌جایی');
  const aSm = speed > 0 ? 1 - Math.exp(-hopT / (speed / 1000)) : 1;
  let any = false; for (let k = 0; k < 24; k++) if (al[k]) any = true;
  const ratio = new Float32Array(n).fill(Math.pow(2, shiftAll / 12)), out = new Float32Array(n), m = an.midi;
  for (let f = 0; f < n; f++) out[f] = an.f0[f] > 0 ? m[f] + shiftAll : 0;
  const nearest = (q) => { // نزدیک‌ترین خانه مجاز به q (واحد ربع‌پرده)؛ فاصله‌ها دایره‌ای حول ۲۴
    const c = Math.round(q); let best = c, bd = 1e9;
    for (let d = 0; d <= 12; d++) for (const k of d ? [c - d, c + d] : [c]) { if (al[((k % 24) + 24) % 24]) { const dist = Math.abs(k - q); if (dist < bd) { bd = dist; best = k; } } }
    return bd < 1e9 ? best : null;
  };
  const ovA = new Float32Array(n).fill(NaN); (opt.overrides || []).forEach((o) => { for (let i = Math.max(0, o.a); i <= Math.min(n - 1, o.b); i++) ovA[i] = o.m; });
  let sumAbs = 0, cnt = 0, changed = 0;
  const W = Math.max(2, Math.round(0.08 / hopT)); // نیم‌پنجره مرکز پیچ (حدود یک دوره ویبراتو)
  for (let f = 0; f < n;) {
    if (!(an.f0[f] > 0)) { f++; continue; }
    let g = f; while (g + 1 < n && an.f0[g + 1] > 0) g++;
    let curK = null, corr = 0, init = false;
    for (let i = f; i <= g; i++) {
      let s = 0, c = 0; for (let j = Math.max(f, i - W); j <= Math.min(g, i + W); j++) { s += m[j]; c++; }
      const mc = s / c, mref = mc + (1 - vib) * (m[i] - mc);
      const ov = ovA[i], man = ov === ov;
      if (man) curK = (ov - off) * 2;
      else if (any) {
        const q = (mc - off) * 2, nk = nearest(q);
        if (nk !== null) { if (curK === null) curK = nk; else if (nk !== curK && Math.abs(q - curK) - Math.abs(q - nk) > 0.4) curK = nk; }
      }
      if (curK === null) continue;
      const c0 = curK / 2 + off - mref;
      if (!init) { corr = c0; init = true; } else corr += (c0 - corr) * aSm;
      const lim = man ? 12 : maxS; let sh = (man ? 1 : amount) * corr; if (sh > lim) sh = lim; else if (sh < -lim) sh = -lim;
      ratio[i] = Math.pow(2, (sh + shiftAll) / 12); out[i] = m[i] + sh + shiftAll; sumAbs += Math.abs(sh); cnt++; if (Math.abs(sh) > 0.1) changed++;
    }
    f = g + 1;
  }
  const tl = psolaVoice(L, fs, an, ratio, 1, formant), tr = (R === L) ? tl : psolaVoice(R, fs, an, ratio, 1, formant);
  return { L: tl, R: tr, out, stats: { meanAbsCents: cnt ? 100 * sumAbs / cnt : 0, changedPct: cnt ? changed / cnt : 0 } };
}

/* ===== پیام‌های Worker ===== */
let VOC = null, VOCT = null; // وکال اصلی و نسخه اصلاح‌شده (هرکدام با تحلیل پیچ خودش)
self.onmessage = (ev) => {
  const m = ev.data, id = m.id;
  const prog = (p, t) => self.postMessage({ id, type: 'progress', p, t });
  try {
    if (m.cmd === 'analyze' || m.cmd === 'master' || m.cmd === 'vocal' || m.cmd === 'encode') {
      validateAudioInput(m.L, m.R, m.fs, m.cmd);
    }
    if (m.cmd === 'analyze') {
      const r = analyzeAll(m.L, m.R, m.fs, prog);
      r.eq = suggestEQ(r.oct);
      const bp = binPower(m.L, m.R, m.fs);
      r.cut = detectCutoff(bp, m.fs).hz; r.clipRuns = countClipRuns(m.L, m.R);
      if (bp) r.spec = spec6(bp, m.fs);
      try { r.music = analyzeMusic(m.L, m.R, m.fs, bp); } catch (e) { r.music = null; }
      self.postMessage({ id, type: 'done', result: r });
    } else if (m.cmd === 'master') {
      const t0 = Date.now();
      const out = masterRender(m.L, m.R, m.fs, m.P, prog);
      prog(0.97, 'تحلیل خروجی');
      const a = analyzeAll(out.L, out.R, m.fs, null);
      const bp2 = binPower(out.L, out.R, m.fs);
      a.cut = detectCutoff(bp2, m.fs).hz; a.clipRuns = countClipRuns(out.L, out.R);
      if (bp2) a.spec = spec6(bp2, m.fs);
      self.postMessage({ id, type: 'done', result: { L: out.L, R: out.R, analysis: a, gainDb: out.gainDb, rest: out.rest, ms: Date.now() - t0 } }, [out.L.buffer, out.R.buffer]);
    } else if (m.cmd === 'vocal') {
      // تحلیل وکال: پیچ، گام، علامت‌های دوره. نتیجه (بدون علامت‌ها) برای نمایش؛ علامت‌ها برای رندر در همین Worker نگه داشته می‌شوند
      const x = new Float32Array(m.L.length); for (let i = 0; i < x.length; i++) x[i] = (m.L[i] + m.R[i]) * 0.5;
      prog(0.1, 'ردیابی پیچ');
      const an = vocalAnalyze(x, m.fs);
      VOC = { an, L: m.L, R: m.R, fs: m.fs }; VOCT = null;
      let lo = 1e9, hi = 0, cnt = 0; for (let f = 0; f < an.f0.length; f++) if (an.f0[f] > 0) { const q = an.midi[f]; if (q < lo) lo = q; if (q > hi) hi = q; cnt++; }
      self.postMessage({ id, type: 'done', result: { key: an.key, voicedRatio: an.voicedRatio, lo: cnt ? Math.round(lo) : null, hi: cnt ? Math.round(hi) : null, hop: an.hop, W: an.W, f0: an.f0, tuning: detectTuning(an), marks: an.marks.reduce((s, q) => s + q.length, 0) } });
    } else if (m.cmd === 'tune') {
      if (!VOC) throw new Error('ابتدا وکال را تحلیل کن');
      prog(0.1, 'اصلاح پیچ');
      const o = autotune(VOC.L, VOC.R, VOC.fs, VOC.an, { allowed: Uint8Array.from(m.allowed), offset: m.offset, amount: m.amount, speed: m.speed, vib: m.vib, overrides: m.overrides, maxShift: m.maxShift, shift: m.shift, formant: m.formant });
      prog(0.7, 'تحلیل نسخه اصلاح‌شده');
      const mono = new Float32Array(o.L.length); for (let i = 0; i < mono.length; i++) mono[i] = (o.L[i] + o.R[i]) * 0.5;
      VOCT = { an: vocalAnalyze(mono, VOC.fs), L: o.L.slice(), R: o.R.slice(), fs: VOC.fs };
      self.postMessage({ id, type: 'done', result: { L: o.L, R: o.R, out: o.out, stats: o.stats } }, [o.L.buffer, o.R.buffer]);
    } else if (m.cmd === 'harmony') {
      const V0 = m.tuned && VOCT ? VOCT : VOC;
      if (!V0) throw new Error('ابتدا وکال را تحلیل کن');
      prog(0.05, 'ساخت هم‌صداها');
      const o = harmonize(V0.L, V0.R, V0.fs, V0.an, m.opt, prog);
      self.postMessage({ id, type: 'done', result: { L: o.L, R: o.R, tracks: o.tracks } }, [o.L.buffer, o.R.buffer]);
    } else if (m.cmd === 'encode') {
      const buf = encodeWav(m.L, m.R, m.fs, m.bits, m.dither);
      self.postMessage({ id, type: 'done', result: buf }, [buf]);
    }
  } catch (e) {
    self.postMessage({ id, type: 'error', message: String(e && e.message || e) });
  }
};
