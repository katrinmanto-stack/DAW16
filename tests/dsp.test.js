const test = require('node:test'), assert = require('node:assert/strict');
const { loadWorker, music, refTruePeakDb, stdTruePeakDb, samplePeakDb } = require('./helpers');
const W = loadWorker(['measureLoudness', 'peakEnv', 'masterRender', 'limiter', 'multiband', 'tameHarsh', 'exciteChannel', 'encodeWav']);
const base = { eqLow: 0, eqLowMid: 0, eqPres: 0, eqAir: 0, bright: 0, harsh: 0, denoise: 0, declip: false, ceiling: -1, release: 100, comp: 0.5, sat: 0.15, satType: 'soft', width: 1.05 };

test('LUFS: 1 kHz stereo sine at -23 dBFS reads -23 LUFS (BS.1770 calibration)', () => {
  const fs = 48000, N = fs * 6, L = new Float32Array(N), R = new Float32Array(N), a = Math.pow(10, -23 / 20);
  for (let n = 0; n < N; n++) L[n] = R[n] = a * Math.sin(2 * Math.PI * 1000 * n / fs);
  const m = W.measureLoudness(L, R, fs);
  assert.ok(Math.abs(m.integrated - (-23)) < 0.15, 'integrated ' + m.integrated);
});
test('LUFS: silence is reported as -70 (gated)', () => {
  const z = new Float32Array(44100 * 5); assert.equal(W.measureLoudness(z, z, 44100).integrated, -70);
});
test('true peak: fs/4 sine at 45 degrees has sample peak 0.64 but true peak 0.9', () => {
  const N = 4096, L = new Float32Array(N), R = new Float32Array(N);
  for (let n = 0; n < N; n++) { const f = Math.min(1, n / 512, (N - 1 - n) / 512); L[n] = R[n] = f * 0.9 * Math.sin(Math.PI / 2 * n + Math.PI / 4); } // ورودی/خروج نرم، تا لبه‌ها پیک کاذب نسازند
  const tp = W.peakEnv(L, R, true, null), sp = W.peakEnv(L, R, false, null);
  assert.ok(sp < 0.7, 'sample peak ' + sp);
  assert.ok(Math.abs(20 * Math.log10(tp / 0.9)) < 0.15, 'true peak ' + tp);
});
test('limiter: no sample exceeds the ceiling', () => {
  const [L, R] = music(44100, 4, 3, 0.3, 2.5);
  W.limiter(L, R, 44100, -1, 80, true);
  assert.ok(samplePeakDb(L, R) <= -1 + 1e-4, String(samplePeakDb(L, R)));
});
for (const [target, seed, hat, lp] of [[-9, 3, 0.2, 0], [-9, 7, 0.6, 0], [-12, 5, 0.3, 0], [-11, 13, 0.5, 18000]]) {
  test(`masterRender target ${target} LUFS (hat ${hat}, lp ${lp || 'none'}): loudness reached and true peak controlled`, () => {
    const fs = 44100, [l, r] = music(fs, 8, seed, hat, 0.85, lp);
    const o = W.masterRender(l, r, fs, Object.assign({}, base, { target }));
    assert.ok(Math.abs(o.lufs - target) < 0.3, `lufs ${o.lufs} target ${target}`);
    assert.ok(samplePeakDb(o.L, o.R) <= -1 + 1e-4, 'sample peak');
    const std = stdTruePeakDb(o.L, o.R), mid = refTruePeakDb(o.L, o.R, 24, 9), ideal = refTruePeakDb(o.L, o.R, 64, 9);
    assert.ok(std <= -1 + 0.05, 'standard 4x meter (libebur128-style): ' + std.toFixed(3) + ' dBTP');   // مترهای استاندارد
    assert.ok(mid <= -1 + 0.2, 'scipy-like 8x reference: ' + mid.toFixed(3) + ' dBTP');                   // بازسازی دقیق‌تر
    assert.ok(ideal <= -1 + 1.0, 'near-ideal reconstruction: ' + ideal.toFixed(3) + ' dBTP');             // حد بدترین حالت؛ نسخه‌ی قبل تا ۱٫۲ می‌رسید
  });
}
test('masterRender: unreachable loudness target stops early, reports the real loudness and still respects the ceiling', () => {
  const fs = 44100, [l, r] = music(fs, 6, 7, 0.6, 0.85);
  const o = W.masterRender(l, r, fs, Object.assign({}, base, { target: -5 }));
  assert.ok(o.lufs < -5.5 && o.lufs > -10, 'lufs ' + o.lufs);
  assert.ok(stdTruePeakDb(o.L, o.R) <= -1 + 0.05);
});
test('masterRender does not modify its input arrays', () => {
  const [l, r] = music(44100, 3, 9, 0.3, 0.8), l0 = new Float32Array(l), r0 = new Float32Array(r);
  W.masterRender(l, r, 44100, Object.assign({}, base, { target: -10, harsh: 0.4 }));
  assert.deepEqual(l, l0); assert.deepEqual(r, r0);
});

// حالت بلوکی: خروجی نباید به اندازه‌ی بلوک وابسته باشد (حالت فیلترها و کمپرسورها بین بلوک‌ها باید حفظ شود)
const withBlk = (n) => loadWorker(['multiband', 'tameHarsh', 'exciteChannel'], (s) => { assert.match(s, /const BLK = 1 << 16;/); return s.replace('const BLK = 1 << 16;', 'const BLK = ' + n + ';'); });
const A = withBlk(4096), B = withBlk(1 << 20);
test('streaming multiband: identical output for 4096-sample and whole-file blocks', () => {
  const [l, r] = music(44100, 3, 4, 0.3, 0.8), l1 = new Float32Array(l), r1 = new Float32Array(r), l2 = new Float32Array(l), r2 = new Float32Array(r);
  A.multiband(l1, r1, 44100, 0.8); B.multiband(l2, r2, 44100, 0.8);
  assert.ok(Buffer.from(l1.buffer).equals(Buffer.from(l2.buffer)) && Buffer.from(r1.buffer).equals(Buffer.from(r2.buffer)));
  assert.notDeepEqual(l1, l, 'multiband must actually change the signal');
});
test('streaming tameHarsh: identical output for different block sizes', () => {
  const [l, r] = music(44100, 3, 6, 0.5, 0.8), l1 = new Float32Array(l), r1 = new Float32Array(r), l2 = new Float32Array(l), r2 = new Float32Array(r);
  A.tameHarsh(l1, r1, 44100, 0.7); B.tameHarsh(l2, r2, 44100, 0.7);
  assert.ok(Buffer.from(l1.buffer).equals(Buffer.from(l2.buffer)) && Buffer.from(r1.buffer).equals(Buffer.from(r2.buffer)));
});
test('streaming exciter: identical output for different block sizes', () => {
  const [l] = music(44100, 3, 8, 0.5, 0.8);
  assert.ok(Buffer.from(A.exciteChannel(l, 44100, 13000, 20000).buffer).equals(Buffer.from(B.exciteChannel(l, 44100, 13000, 20000).buffer)));
});
test('encodeWav: valid RIFF header for 16 and 24 bit', () => {
  const [l, r] = music(44100, 1, 2, 0.2, 0.5);
  for (const bits of [16, 24]) {
    const b = Buffer.from(W.encodeWav(l, r, 44100, bits, bits === 16));
    assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.readUInt16LE(34), bits); assert.equal(b.readUInt32LE(40), b.length - 44);
  }
});


test('audio input validation rejects mismatched channels, invalid sample rates and non-finite samples', () => {
  const V = loadWorker(['validateAudioInput']);
  assert.equal(V.validateAudioInput(new Float32Array(16), new Float32Array(16), 48000), 16);
  assert.throws(() => V.validateAudioInput(new Float32Array(16), new Float32Array(15), 48000), /طول کانال/);
  assert.throws(() => V.validateAudioInput(new Float32Array(16), new Float32Array(16), 0), /نرخ نمونه/);
  const bad = new Float32Array(16); bad[7] = NaN;
  assert.throws(() => V.validateAudioInput(bad, new Float32Array(16), 44100), /نمونه غیرمعتبر/);
});

test('WAV encoder rejects unsupported bit depth and non-finite audio instead of silently writing zeros', () => {
  const L = new Float32Array(16), R = new Float32Array(16);
  assert.throws(() => W.encodeWav(L, R, 44100, 32, false), /۱۶ یا ۲۴/);
  L[3] = Infinity;
  assert.throws(() => W.encodeWav(L, R, 44100, 24, false), /نمونه غیرمعتبر/);
});
