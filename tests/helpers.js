// Shared helpers: load the worker into a vm sandbox, synthetic music, independent true-peak reference.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.resolve(__dirname, '..');

function loadWorker(names, patch) {
  let src = fs.readFileSync(path.join(ROOT, 'workers', 'audio-worker.js'), 'utf8');
  if (patch) src = patch(src);
  const ctx = { self: { postMessage() {} }, console, Math, Float32Array, Float64Array, Int32Array, Int16Array, Uint8Array, Uint8ClampedArray, Array, Object, Set, Map, Date, String, Number, JSON, isFinite, Error, Promise, setTimeout };
  ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(src + '\n;globalThis.__X={' + names.join(',') + '};', ctx, { filename: 'audio-worker.js' });
  return ctx.__X;
}
/* بخشی از یک فایل مرورگر (بین دو نشانه) را در sandbox اجرا می‌کند و نام‌های خواسته‌شده را برمی‌گرداند */
function loadSlice(file, from, to, names, extra) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const a = src.indexOf(from), b = to ? src.indexOf(to, a) : src.length;
  if (a < 0 || b < 0) throw new Error('marker not found in ' + file);
  const ctx = Object.assign({ Math, Uint8Array, Float32Array, DataView, ArrayBuffer, String, Number, Error, btoa: (s) => Buffer.from(s, 'binary').toString('base64') }, extra || {});
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + '\n;globalThis.__X={' + names.join(',') + '};', ctx);
  return ctx.__X;
}
function music(fs_, sec, seed, hat, loud, lp) { // کیک + باس + هارمونیک + های‌هت نویزی، شبیه یک بیت پر انرژی
  let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; };
  const N = Math.round(fs_ * sec), L = new Float32Array(N), R = new Float32Array(N), TP = 2 * Math.PI, ph = [0, 0, 0, 0], fr = [55, 220, 554.4, 1320];
  let l1 = 0;
  for (let n = 0; n < N; n++) {
    const t = n / fs_, b = (t % 0.5) / 0.5, kick = Math.exp(-b * 9) * Math.sin(ph[0] += TP * (50 + 80 * Math.exp(-b * 25)) / fs_);
    let v = 0.9 * kick; for (let i = 1; i < 4; i++) { ph[i] += TP * fr[i] * (1 + 0.002 * Math.sin(t * 5)) / fs_; v += 0.25 * Math.sin(ph[i]) * (i === 1 ? 1 : 0.6); }
    let h = hat * rnd() * Math.exp(-(((t + 0.125) % 0.25) / 0.25) * 30);
    if (lp) { const a = Math.exp(-TP * lp / fs_); l1 = a * l1 + (1 - a) * h; h = l1 * 2; }
    const sn = (Math.floor(t / 0.5) % 2) ? 0.5 * rnd() * Math.exp(-b * 10) : 0;
    L[n] = (v + h + sn) * loud; R[n] = (v * 0.9 - h + sn * 0.8) * loud;
  }
  return [L, R];
}
/* مرجع مستقل پیک واقعی: ۸ برابر بیش‌نمونه با هسته‌ی sinc کایزر ۶۴نمونه‌ای (متفاوت از هسته‌ی لیمیتر) */
function refTruePeakDb(L, R, T = 64, beta = 9) {
  const H = T / 2;
  const i0 = (x) => { let s = 1, t = 1; for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
  const kernels = [];
  for (let p = 1; p < 8; p++) {
    const frac = p / 8, h = new Float64Array(T); let sum = 0;
    for (let k = 0; k < T; k++) { const t = (k - (H - 1)) - frac, u = t / H, sinc = Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t); h[k] = sinc * (Math.abs(u) < 1 ? i0(beta * Math.sqrt(1 - u * u)) / i0(beta) : 0); sum += h[k]; }
    for (let k = 0; k < T; k++) h[k] /= sum; kernels.push(h);
  }
  let m = 0; const N = L.length;
  for (const x of [L, R]) {
    for (let n = 0; n < N; n++) { const a = Math.abs(x[n]); if (a > m) m = a; }
    for (let n = H; n < N - H; n++) for (const h of kernels) { let a = 0; for (let k = 0; k < T; k++) a += h[k] * x[n - (H - 1) + k]; a = Math.abs(a); if (a > m) m = a; }
  }
  return 20 * Math.log10(m);
}
/* مرجع «متر استاندارد»: همان فیلتر ۴ برابرِ ۴۹نمونه‌ای با پنجره‌ی هن که کتابخانه‌ی libebur128 (و بسیاری از مترهای BS.1770) به کار می‌برند */
function stdTruePeakDb(L, R) {
  const taps = 49, f = 4, h = new Float64Array(taps);
  for (let j = 0; j < taps; j++) { let m = j - (taps - 1) / 2, c = 1; if (Math.abs(m) > 1e-9) { m *= Math.PI / f; c = Math.sin(m) / m; } h[j] = c * 0.5 * (1 - Math.cos(2 * Math.PI * j / (taps - 1))); }
  let pk = 0; const N = L.length;
  for (const x of [L, R]) {
    for (let n = 0; n < N; n++) { const a = Math.abs(x[n]); if (a > pk) pk = a; }
    for (let n = 8; n < N - 8; n++) for (let p = 1; p < f; p++) {
      let a = 0; for (let i = 0; p + f * i < taps; i++) a += h[p + f * i] * x[n + 6 - i];
      a = Math.abs(a); if (a > pk) pk = a;
    }
  }
  return 20 * Math.log10(pk);
}
const samplePeakDb = (L, R) => { let m = 0; for (let i = 0; i < L.length; i++) { m = Math.max(m, Math.abs(L[i]), Math.abs(R[i])); } return 20 * Math.log10(m); };
module.exports = { ROOT, loadWorker, loadSlice, music, refTruePeakDb, stdTruePeakDb, samplePeakDb };
