const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWorker } = require('./helpers');
const W = loadWorker(['vocalAnalyze', 'autotune']);

function tone(freq, fs = 48000, seconds = 1.5, phase = 0) {
  const n = Math.round(fs * seconds), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = R[i] = 0.2 * Math.sin(2 * Math.PI * freq * i / fs + phase);
  return { L, R, fs, analysis: W.vocalAnalyze(L, fs) };
}
function zeroCrossingHz(x, fs) {
  let c = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] <= 0 && x[i] > 0) c++;
  return c / (x.length / fs);
}
const opts = (allowed, extra = {}) => Object.assign({ allowed, offset: 0, amount: 1, speed: 0, vib: 1, maxShift: 3, shift: 0, formant: 0 }, extra);

test('AutoTune preserves a correctly tuned sustained tone (unity-ratio reconstruction)', () => {
  const a = tone(220), allowed = new Uint8Array(24); allowed[18] = 1; // A pitch class
  const out = W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed, { amount: 0 }));
  let e = 0; for (let i = 0; i < a.L.length; i++) e += (out.L[i] - a.L[i]) ** 2;
  assert.ok(Math.sqrt(e / a.L.length) < 1e-6, 'unity-ratio RMSE');
});

test('AutoTune corrects a sustained G#3 tone toward A3', () => {
  const a = tone(207.65), allowed = new Uint8Array(24); allowed[18] = 1;
  const out = W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed));
  const hz = zeroCrossingHz(out.L, a.fs);
  assert.ok(Math.abs(hz - 220) < 1.5, 'corrected frequency ' + hz);
  assert.ok(out.L.every(Number.isFinite) && out.R.every(Number.isFinite));
});

test('AutoTune keeps linked identical stereo channels identical', () => {
  const a = tone(207.65), allowed = new Uint8Array(24); allowed[18] = 1;
  const out = W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed));
  assert.deepEqual(out.L, out.R);
});

test('AutoTune rejects malformed note maps and analysis instead of returning corrupted audio', () => {
  const a = tone(220), allowed = new Uint8Array(24); allowed[18] = 1;
  assert.throws(() => W.autotune(a.L, a.R, a.fs, a.analysis, opts(new Uint8Array(12))), /۲۴ خانه/);
  assert.throws(() => W.autotune(a.L, a.R, a.fs, { f0: new Float32Array(2), midi: new Float32Array(1), clar: new Float32Array(2), hop: 480 }, opts(allowed)), /تحلیل پیچ/);
  assert.throws(() => W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed, { speed: NaN })), /سرعت اصلاح/);
});

test('AutoTune validates formant and pitch-shift controls', () => {
  const a = tone(220), allowed = new Uint8Array(24); allowed[18] = 1;
  assert.throws(() => W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed, { formant: 9 })), /فرمانت/);
  assert.throws(() => W.autotune(a.L, a.R, a.fs, a.analysis, opts(allowed, { shift: Infinity })), /انتقال کلی/);
});
