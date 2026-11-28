'use strict';
/* تغییر تمپو (WSOLA) و گام (WSOLA + بازنمونه‌گیری مکعبی) برای بیت استریو؛ بدون وابستگی خارجی.
   speed: ضریب تمپو (۱٫۱ یعنی ۱۰٪ سریع‌تر)، semis: نیم‌پرده‌ها (مثبت = زیرتر). طول خروجی = طول ورودی / speed. */
function wsola(chs, fs, stretch, onp) {
  const n = chs[0].length, nc = chs.length, N = 1 << Math.round(Math.log2(0.046 * fs)), Ho = N >> 1, D = 4, Nd = N / D, Dd = (N >> 2) / D;
  const nd = Math.floor(n / D), m = new Float32Array(nd), w = new Float32Array(N);
  for (let i = 0; i < nd; i++) { let s = 0; for (let j = 0; j < D; j++) for (let c = 0; c < nc; c++) s += chs[c][i * D + j]; m[i] = s; }
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const outLen = Math.ceil(n * stretch), out = chs.map(() => new Float32Array(outLen + N)), Hi = Ho / stretch;
  let prev = 0;
  for (let k = 0, outPos; (outPos = k * Ho) < outLen; k++) {
    let pos = 0;
    if (k > 0) { // پیدا کردن بهترین آفست: ادامه‌ی طبیعی فریم قبلی را با کاندیدها (روی نسخه‌ی ۴× کم‌نمونه) مقایسه می‌کنیم
      const nom = Math.round(k * Hi), nomd = (nom / D) | 0, td = ((prev + Ho) / D) | 0;
      pos = Math.max(0, Math.min(nom, n - N));
      if (td + Nd <= nd) {
        let best = -Infinity, bo = -1;
        for (let o = -Dd; o <= Dd; o++) {
          const cs = nomd + o; if (cs < 0 || cs + Nd > nd) continue;
          let x = 0, e = 1e-9; for (let j = 0; j < Nd; j += 2) { const a = m[cs + j]; x += a * m[td + j]; e += a * a; }
          const sc = x / Math.sqrt(e); if (sc > best) { best = sc; bo = cs; }
        }
        if (bo >= 0) pos = bo * D;
      }
    }
    prev = pos;
    const lim = Math.min(N, n - pos);
    for (let c = 0; c < nc; c++) { const src = chs[c], dst = out[c]; for (let i = 0; i < lim; i++) dst[outPos + i] += src[pos + i] * (k === 0 && i < Ho ? 1 : w[i]); }
    if ((k & 255) === 0) onp(Math.min(1, outPos / outLen));
  }
  return out.map((d) => new Float32Array(d.buffer, 0, outLen));
}
function resample(x, r) { // r > 1: کوتاه‌تر و زیرتر (Catmull-Rom)
  const n = x.length, m = Math.floor((n - 1) / r), y = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    const p = i * r, i0 = p | 0, f = p - i0, a = x[i0 > 0 ? i0 - 1 : 0], b = x[i0], c = x[i0 + 1], d = x[i0 + 2 < n ? i0 + 2 : n - 1];
    y[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  }
  return y;
}
self.onmessage = (ev) => {
  try {
    const { chs, fs, speed, semis } = ev.data, p = Math.pow(2, semis / 12), st = p / speed; let o = chs;
    if (Math.abs(st - 1) > 1e-4) o = wsola(o, fs, st, (q) => self.postMessage({ type: 'progress', p: q * (semis ? 0.9 : 1) }));
    if (semis) o = o.map((x) => resample(x, p));
    self.postMessage({ type: 'done', chs: o }, o.map((c) => c.buffer));
  } catch (e) { self.postMessage({ type: 'error', message: String((e && e.message) || e) }); }
};
