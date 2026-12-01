/* Studio analysis worker: YIN pitch, Krumhansl key estimate, onset-based BPM. Runs off the UI thread. */
'use strict';
const KEY_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KEY_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function toMono(a, b) {
  if (!(a instanceof Float32Array) || !(b instanceof Float32Array) || a.length !== b.length) throw new Error('کانال‌های صوتی برای تحلیل معتبر نیستند.');
  const n = a.length, o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = (a[i] + b[i]) * 0.5; if (!Number.isFinite(v)) throw new Error('نمونه صوتی غیرمعتبر در تحلیل وکال.'); o[i] = v; }
  return o;
}
function decimate(x, fs, target) {
  if (!Number.isFinite(fs) || fs < 4000 || fs > 192000) throw new Error('نرخ نمونه‌برداری برای تحلیل وکال معتبر نیست.');
  const k = Math.max(1, Math.floor(fs / target)); if (k === 1) return { x, fs };
  // FIR پایین‌گذر پنجره‌دار قبل از Downsample؛ میانگین‌گیری ساده در نسخه قبل Aliasing را به‌قدر کافی مهار نمی‌کرد.
  const taps = 63, mid = (taps - 1) / 2, cutoff = 0.45 / k, h = new Float64Array(taps); let hs = 0;
  for (let j = 0; j < taps; j++) {
    const n = j - mid, sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n);
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * j / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * j / (taps - 1));
    h[j] = sinc * win; hs += h[j];
  }
  for (let j = 0; j < taps; j++) h[j] /= hs;
  const nout = Math.ceil(x.length / k), o = new Float32Array(nout);
  for (let i = 0; i < nout; i++) {
    const center = i * k; let sum = 0;
    for (let j = 0; j < taps; j++) { const ix = center + j - mid; if (ix >= 0 && ix < x.length) sum += x[ix] * h[j]; }
    o[i] = sum;
  }
  return { x: o, fs: fs / k };
}
/* YIN: تفاضل نرمال‌شده‌ی تجمعی؛ بر خلاف خودهمبستگی خام، سوگیری به لگ‌های کوچک ندارد */
function yinFrame(x, a, win, fs, tmin, tmax, d) {
  let e = 0; for (let i = 0; i < win; i++) e += x[a + i] * x[a + i];
  if (Math.sqrt(e / win) < 0.002) return null; // ورودی‌های کم‌سطح‌تر از -40 dBFS نیز قابل تحلیل‌اند
  for (let t = 1; t <= tmax; t++) { let s = 0; for (let i = 0; i < win; i++) { const v = x[a + i] - x[a + i + t]; s += v * v; } d[t] = s; }
  let run = 0; d[0] = 1;
  for (let t = 1; t <= tmax; t++) { run += d[t]; d[t] = run > 0 ? d[t] * t / run : 1; }
  let t = tmin;
  while (t < tmax) {
    if (d[t] < 0.15) { while (t + 1 < tmax && d[t + 1] < d[t]) t++; break; }
    t++;
  }
  if (t >= tmax) return null;
  const conf = 1 - d[t]; if (conf < 0.7) return null;
  const a0 = d[t - 1], b0 = d[t], c0 = d[t + 1 <= tmax ? t + 1 : t], den = a0 + c0 - 2 * b0;
  const tau = t + (den !== 0 ? (a0 - c0) / (2 * den) : 0);
  const f = fs / tau; if (f < 65 || f > 1000) return null;
  return { midi: 69 + 12 * Math.log2(f / 440), conf };
}
function analyzePitch(L, R, fs0, report) {
  const m = decimate(toMono(L, R), fs0, 11025), x = m.x, fs = m.fs;
  const win = Math.floor(fs * 0.04), hop = Math.floor(fs * 0.02), tmin = Math.floor(fs / 1000), tmax = Math.min(Math.floor(fs / 65), win);
  const d = new Float32Array(tmax + 2), midis = [], conf = []; const total = Math.max(1, Math.floor((x.length - win - tmax) / hop));
  let k = 0;
  for (let p = 0; p + win + tmax < x.length; p += hop, k++) {
    const r = yinFrame(x, p, win, fs, tmin, tmax, d);
    if (r) { midis.push(r.midi); conf.push(r.conf); }
    if (k % 400 === 0) report(k / total);
  }
  if (!midis.length) return { frames: 0 };
  const sorted = midis.slice().sort((a, b) => a - b), q = (f) => sorted[Math.floor((sorted.length - 1) * f)];
  const avg = midis.reduce((a, b) => a + b, 0) / midis.length;
  // پایداری: انحراف از نزدیک‌ترین نیم‌پرده (نه انحراف از میانگین)، تا ملودی عادی «ناپایدار» حساب نشود
  let dev = 0; for (const v of midis) dev += Math.abs(v - Math.round(v)); dev = dev / midis.length * 100; // سنت
  const hist = new Array(12).fill(0); midis.forEach((v, i) => { hist[((Math.round(v) % 12) + 12) % 12] += conf[i]; });
  const key = estimateKey(hist);
  const SC = key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]; let clear = 0, off = 0; // فقط فریم‌هایی که واضح روی یک نیم‌پرده‌اند (ربع‌پرده را خارج از گام حساب نکن)
  for (const v of midis) { if (Math.abs(v - Math.round(v)) < 0.3) { clear++; if (SC.indexOf(((Math.round(v) - key.tonic) % 12 + 12) % 12) < 0) off++; } }
  return { frames: midis.length, offScale: clear ? off / clear : 0, low: Math.round(q(0.05)), high: Math.round(q(0.95)), avg, devCents: dev, hist, key };
}
function corr(a, b) { let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; } ma /= 12; mb /= 12; let n = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return da && db ? n / Math.sqrt(da * db) : 0; }
function estimateKey(hist) {
  let best = { score: -2, tonic: 0, minor: false }, second = -2;
  for (let t = 0; t < 12; t++) for (const minor of [false, true]) {
    const prof = minor ? KEY_MINOR : KEY_MAJOR, rot = prof.map((_, i) => prof[(i - t + 12) % 12]), s = corr(hist, rot);
    if (s > best.score) { second = best.score; best = { score: s, tonic: t, minor }; } else if (s > second) second = s;
  }
  return { tonic: best.tonic, minor: best.minor, score: best.score, confidence: Math.max(0, Math.min(1, (best.score - second) * 4 + (best.score > 0.6 ? 0.2 : 0))) };
}
/* تشخیص تمپو: امتیاز شانه‌ای روی ۱ تا ۴ برابر طول ضرب با تأخیر کسری (دقت ≈۰٫۱ BPM) + پیشینه‌ی تمپو برای انتخاب اکتاو.
   توجه: ابهام نصف/دوبرابر (مثلاً ۷۵ در برابر ۱۵۰) ذاتی است و فقط با پیشینه‌ی تمپو حل می‌شود؛ هرگز عددِ گردشده برنمی‌گرداند */
function estimateBpm(L, R, fs) {
  if (!Number.isFinite(fs) || fs < 4000 || fs > 192000 || !L || !R || L.length !== R.length) return { bpm: null, confidence: 0 };
  const x = toMono(L, R), step = Math.max(1, Math.floor(fs / 200)), env = [];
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

/* ================= گزارش کامل وکال و بیت ================= */
const dbp = (v) => 10 * Math.log10(Math.max(v, 1e-12));
const amp = (v) => 20 * Math.log10(Math.max(v, 1e-9));
function pctl(arr, p) { if (!arr.length) return 0; const s = Float64Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))]; }
function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) {
      const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } }
  }
}
function avgPower(x, N, maxFrames) { // میانگین طیف توان با پنجره‌ی Hann
  const re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2), w = new Float64Array(N), hop = N / 2;
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const total = Math.max(1, Math.floor((x.length - N) / hop)), stride = Math.max(1, Math.floor(total / maxFrames)); let c = 0;
  for (let f = 0; f < total; f += stride) {
    const p = f * hop; if (p + N > x.length) break;
    for (let i = 0; i < N; i++) { re[i] = x[p + i] * w[i]; im[i] = 0; }
    fftInPlace(re, im); for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k]; c++;
  }
  if (c) for (let k = 0; k < pw.length; k++) pw[k] /= c; return pw;
}
function bandPow(pw, fs, N, f1, f2) { let s = 0; const b = fs / N; for (let k = Math.max(1, Math.ceil(f1 / b)); k <= Math.min(N / 2 - 1, Math.floor(f2 / b)); k++) s += pw[k]; return s; }
const BANDS = [['rumble', 20, 80], ['low', 80, 200], ['mud', 200, 500], ['mid', 500, 2000], ['pres', 2000, 5000], ['sib', 5000, 9000], ['air', 9000, 16000]];
function bandShares(x, fs) {
  const N = 4096, pw = avgPower(x, N, 400), nyq = fs / 2 - 100, out = {}; let tot = 0;
  for (const [k, a, b] of BANDS) { out[k] = bandPow(pw, fs, N, a, Math.min(b, nyq)); tot += out[k]; }
  const r = {}; for (const [k] of BANDS) r[k] = tot > 0 ? out[k] / tot : 0; r.db = {}; for (const [k] of BANDS) r.db[k] = dbp(out[k]); return r;
}
function monoOf(L, R) { const o = new Float32Array(L.length); for (let i = 0; i < o.length; i++) o[i] = (L[i] + R[i]) * 0.5; return o; }
function frameStats(M, fs) {
  const win = Math.floor(fs * 0.05), hop = Math.floor(fs * 0.025), rms = [], zhz = [];
  for (let p = 0; p + win <= M.length; p += hop) { let e = 0, z = 0; for (let i = 0; i < win; i++) { const v = M[p + i]; e += v * v; if (i && (v >= 0) !== (M[p + i - 1] >= 0)) z++; } rms.push(dbp(e / win)); zhz.push(z / win * fs / 2); }
  return { rms, zhz, hopSec: hop / fs };
}
/* کلیپ: نمونه‌ی ≥۰٫۹۹۵ یا «سقف تخت» (نمونه‌های متوالیِ یکسان نزدیک پیک فایل)؛ بنابراین کلیپی که با گین ۱- dBFS یا کمتر رخ داده هم دیده می‌شود */
function clipRuns(L, R) {
  const pk = peakOf(L, R), th = pk >= 0.2 ? pk * 0.98 : 2, FL = 2e-5; let runs = 0, run = 0, samples = 0;
  const flat = (x, i) => (i > 0 && Math.abs(x[i] - x[i - 1]) <= FL) || (i + 1 < x.length && Math.abs(x[i] - x[i + 1]) <= FL);
  const hit = (x, i) => { const a = Math.abs(x[i]); return a >= 0.995 || (a >= th && flat(x, i)); };
  for (let i = 0; i < L.length; i++) { if (hit(L, i) || hit(R, i)) { run++; samples++; } else { if (run >= 3) runs++; run = 0; } }
  if (run >= 3) runs++;
  return { runs, samples };
}
function peakOf(L, R) { let p = 0; for (let i = 0; i < L.length; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > p) p = a; if (b > p) p = b; } return p; }
/* لودنس یکپارچه BS.1770 (K-weighting + گیت ۷۰- و ۱۰-) */
function kCoeffs(fs) {
  const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196, K = Math.tan(Math.PI * f0 / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
  const s1 = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
  const f1 = 38.13547087602444, Q2 = 0.5003270373238773, K2 = Math.tan(Math.PI * f1 / fs), c0 = 1 + K2 / Q2 + K2 * K2;
  const s2 = { b: [1, -2, 1], a: [2 * (K2 * K2 - 1) / c0, (1 - K2 / Q2 + K2 * K2) / c0] };
  return [s1, s2];
}
function kFilter(x, fs) { let y = x; for (const s of kCoeffs(fs)) { const o = new Float32Array(y.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < y.length; i++) { const v = y[i], r = s.b[0] * v + s.b[1] * x1 + s.b[2] * x2 - s.a[0] * y1 - s.a[1] * y2; x2 = x1; x1 = v; y2 = y1; y1 = r; o[i] = r; } y = o; } return y; }
function integratedLufs(L, R, fs) {
  const kl = kFilter(L, fs), kr = kFilter(R, fs), win = Math.floor(fs * 0.4), hop = Math.floor(fs * 0.1), blocks = [];
  for (let p = 0; p + win <= kl.length; p += hop) { let a = 0, b = 0; for (let i = 0; i < win; i++) { a += kl[p + i] * kl[p + i]; b += kr[p + i] * kr[p + i]; } blocks.push((a + b) / win); }
  const lu = (e) => -0.691 + dbp(e), g1 = blocks.filter((e) => lu(e) > -70); if (!g1.length) return -70;
  const m1 = g1.reduce((a, b) => a + b, 0) / g1.length, g2 = g1.filter((e) => lu(e) > lu(m1) - 10); if (!g2.length) return lu(m1);
  return lu(g2.reduce((a, b) => a + b, 0) / g2.length);
}
function chromaKey(M, fs0) {
  const d = decimate(M, fs0, 11025), N = 8192, pw = avgPower(d.x, N, 250), b = d.fs / N, hist = new Array(12).fill(0);
  for (let k = Math.ceil(80 / b); k < Math.min(N / 2 - 1, Math.floor(2000 / b)); k++) if (pw[k] > pw[k - 1] && pw[k] > pw[k + 1]) { const midi = 69 + 12 * Math.log2(k * b / 440); hist[((Math.round(midi) % 12) + 12) % 12] += Math.sqrt(pw[k]); }
  return estimateKey(hist);
}
function F(level, text, tip, conf) { return { level, text, tip: tip || '', conf: conf == null ? null : Math.round(conf * 100) }; }

function vocalReport(L, R, fs, report) {
  const M = monoOf(L, R), fr = frameStats(M, fs); report(0.2);
  const peak = peakOf(L, R), clip = clipRuns(L, R), sorted = fr.rms;
  const p10 = pctl(sorted, 0.1), p50 = pctl(sorted, 0.5), p90 = pctl(sorted, 0.9), p95 = pctl(sorted, 0.95);
  const activeThr = p95 - 25, act = sorted.filter((v) => v > activeThr); let ae = 0; for (const v of act) ae += Math.pow(10, v / 10); const activeRms = act.length ? dbp(ae / act.length) : -90;
  const noise = p10, snr = p90 - noise, silentKnown = (p50 - p10) > 8, dr = pctl(act, 0.95) - pctl(act, 0.2);
  // نفس و بخش‌های کم‌صدا: قطعه‌های 0.1 تا 1.2 ثانیه با انرژی کم ولی بالاتر از نویز و محتوای پرفرکانس شبیه نویز
  let breaths = 0, run = 0; const lo = noise + 6, hi = p95 - 22;
  for (let i = 0; i <= sorted.length; i++) {
    const ok = i < sorted.length && sorted[i] > lo && sorted[i] < hi && fr.zhz[i] > 1500;
    if (ok) run++; else { const sec = run * fr.hopSec; if (sec >= 0.1 && sec <= 1.2) breaths++; run = 0; }
  }
  report(0.5);
  const sp = bandShares(M, fs); report(0.9);
  const dur = M.length / fs, f = [];
  // کلیپ
  if (clip.runs > 0) f.push(F(clip.runs > 20 ? 'bad' : 'warn', 'کلیپ‌شدن: ' + clip.runs + ' ناحیه‌ی برش‌خورده پیدا شد.', 'وکال را با سطح پایین‌تر دوباره ضبط کن یا از ابزار ترمیم ترکیدگی (declip) در تب مسترینگ استفاده کن.', 0.9));
  else if (peak > 0.97) f.push(F('warn', 'پیک وکال به ' + amp(peak).toFixed(1) + ' dBFS رسیده؛ حاشیه‌ی ایمنی کم است.', 'قبل از افکت‌ها حدود ۳ تا ۶ دیسیبل از سطح کم کن.', 0.9));
  else f.push(F('ok', 'بدون کلیپ؛ پیک ' + amp(peak).toFixed(1) + ' dBFS.', '', 0.9));
  // سطح
  if (activeRms < -32) f.push(F('warn', 'سطح وکال خیلی کم است (RMS حدود ' + activeRms.toFixed(1) + ' dBFS).', 'حدود ' + Math.round(-20 - activeRms) + ' دسی‌بل گین اضافه کن، سپس کمپرسور ملایم بگذار.', 0.85));
  else if (activeRms > -10) f.push(F('warn', 'وکال خیلی بلند ضبط شده (RMS ' + activeRms.toFixed(1) + ' dBFS).', 'سطح را کم کن تا جا برای میکس و لیمیتر بماند.', 0.85));
  else f.push(F('ok', 'سطح وکال مناسب است (RMS ' + activeRms.toFixed(1) + ' dBFS).', '', 0.85));
  // نویز
  const nc = silentKnown ? 0.85 : 0.45;
  if (snr < 15) f.push(F('bad', 'نویز زمینه بالاست (نسبت سیگنال به نویز حدود ' + snr.toFixed(0) + ' dB).', 'کاهش نویز را فعال کن؛ در ضبط بعدی دور از منبع نویز و نزدیک‌تر به میکروفون بخوان.', nc));
  else if (snr < 25) f.push(F('warn', 'کمی نویز زمینه وجود دارد (SNR حدود ' + snr.toFixed(0) + ' dB).', 'کاهش نویز ملایم کمک می‌کند.', nc));
  else f.push(F('ok', 'نویز زمینه کم است (SNR حدود ' + snr.toFixed(0) + ' dB).', '', nc));
  if (!silentKnown) f.push(F('info', 'در فایل سکوت واقعی کم است، پس اندازه‌گیری نویز تقریبی‌تر است.', '', 0.5));
  // دینامیک
  if (dr > 24) f.push(F('warn', 'دینامیک وکال زیاد است (حدود ' + dr.toFixed(0) + ' dB اختلاف بین بخش‌های بلند و آرام).', 'کمپرسور با نسبت ۲:۱ تا ۴:۱ و گین‌ریداکشن ۳ تا ۶ dB پیشنهاد می‌شود.', 0.7));
  else if (dr < 8) f.push(F('info', 'دینامیک کم است؛ وکال احتمالاً از قبل فشرده شده.', 'کمپرسور اضافه نزن.', 0.7));
  else f.push(F('ok', 'دینامیک وکال متعادل است (' + dr.toFixed(0) + ' dB).', '', 0.7));
  // طیف
  if (sp.rumble > 0.03) f.push(F('warn', 'انرژی زیر ۸۰ هرتز زیاد است (غرش/نویز بادی).', 'فیلتر بالاگذر حدود ۸۰ تا ۱۰۰ هرتز بگذار.', 0.75));
  if (sp.mud > 0.35) f.push(F('warn', 'محدوده ۲۰۰ تا ۵۰۰ هرتز پررنگ است؛ صدا ممکن است گرفته باشد.', 'کاهش ۲ تا ۳ dB در حدود ۳۰۰ هرتز را امتحان کن.', 0.65));
  const presRel = sp.db.pres - sp.db.mud;
  if (presRel < -12) f.push(F('warn', 'حضور و وضوح (۲ تا ۵ کیلوهرتز) کم است؛ وکال ممکن است تیره باشد.', 'افزایش ملایم ۱ تا ۳ dB در حدود ۳ تا ۴ کیلوهرتز.', 0.6));
  if (sp.db.sib - sp.db.pres > -3) f.push(F('warn', 'انرژی «س» و «ش» (۵ تا ۹ کیلوهرتز) بالاست.', 'De-Esser حدود ۶ تا ۸ کیلوهرتز لازم است.', 0.6));
  if (sp.db.air - sp.db.pres < -30) f.push(F('info', 'هوای بالای ۹ کیلوهرتز بسیار کم است؛ ممکن است فایل فشرده‌شده (MP3 کم‌بیت) باشد.', '', 0.5));
  if (breaths > 0) f.push(F('info', 'حدود ' + breaths + ' نفس یا بخش کم‌صدا شناسایی شد.', 'اگر بلند است سطح آن‌ها را ۳ تا ۸ dB کم کن (نه حذف کامل).', 0.4));
  return { kind: 'vocal', dur, metrics: { peakDb: amp(peak), activeRms, noiseDb: noise, snr, dr, clipRuns: clip.runs, breaths }, shares: sp, findings: f };
}

function beatReport(L, R, fs, report) {
  const M = monoOf(L, R); report(0.1);
  const peak = peakOf(L, R), clip = clipRuns(L, R), lufs = integratedLufs(L, R, fs); report(0.4);
  let ll = 0, rr = 0, lr = 0, mm = 0, ss = 0; const n = L.length;
  for (let i = 0; i < n; i++) { const a = L[i], b = R[i], m = (a + b) * 0.5, s = (a - b) * 0.5; ll += a * a; rr += b * b; lr += a * b; mm += m * m; ss += s * s; }
  const corr = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1, widthDb = dbp(ss / Math.max(mm, 1e-12)), monoDrop = dbp(mm) - dbp((ll + rr) / 2 / 1);
  const fr = frameStats(M, fs), act = fr.rms.filter((v) => v > -60), dyn = pctl(act, 0.95) - pctl(act, 0.1), plr = amp(peak) - lufs; report(0.55);
  const sp = bandShares(M, fs);
  const S = new Float32Array(n); for (let i = 0; i < n; i++) S[i] = (L[i] - R[i]) * 0.5;
  const N = 4096, pM = avgPower(M, N, 300), pS = avgPower(S, N, 300), bM = bandPow(pM, fs, N, 20, 120), bS = bandPow(pS, fs, N, 20, 120), sideBass = bM + bS > 0 ? bS / (bM + bS) : 0; report(0.75);
  const bpm = estimateBpm(L, R, fs), key = chromaKey(M, fs); report(0.95);
  const f = [];
  if (clip.runs > 0) f.push(F(clip.runs > 20 ? 'bad' : 'warn', 'در بیت ' + clip.runs + ' ناحیه کلیپ پیدا شد.', 'نسخه‌ی تمیزتری از بیت بگیر یا ترمیم ترکیدگی را روشن کن.', 0.9));
  if (amp(peak) > -0.3) f.push(F('warn', 'پیک بیت نزدیک ۰ dBFS است؛ بعد از اضافه‌شدن وکال احتمال کلیپ هست.', 'بیت را ۲ تا ۴ dB پایین بیاور تا برای وکال جا باشد.', 0.9));
  if (lufs > -10 && plr < 9) f.push(F('info', 'بیت احتمالاً از قبل مستر و فشرده شده (لودنس ' + lufs.toFixed(1) + ' LUFS، PLR ' + plr.toFixed(1) + ' dB).', 'روی بیت لیمیتر یا کمپرسور شدید نزن؛ به‌جای آن وکال را جا بده.', 0.75));
  else if (lufs < -20) f.push(F('info', 'بیت آرام است (' + lufs.toFixed(1) + ' LUFS)، احتمالاً مستر نشده.', 'سطح را تنظیم کن و مسترینگ نهایی را روی کل میکس انجام بده.', 0.75));
  else f.push(F('ok', 'لودنس بیت ' + lufs.toFixed(1) + ' LUFS و PLR ' + plr.toFixed(1) + ' dB.', '', 0.8));
  if (corr < 0.2) f.push(F('warn', 'همبستگی استریو کم است (' + corr.toFixed(2) + ')؛ احتمال حذف‌شدن در مونو.', 'سازگاری مونو را بشنو؛ عرض را کم کن.', 0.85));
  if (monoDrop < -3) f.push(F('warn', 'در مونو حدود ' + Math.abs(monoDrop).toFixed(1) + ' dB افت سطح دارد.', 'فازها یا عرض استریوی بیش‌ازحد را بررسی کن.', 0.8));
  if (sideBass > 0.25 && bS > 0) f.push(F('warn', 'بیس (زیر ۱۲۰ هرتز) استریو است.', 'بیس را زیر ۱۰۰ تا ۱۲۰ هرتز مونو کن.', 0.7));
  if (sp.low + sp.rumble > 0.7) f.push(F('warn', 'بیس بیش‌ازحد غالب است (' + Math.round((sp.low + sp.rumble) * 100) + '٪ انرژی زیر ۲۰۰ هرتز).', 'زیر ۱۵۰ هرتز کمی کم کن تا جا برای بیس و وکال باز شود.', 0.65));
  if (sp.mud > 0.3) f.push(F('info', 'محدوده‌ی ۲۰۰ تا ۵۰۰ هرتز در بیت پررنگ است.', 'بعداً برای باز شدن وکال همین ناحیه را در بیت کمی کم کن.', 0.55));
  if (sp.air < 0.0005) f.push(F('info', 'بالای ۹ کیلوهرتز تقریباً خالی است؛ احتمال فایل فشرده یا تیره.', '', 0.5));
  f.push(F('info', bpm.bpm ? 'تمپوی بیت حدود ' + bpm.bpm + ' BPM است.' : 'تمپوی بیت قابل تشخیص نبود.', '', bpm.confidence));
  f.push(F('info', 'گام احتمالی: ' + KEYN[key.tonic] + (key.minor ? ' مینور' : ' ماژور') + ' (در بیت‌های پرضرب، تشخیص گام کم‌اطمینان‌تر است).', '', Math.min(0.7, key.confidence)));
  return { kind: 'beat', dur: n / fs, metrics: { peakDb: amp(peak), lufs, plr, dyn, corr, widthDb, monoDrop, sideBass, bpm: bpm.bpm, bpmConf: bpm.confidence, key }, shares: sp, findings: f };
}

/* ================= تشخیص تقریبی سازها (روش سیگنالی، بدون مدل ML) ================= */
const clamp01 = (v) => Math.max(0, Math.min(1, v));
function pickOnsets(flux, minGap) {
  let m = 0, s = 0; for (const v of flux) m += v; m /= flux.length; for (const v of flux) s += (v - m) * (v - m); s = Math.sqrt(s / flux.length);
  const thr = m + 1.0 * s, idx = [];
  for (let i = 3; i < flux.length - 3; i++) {
    if (flux[i] < thr || flux[i] < 4) continue; /* جهش کمتر از ۴ دسی‌بل ضرب نیست */ let ok = true; for (let k = -3; k <= 3; k++) if (flux[i + k] > flux[i]) { ok = false; break; }
    if (ok && (!idx.length || i - idx[idx.length - 1] >= minGap)) idx.push(i);
  }
  let on = 0; for (const i of idx) on += flux[i]; on /= Math.max(1, idx.length);
  let rest = 0, c = 0; const set = new Set(idx); for (let i = 0; i < flux.length; i++) if (!set.has(i)) { rest += flux[i]; c++; }
  return { idx, ratio: on / Math.max(rest / Math.max(1, c), 1e-6) };
}
function acfPeak(flux, lo, hi) {
  let m = 0; for (const v of flux) m += v; m /= flux.length; let z = 0; for (const v of flux) z += (v - m) * (v - m); if (z <= 0) return 0;
  let best = 0; for (let lag = lo; lag <= Math.min(hi, flux.length - 2); lag++) { let c = 0; for (let i = lag; i < flux.length; i++) c += (flux[i] - m) * (flux[i - lag] - m); best = Math.max(best, c / z); } return best;
}
function coincide(a, b, tol) { if (!a.length) return 0; const s = new Set(b); let n = 0; for (const i of a) { for (let k = -tol; k <= tol; k++) if (s.has(i + k)) { n++; break; } } return n / a.length; }
function instrumentReport(L, R, fs, report) {
  let M = monoOf(L, R); const maxN = Math.floor(fs * 90);
  if (M.length > maxN) { const s = Math.floor((M.length - maxN) / 2); M = M.subarray(s, s + maxN); }
  const N = 2048, hop = 512, w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const bw = fs / N, nyq = fs / 2 - 200;
  const B = { kick: [35, 120], bass: [40, 200], body: [150, 300], mid: [200, 2000], clap: [1000, 3000], snz: [2000, 6000], hat: [7000, Math.min(14000, nyq)], pm: [3000, 7000] };
  const keys = Object.keys(B), rng = {}; for (const k of keys) rng[k] = [Math.max(1, Math.ceil(B[k][0] / bw)), Math.min(N / 2 - 1, Math.floor(B[k][1] / bw))];
  const F = Math.max(8, Math.floor((M.length - N) / hop)), E = {}, re = new Float64Array(N), im = new Float64Array(N);
  for (const k of keys) E[k] = new Float64Array(F);
  const peaky = new Float64Array(F), cent = new Float64Array(F), tot = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    const p = f * hop; for (let i = 0; i < N; i++) { re[i] = (M[p + i] || 0) * w[i]; im[i] = 0; } fftInPlace(re, im);
    const pw = new Float64Array(N / 2); for (let k = 0; k < N / 2; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
    for (const k of keys) { let s = 0; for (let b = rng[k][0]; b <= rng[k][1]; b++) s += pw[b]; E[k][f] = s; }
    let mx = 0, sm = 0, nb = 0, cn = 0, cd = 0; for (let b = rng.mid[0]; b <= rng.mid[1]; b++) { if (pw[b] > mx) mx = pw[b]; sm += pw[b]; nb++; }
    peaky[f] = sm > 0 ? 10 * Math.log10(mx / (sm / nb)) : 0;
    for (let b = rng.mid[0]; b <= Math.min(N / 2 - 1, Math.floor(8000 / bw)); b++) { cn += pw[b] * b * bw; cd += pw[b]; } cent[f] = cd > 0 ? cn / cd : 0; tot[f] = cd;
    if (f % 500 === 0) report(f / F * 0.9);
  }
  const dB = {}, flux = {}; let gmax = -200; // کف dB مشترک برای همه‌ی باندها تا باندهای بسیار ضعیف مصنوعاً برجسته نشوند
  for (const k of keys) for (let i = 0; i < F; i++) { const v = 10 * Math.log10(E[k][i] + 1e-9); if (v > gmax) gmax = v; }
  for (const k of keys) { const e = E[k], d = new Float64Array(F); for (let i = 0; i < F; i++) d[i] = Math.max(10 * Math.log10(e[i] + 1e-9), gmax - 50);
    const fl = new Float64Array(F); for (let i = 1; i < F; i++) fl[i] = Math.max(0, d[i] - d[i - 1]); dB[k] = d; flux[k] = fl; }
  const dur = F * hop / fs, fps = fs / hop, gap = Math.round(0.07 * fps);
  const on = {}; for (const k of keys) on[k] = pickOnsets(flux[k], gap);
  const rate = (k) => on[k].idx.length / dur, prom = (k) => clamp01((on[k].ratio - 2.5) / 5);
  const per = (k) => clamp01(acfPeak(flux[k], Math.round(0.15 * fps), Math.round(1.2 * fps)) * 2.5);
  let allE = 0, kE = 0, bE = 0, hE = 0, mE = 0, zE = 0; for (const k of ['kick', 'bass', 'body', 'mid', 'snz', 'hat']) { let s = 0; for (let i = 0; i < F; i++) s += E[k][i]; if (k === 'kick') kE = s; if (k === 'bass') bE = s; if (k === 'hat') hE = s; if (k === 'mid') mE = s; if (k === 'snz') zE = s; allE += s; }
  const zShare = clamp01(zE / Math.max(allE, 1e-9) * 300), mShare = clamp01(mE / Math.max(allE, 1e-9) * 6);
  const out = [];
  const add = (id, name, conf, why) => out.push({ id, name, conf: Math.round(clamp01(conf) * 100), why });
  // کیک
  const kRate = rate('kick'), kOK = kRate >= 0.4 && kRate <= 6 ? 1 : 0.3, kShare = clamp01(kE / Math.max(allE, 1e-9) * 20);
  add('kick', 'Kick', (0.5 * prom('kick') + 0.5 * per('kick')) * kOK * Math.max(0.1, kShare), 'ضربه‌های منظم زیر ۱۲۰ هرتز');
  // بیس: انرژی پایدار و تونال در ۶۰ تا ۲۵۰
  let sus = 0, p95 = 0; { const s = Float64Array.from(dB.bass).sort(); p95 = s[Math.floor(F * 0.95)]; } for (let i = 0; i < F; i++) if (dB.bass[i] > p95 - 15) sus++;
  sus /= F;
  add('bass', 'Bass', clamp01(sus) * 0.8 * clamp01(bE / Math.max(allE, 1e-9) * 6) * clamp01(kShare + 0.3), 'انرژی پایدار در ۶۰ تا ۲۵۰ هرتز');
  // اسنر/کلپ: ضرب‌های ۲ تا ۶ کیلوهرتز که با کیک هم‌زمان نیستند؛ اگر بدنه‌ی ۱۵۰ تا ۳۰۰ هرتز دارند اسنر، وگرنه کلپ
  const near = (set, i, tol) => { for (let k = -tol; k <= tol; k++) if (set.has(i + k)) return true; return false; };
  const kickS = new Set(on.kick.idx), bodyS = new Set(on.body.idx), sn = on.snz.idx.filter((i) => !near(kickS, i, 2));
  const snareIdx = sn.filter((i) => near(bodyS, i, 2)), clapIdx = sn.filter((i) => !near(bodyS, i, 2));
  const trainPer = (idx) => { const tr = new Float64Array(F); idx.forEach((i) => { tr[i] = 1; }); return clamp01(acfPeak(tr, Math.round(0.15 * fps), Math.round(1.2 * fps)) * 2.5); };
  const hr = rate('hat'), hatLike = hr > 3 && sn.length / dur > 0.9 * hr ? 0.3 : 1; /* اگر ضرب‌های میانی هم‌تراکم هایهت‌اند، احتمالاً خود هایهت‌اند */
  const okRate = (n) => (n / dur >= 0.3 && n / dur <= 3 ? 1 : 0.25) * hatLike, zf = Math.max(0.25, zShare);
  add('snare', 'Snare', (0.5 * prom('snz') + 0.5 * trainPer(snareIdx)) * okRate(snareIdx.length) * zf, 'نویز ۲ تا ۶ کیلوهرتز همراه با بدنه‌ی ۱۵۰ تا ۳۰۰ هرتز، جدا از کیک');
  add('clap', 'Clap', (0.5 * prom('clap') + 0.5 * trainPer(clapIdx)) * okRate(clapIdx.length) * zf * 0.8, 'انفجار میانی بدون بدنه‌ی پایین و جدا از کیک');
  // هایهت
  const hRate = rate('hat'), hDen = clamp01((hRate - 1) / 3);
  add('hat', 'Hi-Hat', (0.4 * prom('hat') + 0.3 * per('hat') + 0.3 * hDen) * clamp01(hE / Math.max(allE, 1e-9) * 200 + 0.2), 'ضربه‌های متراکم بالای ۷ کیلوهرتز');
  // پرکاشن عمومی
  const pRate = rate('pm'), pPer = per('pm');
  const hatC = (out.find((o) => o.id === 'hat') || { conf: 0 }).conf / 100;
  add('perc', 'Percussion', Math.min(0.35, prom('pm') * (pRate > 3 ? 1 : 0.3) * (1 - 0.5 * pPer) * 0.6 * (1 - hatC)), 'ضرب‌های نامنظم ۳ تا ۷ کیلوهرتز (تخمین ضعیف)');
  // سازهای تونال
  let pk = 0, ce = 0, nm = 0; const mdb = dB.mid; const ms = Float64Array.from(mdb).sort(), mp95 = ms[Math.floor(F * 0.95)]; let mus = 0, fm = 0, fc = 0;
  for (let i = 0; i < F; i++) { pk += peaky[i]; if (mdb[i] > mp95 - 10) { ce += cent[i]; nm++; } }
  pk /= F; ce = nm ? ce / nm : 0; for (let i = 0; i < F; i++) { if (mdb[i] > mp95 - 10 && flux.mid[i] < 1.5) mus++; fm += flux.mid[i]; } mus /= F; fm /= F;
  const tonal = clamp01((pk - 5) / 10) * Math.max(0.2, mShare), mRate = rate('mid'), idx = on.mid.idx; let drop = 0, dc = 0; const lag = Math.round(0.4 * fps);
  for (const i of idx) if (i + lag < F) { drop += mdb[i] - mdb[i + lag]; dc++; } drop = dc ? drop / dc : 0;
  let ss = 0, mm = 0; for (let i = 0; i < L.length; i += 4) { const a = L[i], b = R[i]; mm += ((a + b) / 2) ** 2; ss += ((a - b) / 2) ** 2; } const width = clamp01((10 * Math.log10((ss + 1e-12) / (mm + 1e-12)) + 15) / 12);
  const sustained = clamp01(mus * 1.3) * clamp01(1 - fm / 3), slow = mRate < 1.5 ? 1 : 0.4;
  const padScore = tonal * sustained * slow * (0.6 + 0.4 * width) * (drop < 5 ? 1 : 0.5);
  add('pad', 'Pad', Math.min(0.7, padScore), 'صدای پایدار و تونال با تغییر آهسته');
  add('strings', 'Strings', Math.min(0.45, padScore * (ce > 1000 ? 0.8 : 0.4)), 'پایدار و تونال با طیف روشن‌تر (تخمین ضعیف)');
  const plucked = clamp01((drop - 4) / 8) * (mRate >= 0.5 && mRate <= 8 ? 1 : 0.3);
  add('piano', 'Piano', Math.min(0.45, tonal * plucked * 0.8), 'ضربه‌ی تونال با افت انرژی (تخمین ضعیف)');
  add('guitar', 'Guitar', Math.min(0.35, tonal * plucked * (ce > 700 && ce < 3500 ? 0.7 : 0.3)), 'مشابه پیانو با مرکز طیف میانی (تخمین ضعیف)');
  add('synth', 'Synth', Math.min(0.45, tonal * sustained * (ce > 1500 ? 0.8 : 0.4) * (mRate >= 1.5 ? 1 : 0.6)), 'تونال و روشن با پایداری بالا (تخمین ضعیف)');
  if (globalThis.__dbg) console.log(JSON.stringify({ pk, tonal, mShare, mus, fm, mRate, drop, width, sustained, slow, padScore, ce }));
  out.sort((a, b) => b.conf - a.conf);
  return { kind: 'instruments', dur, bpm: null, items: out, note: 'تشخیص از روی میکس استریو انجام می‌شود و قطعی نیست؛ برای جداسازی دقیق مدل‌های ML لازم‌اند.' };
}

/* ================= تطبیق وکال و بیت (گام، تمپو، تعادل ولوم، تداخل فرکانسی) ================= */
function avgPowerGated(x, N, maxFrames, minDb) { // مثل avgPower ولی فریم‌های کم‌انرژی (سکوت) را کنار می‌گذارد
  const re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2), w = new Float64Array(N), hop = N / 2;
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const total = Math.max(1, Math.floor((x.length - N) / hop)), stride = Math.max(1, Math.floor(total / maxFrames)); let c = 0;
  for (let f = 0; f < total; f += stride) {
    const p = f * hop; if (p + N > x.length) break; let e = 0; for (let i = 0; i < N; i++) e += x[p + i] * x[p + i];
    if (dbp(e / N) < minDb) continue;
    for (let i = 0; i < N; i++) { re[i] = x[p + i] * w[i]; im[i] = 0; }
    fftInPlace(re, im); for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k]; c++;
  }
  if (c) for (let k = 0; k < pw.length; k++) pw[k] /= c; return pw;
}
const MBANDS = [['low', 80, 250, 'بیس و بدنه'], ['mud', 250, 500, 'گرفتگی'], ['mid', 500, 2000, 'میانی'], ['pres', 2000, 5000, 'حضور و وضوح'], ['air', 5000, 10000, 'سینه‌ی «س و ش» و هوا']];
function keyRelation(a, b) {
  const rm = (k) => (k.minor ? (k.tonic + 3) % 12 : k.tonic), ra = rm(a), rb = rm(b);
  const fi = (x) => (x * 7) % 12, d0 = Math.abs(fi(ra) - fi(rb)), dist = Math.min(d0, 12 - d0);
  const shift = ((rb - ra + 6) % 12 + 12) % 12 - 6;
  return { dist, shift, same: a.tonic === b.tonic && a.minor === b.minor, relative: ra === rb && a.minor !== b.minor, parallel: a.tonic === b.tonic && a.minor !== b.minor };
}
function mixReport(v, b, gains, report) {
  const vg = gains.vocal > 0 ? gains.vocal : 1, bg = gains.beat > 0 ? gains.beat : 1, vgDb = 20 * Math.log10(vg), bgDb = 20 * Math.log10(bg), f = [];
  const vp = analyzePitch(v.L, v.R, v.fs, () => {}); report(0.25);
  const beatKey = chromaKey(monoOf(b.L, b.R), b.fs), vb = estimateBpm(v.L, v.R, v.fs), bb = estimateBpm(b.L, b.R, b.fs); report(0.45);
  // ۱) گام
  const KN = (k) => KEYN[k.tonic] + (k.minor ? ' مینور' : ' ماژور');
  if (vp.frames && vp.key) {
    const r = keyRelation(vp.key, beatKey), conf = Math.min(vp.key.confidence, Math.min(0.7, beatKey.confidence));
    if (r.same || r.relative || r.parallel || r.dist <= 1) f.push(F('ok', 'گام وکال (' + KN(vp.key) + ') و بیت (' + KN(beatKey) + ') ' + (r.same ? 'یکی است.' : r.relative ? 'نسبی‌اند و کاملاً سازگارند.' : r.parallel ? 'موازی‌اند؛ سازگار ولی با حس متفاوت.' : 'نزدیک‌اند و سازگارند.'), '', conf));
    else if (r.dist === 2) f.push(F('info', 'گام وکال (' + KN(vp.key) + ') با بیت (' + KN(beatKey) + ') نسبتاً دور است ولی ناهماهنگ نیست.', 'اگر جایی ناجور شنیدی، اتوتیون روی گام بیت را امتحان کن.', conf));
    else f.push(F('warn', 'گام وکال (' + KN(vp.key) + ') با گام بیت (' + KN(beatKey) + ') ناسازگار است.', 'اتوتیون روی گام بیت یا انتقال بیت حدود ' + (r.shift > 0 ? '+' : '') + r.shift + ' نیم‌پرده (ترجیحاً با گوش تأیید شود).', conf));
  } else f.push(F('info', 'گام وکال قابل تشخیص نبود؛ مقایسه‌ی گام ممکن نشد.', '', 0.3));
  // ۲) تمپو
  if (vb.bpm && bb.bpm) {
    const hi = Math.max(vb.bpm, bb.bpm), lo = Math.min(vb.bpm, bb.bpm), ratio = hi / lo;
    const near = (x) => Math.abs(ratio - x) / x < 0.04;
    if (near(1)) f.push(F('ok', 'تمپوی وکال (' + vb.bpm + ') و بیت (' + bb.bpm + ') یکی است.', '', 0.4));
    else if (near(2)) f.push(F('ok', 'تمپوها نسبت دو برابر/نصف دارند (' + vb.bpm + ' و ' + bb.bpm + ')؛ این معمولاً همخوان است.', '', 0.4));
    else f.push(F('info', 'تمپوی وکال (' + vb.bpm + ') با بیت (' + bb.bpm + ') نمی‌خواند.', 'تمپوی وکال از ضرب‌های گفتار تخمین زده می‌شود و کم‌اطمینان است؛ هم‌ترازی را با گوش و Offset بررسی کن.', 0.3));
  } else f.push(F('info', 'تمپو برای مقایسه به‌اندازه‌ی کافی مطمئن تشخیص داده نشد.', '', 0.2));
  report(0.55);
  // ۳) تعادل ولوم (لودنس اثربخش با ولوم‌های فعلی)
  const lv = integratedLufs(v.L, v.R, v.fs) + vgDb, lb = integratedLufs(b.L, b.R, b.fs) + bgDb, diff = lv - lb, target = 1.5; let dv = 0;
  if (diff < -1.5 || diff > 4.5) { dv = Math.max(-12, Math.min(12, Math.round((target - diff) * 2) / 2)); }
  if (dv === 0) f.push(F('ok', 'تعادل وکال و بیت مناسب است (وکال ' + (diff >= 0 ? '+' : '') + diff.toFixed(1) + ' LU نسبت به بیت).', '', 0.7));
  else f.push(F(Math.abs(diff - target) > 7 ? 'bad' : 'warn', diff < -1.5 ? 'وکال نسبت به بیت ضعیف است (' + diff.toFixed(1) + ' LU).' : 'وکال نسبت به بیت خیلی بلند است (+' + diff.toFixed(1) + ' LU).', 'حدود ' + (dv > 0 ? '+' : '') + dv.toFixed(1) + ' dB روی ولوم وکال (دکمه‌ی «اعمال پیشنهاد ولوم»).', 0.7));
  // ۴) تداخل فرکانسی
  const N = 4096, vm = monoOf(v.L, v.R), bm = monoOf(b.L, b.R), vfr = frameStats(vm, v.fs), vMin = pctl(vfr.rms, 0.95) - 25;
  const pV = avgPowerGated(vm, N, 300, vMin), pB = avgPower(bm, N, 300); report(0.8);
  let vTot = 0; const bandV = {}, bandB = {}; for (const [k, a, z] of MBANDS) { bandV[k] = bandPow(pV, v.fs, N, a, z); bandB[k] = bandPow(pB, b.fs, N, a, z); vTot += bandV[k]; }
  const lim = { low: [0, -12], mud: [-6, 0], mid: [-3, 0], pres: [-2, 2], air: [-99, -99] };
  for (const [k, a, z, nm] of MBANDS) {
    if (k === 'air') continue;
    const share = vTot > 0 ? bandV[k] / vTot : 0; if (share < 0.04) continue;
    const d = dbp(bandV[k]) + vgDb - (dbp(bandB[k]) + bgDb), L2 = lim[k];
    if (k === 'low') { if (d > -12) f.push(F('warn', 'وکال در محدوده‌ی ' + a + ' تا ' + z + ' هرتز (' + nm + ') با بیت رقابت می‌کند.', 'فیلتر بالاگذر وکال حدود ۹۰ تا ۱۲۰ هرتز؛ در صورت نیاز بیس بیت را کمی کم کن.', 0.6)); continue; }
    if (d < L2[0]) f.push(F('bad', 'بیت محدوده‌ی ' + nm + ' (' + a + ' تا ' + z + ' هرتز) را روی وکال می‌پوشاند (' + d.toFixed(1) + ' dB).', 'همان ناحیه را در بیت ۲ تا ۴ dB کم کن یا وکال را کمی روشن‌تر/بلندتر کن.', 0.6));
    else if (d < L2[1]) f.push(F('warn', 'وکال و بیت در محدوده‌ی ' + nm + ' (' + a + ' تا ' + z + ' هرتز) رقابت می‌کنند (' + (d >= 0 ? '+' : '') + d.toFixed(1) + ' dB).', 'کاهش ۱ تا ۲ dB در همان ناحیه‌ی بیت جا باز می‌کند.', 0.55));
    else f.push(F('ok', 'محدوده‌ی ' + nm + ' بین وکال و بیت متعادل است.', '', 0.55));
  }
  // ۵) استریو
  let mm = 0, ss = 0; for (let i = 0; i < v.L.length; i += 2) { const m = (v.L[i] + v.R[i]) / 2, s = (v.L[i] - v.R[i]) / 2; mm += m * m; ss += s * s; }
  const vw = dbp(ss / Math.max(mm, 1e-12)); report(0.95);
  if (vw > -10) f.push(F('info', 'وکال کم‌وبیش استریو است (عرض ' + vw.toFixed(1) + ' dB)؛ وکال اصلی معمولاً بهتر است در مرکز و تقریباً مونو باشد.', 'در صورت امکان وکال را مونو کن و عرض را با افکت (ریورب/دابلینگ) بساز.', 0.6));
  else f.push(F('ok', 'وکال تقریباً مونو و در مرکز است؛ مناسب میکس.', '', 0.6));
  const sug = { vocalDb: dv, vocalGain: null, beatGain: null };
  if (dv !== 0) { let nv = vg * Math.pow(10, dv / 20), nb = bg; if (nv > 1.5) { nb = bg * Math.pow(10, -(20 * Math.log10(nv / 1.5)) / 20); nv = 1.5; } sug.vocalGain = Math.round(nv * 100) / 100; sug.beatGain = Math.round(nb * 100) / 100; }
  return { kind: 'mix', findings: f, suggest: sug, metrics: { diff, lufsVocal: lv, lufsBeat: lb } };
}
const KEYN = ['دو', 'دو♯', 'ر', 'ر♯', 'می', 'فا', 'فا♯', 'سل', 'سل♯', 'لا', 'لا♯', 'سی'];

self.onmessage = (ev) => {
  const m = ev.data, id = m.id;
  try {
    const rep = (p) => self.postMessage({ id, type: 'progress', p });
    if (m.cmd === 'vocal') {
      const pitch = analyzePitch(m.L, m.R, m.fs, rep), bpm = estimateBpm(m.L, m.R, m.fs);
      self.postMessage({ id, type: 'done', result: { pitch, bpm } });
    } else if (m.cmd === 'lufs') {
      self.postMessage({ id, type: 'done', result: { lufs: integratedLufs(m.L, m.R, m.fs) } });
    } else if (m.cmd === 'bpm') {
      self.postMessage({ id, type: 'done', result: { bpm: estimateBpm(m.L, m.R, m.fs) } });
    } else if (m.cmd === 'vocalReport') {
      self.postMessage({ id, type: 'done', result: vocalReport(m.L, m.R, m.fs, rep) });
    } else if (m.cmd === 'beatReport') {
      self.postMessage({ id, type: 'done', result: beatReport(m.L, m.R, m.fs, rep) });
    } else if (m.cmd === 'instruments') {
      self.postMessage({ id, type: 'done', result: instrumentReport(m.L, m.R, m.fs, rep) });
    } else if (m.cmd === 'mix') {
      self.postMessage({ id, type: 'done', result: mixReport(m.v, m.b, m.gains || {}, rep) });
    } else throw new Error('unknown cmd');
  } catch (e) { self.postMessage({ id, type: 'error', message: String(e && e.message || e) }); }
};
