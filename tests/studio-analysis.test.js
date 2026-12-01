const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../workers/studio-worker.js'), 'utf8');
const ctx = { Math, Number, Float32Array, Float64Array, Array, Object, Error, Map, Set, String, isFinite, self: { postMessage() {} } };
vm.createContext(ctx);
vm.runInContext(src + '\n;globalThis.__X={analyzePitch,decimate,estimateBpm};', ctx);
const W = ctx.__X;
function sine(fs, seconds, hz, level = 0.2) {
  const n = Math.floor(fs * seconds), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = R[i] = level * Math.sin(2 * Math.PI * hz * i / fs);
  return [L, R];
}

test('vocal pitch detects a sustained A4 at normal level', () => {
  const [L, R] = sine(48000, 2.5, 440, 0.2);
  const p = W.analyzePitch(L, R, 48000, () => {});
  assert.ok(p.frames > 50, `frames ${p.frames}`);
  assert.ok(Math.abs(p.low - 69) <= 1, `low MIDI ${p.low}`);
  assert.ok(Math.abs(p.high - 69) <= 1, `high MIDI ${p.high}`);
});

test('vocal pitch remains detectable on a quiet -48 dBFS tone', () => {
  const [L, R] = sine(44100, 2.5, 220, Math.pow(10, -48 / 20));
  const p = W.analyzePitch(L, R, 44100, () => {});
  assert.ok(p.frames > 20, `frames ${p.frames}`);
  assert.ok(Math.abs(p.low - 57) <= 1, `low MIDI ${p.low}`);
  assert.ok(Math.abs(p.high - 57) <= 1, `high MIDI ${p.high}`);
});

test('vocal analysis rejects mismatched stereo channel lengths', () => {
  assert.throws(() => W.analyzePitch(new Float32Array(1000), new Float32Array(999), 44100, () => {}), /کانال‌های صوتی/);
});

test('decimator suppresses a tone above the post-decimation Nyquist band', () => {
  const [L] = sine(48000, 1, 8000, 0.5);
  const y = W.decimate(L, 48000, 11025);
  let rms = 0; for (const v of y.x) rms += v * v; rms = Math.sqrt(rms / y.x.length);
  assert.ok(rms < 0.01, `aliased RMS ${rms}`);
});

test('BPM estimator returns unknown for clips too short to support a stable tempo estimate', () => {
  const [L, R] = sine(44100, 0.5, 220, 0.2);
  const r = W.estimateBpm(L, R, 44100);
  assert.equal(r.bpm, null); assert.equal(r.confidence, 0);
});

test('BPM estimator returns finite confidence for a rhythmic pulse train', () => {
  const fs = 44100, seconds = 12, n = fs * seconds, L = new Float32Array(n), R = new Float32Array(n);
  for (let beat = 0; beat < seconds; beat += 0.5) {
    const start = Math.floor(beat * fs);
    for (let j = 0; j < Math.min(1200, n - start); j++) {
      const v = 0.8 * Math.exp(-j / 180) * Math.sin(2 * Math.PI * 90 * j / fs);
      L[start + j] += v; R[start + j] += v;
    }
  }
  const r = W.estimateBpm(L, R, fs);
  assert.equal(r.bpm, 120); assert.ok(Number.isFinite(r.confidence) && r.confidence >= 0 && r.confidence <= 1);
});
