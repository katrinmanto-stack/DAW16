const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWorker } = require('./helpers');
const W = loadWorker(['vocalAnalyze', 'harmonize', 'scaleShift']);

function tone(freq = 220, fs = 48000, seconds = 1.5) {
  const n = Math.round(fs * seconds), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = R[i] = 0.18 * Math.sin(2 * Math.PI * freq * i / fs);
  return { L, R, fs, an: W.vocalAnalyze(L, fs) };
}
function zeroCrossingHz(x, fs) {
  let c = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] <= 0 && x[i] > 0) c++;
  return c / (x.length / fs);
}

test('Harmony maps scale degrees diatonically in C major', () => {
  assert.equal(W.scaleShift(57, 0, false, 2), 60); // A3 up two scale degrees -> C4
  assert.equal(W.scaleShift(60, 0, false, 2), 64); // C4 -> E4
  assert.equal(W.scaleShift(57, 0, true, 2), 60);  // A3 -> C4 in A minor
});

test('Harmony creates a finite pitched harmony layer at the diatonic target', () => {
  const a = tone();
  const out = W.harmonize(a.L, a.R, a.fs, a.an, {
    key: { tonic: 0, minor: false }, tune: 1, soft: 0, lead: null,
    voices: [{ id: 'thirds', steps: 2, level: -6, pan: 0, delay: 0, detune: 0 }]
  });
  assert.equal(out.L.length, a.L.length);
  assert.equal(out.R.length, a.R.length);
  assert.equal(out.tracks.length, 1);
  assert.ok(out.L.every(Number.isFinite) && out.R.every(Number.isFinite));
  assert.ok(Math.abs(zeroCrossingHz(out.L, a.fs) - 261.63) < 8, 'expected C4-ish harmony');
  assert.ok(Math.max(...out.L.slice(0, 1000)) <= 0.98);
});

test('Harmony omits lead when lead is explicitly null', () => {
  const a = tone();
  const out = W.harmonize(a.L, a.R, a.fs, a.an, {
    key: { tonic: 0, minor: false }, tune: 0, soft: 0, lead: null,
    voices: [{ steps: 2, level: -60, pan: -1, delay: 0, detune: 0 }]
  });
  assert.ok(Math.max(...out.L.slice(0, 1000).map(Math.abs)) < 0.02);
});

test('Harmony rejects missing voices, invalid pan, invalid key and malformed analysis', () => {
  const a = tone();
  const base = { key: { tonic: 0, minor: false }, tune: 0.3, soft: 0.2, lead: null, voices: [{ steps: 2 }] };
  assert.throws(() => W.harmonize(a.L, a.R, a.fs, a.an, { ...base, voices: [] }), /یک تا هشت/);
  assert.throws(() => W.harmonize(a.L, a.R, a.fs, a.an, { ...base, voices: [{ steps: 2, pan: 2 }] }), /خارج از محدوده/);
  assert.throws(() => W.harmonize(a.L, a.R, a.fs, a.an, { ...base, key: { tonic: 12, minor: false } }), /گام انتخاب‌شده/);
  assert.throws(() => W.harmonize(a.L, a.R, a.fs, { ...a.an, marks: null }, base), /تحلیل و علامت‌های دوره/);
});

test('Harmony low-sample-rate soft filter stays finite below the Nyquist frequency', () => {
  const a = tone(220, 8000, 1.5);
  const out = W.harmonize(a.L, a.R, a.fs, a.an, {
    key: { tonic: 0, minor: false }, tune: 0.5, soft: 1, lead: null,
    voices: [{ steps: 2, level: -6, pan: 0, delay: 0, detune: 0 }]
  });
  assert.ok(out.L.every(Number.isFinite) && out.R.every(Number.isFinite));
});

test('Harmony includes the original stereo lead when lead gain is enabled', () => {
  const a = tone();
  const out = W.harmonize(a.L, a.R, a.fs, a.an, {
    key: { tonic: 0, minor: false }, tune: 0, soft: 0, lead: 0,
    voices: [{ steps: 2, level: -60, pan: 0, delay: 0, detune: 0 }]
  });
  let err = 0;
  for (let i = 0; i < a.L.length; i++) err += (out.L[i] - a.L[i]) ** 2;
  assert.ok(Math.sqrt(err / a.L.length) < 0.002, 'lead should remain in the mix');
});
