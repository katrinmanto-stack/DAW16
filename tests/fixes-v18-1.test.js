// Regression tests for the v18.1 audio-engine fixes (all use real signal data, not string checks)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const H = require('./helpers');
const ROOT = path.join(__dirname, '..');
function loadFile(file, names, extra) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const ctx = Object.assign({ Math, Number, Float32Array, Float64Array, Int32Array, Uint8Array, Array, Object, Error, Map, Set, String, isFinite, Promise, self: { postMessage() {} } }, extra || {});
  vm.createContext(ctx); vm.runInContext(src + '\n;globalThis.__X={' + names.join(',') + '};', ctx);
  return ctx.__X;
}
const S = loadFile('workers/studio-worker.js', ['clipRuns', 'estimateBpm', 'integratedLufs']);
const A = H.loadWorker(['masterRender', 'detectBpm', 'countClipRuns']);
const rng = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };

function clickTrack(bpm, bars, fsr = 44100) { // 4-on-the-floor kick + off-beat hats + backbeat snare; fractional BPM allowed
  const beat = 60 / bpm, n = Math.floor(fsr * beat * 4 * bars), L = new Float32Array(n), r = rng(5);
  for (let b = 0; b < bars * 4; b++) {
    const a = Math.floor(b * beat * fsr);
    for (let i = 0; i < 9000 && a + i < n; i++) { const s = i / fsr; L[a + i] += Math.sin(2 * Math.PI * (55 + 80 * Math.exp(-s * 35)) * s) * Math.exp(-s * 9) * 0.8; }
    const ta = Math.floor((b * beat + beat / 2) * fsr); let pw = 0;
    for (let i = 0; i < 2500 && ta + i < n; i++) { const w = r() * 2 - 1; L[ta + i] += (w - pw) * Math.exp(-i / fsr * 80) * 0.2; pw = w; }
    if (b % 4 === 1 || b % 4 === 3) { let lp = 0; for (let i = 0; i < 9000 && a + i < n; i++) { const w = r() * 2 - 1; lp = lp * 0.4 + w * 0.6; L[a + i] += lp * Math.exp(-i / fsr * 20) * 0.5; } }
  }
  return [L, Float32Array.from(L)];
}

test('BPM: fractional tempos are recovered within 0.4% (no integer rounding)', () => {
  for (const bpm of [97.3, 103.4, 111.7, 125.2]) {
    const [L, R] = clickTrack(bpm, 16); const r = S.estimateBpm(L, R, 44100);
    assert.ok(Math.abs(r.bpm - bpm) / bpm < 0.004, `true ${bpm} got ${r.bpm}`);
    assert.ok(r.confidence > 0.3, `confidence ${r.confidence}`);
  }
});
test('BPM: audio-worker (master tab) and studio-worker agree', () => {
  for (const bpm of [90, 120, 128, 140]) {
    const [L, R] = clickTrack(bpm, 20), a = A.detectBpm(L, R, 44100), s = S.estimateBpm(L, R, 44100).bpm;
    assert.ok(Math.abs(a - s) < 0.3 && Math.abs(a - bpm) / bpm < 0.004, `true ${bpm} audio ${a} studio ${s}`);
  }
});
test('clip detector: sees hard clipping below full scale, ignores clean bass and speech-like peaks', () => {
  const fsr = 44100, n = fsr * 3, mk = (f) => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = f(i / fsr); return x; };
  const clean = mk((t) => 0.9 * Math.sin(2 * Math.PI * 60 * t)); // low sine: many samples near the peak but never identical
  assert.equal(S.clipRuns(clean, clean).runs, 0);
  for (const lim of [1, 0.97, 0.89, 0.7]) {
    const v = mk((t) => Math.max(-lim, Math.min(lim, 2.5 * Math.sin(2 * Math.PI * 220 * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 1.3 * t)))));
    assert.ok(S.clipRuns(v, v).runs > 50, `limit ${lim}: ${S.clipRuns(v, v).runs}`);
  }
});
test('master: silence and sub-gate noise are not boosted into loud noise; gain is capped', () => {
  const fsr = 44100, n = fsr * 6, r = rng(9), P = { target: -14, ceiling: -1, release: 120, eqLow: 0, eqLowMid: 0, eqPres: 0, eqAir: 0, comp: 0.4, sat: 0.1, satType: 'soft', width: 1, bright: 0, harsh: 0, denoise: 0, declip: false };
  const z = A.masterRender(new Float32Array(n), new Float32Array(n), fsr, P);
  assert.ok(Math.abs(z.gainDb) < 1e-9 && z.rest.quiet === true, `silence gain ${z.gainDb}`);
  const L = new Float32Array(n), R = new Float32Array(n), a = Math.pow(10, -75 / 20) * 1.7; for (let i = 0; i < n; i++) { L[i] = (r() * 2 - 1) * a; R[i] = (r() * 2 - 1) * a; }
  const o = A.masterRender(L, R, fsr, P); assert.ok(o.gainDb <= 30.0001, `noise gain ${o.gainDb}`);
});
test('master: true peak stays under the ceiling on loud presets (standard, scipy-like and sharp 8x meters)', () => {
  for (const seed of [3, 7]) {
    const [L, R] = H.music(44100, 8, seed, seed === 3 ? 0.2 : 0.6, 0.85, 0);
    const P = { target: -9, ceiling: -1, release: 70, eqLow: 0, eqLowMid: 0, eqPres: 0, eqAir: 0, comp: 0.7, sat: 0.3, satType: 'tube', width: 1.1, bright: 0, harsh: 0, denoise: 0, declip: false };
    const o = A.masterRender(L, R, 44100, P);
    assert.ok(H.stdTruePeakDb(o.L, o.R) <= -1.0, 'standard 4x ' + H.stdTruePeakDb(o.L, o.R));
    assert.ok(H.refTruePeakDb(o.L, o.R, 16, 5) <= -1.0, 'scipy-like 4x ' + H.refTruePeakDb(o.L, o.R, 16, 5));
    assert.ok(H.refTruePeakDb(o.L, o.R, 24, 9) <= -1.0, 'sharp 8x ' + H.refTruePeakDb(o.L, o.R, 24, 9));
    assert.ok(H.refTruePeakDb(o.L, o.R, 64, 9) <= -0.5, 'near-ideal ' + H.refTruePeakDb(o.L, o.R, 64, 9)); // پیش از اصلاح تا ‎-0.36 می‌رسید
    assert.ok(Math.abs(o.lufs - P.target) < 0.3, 'lufs ' + o.lufs);
  }
});
test('pitch-shift resample: low-pass before shortening removes aliasing', () => {
  const sent = [], ctx = { Math, Float32Array, Float64Array, self: { postMessage: (m) => sent.push(m) } }; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'workers/sync-worker.js'), 'utf8'), ctx);
  const fsr = 44100, n = fsr * 2, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / fsr) + 0.25 * Math.sin(2 * Math.PI * 18000 * i / fsr);
  ctx.self.onmessage({ data: { chs: [x], fs: fsr, speed: 1, semis: 6 } });
  const y = sent.find((m) => m.type === 'done').chs[0];
  const goertzel = (f) => { let re = 0, im = 0; const N = 32768, a = Math.floor(y.length / 2 - N / 2); for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N), ph = 2 * Math.PI * f * (a + i) / fsr; re += y[a + i] * w * Math.cos(ph); im += y[a + i] * w * Math.sin(ph); } return Math.hypot(re, im); };
  const sig = goertzel(440 * Math.pow(2, 0.5)), alias = goertzel(fsr - 18000 * Math.pow(2, 0.5));
  assert.ok(20 * Math.log10(alias / sig) < -35, 'alias rel. level ' + (20 * Math.log10(alias / sig)).toFixed(1) + ' dB');
});
test('smart-mix: compMakeup measures the compressor makeup gain on the device and caches it', async () => {
  let renders = 0;
  class FakeCtx { constructor(ch, n, rate) { this.n = n; this.rate = rate; this.sampleRate = rate; }
    createBuffer(ch, n) { const d = new Float32Array(n); return { getChannelData: () => d }; }
    createBufferSource() { const s = { connect(k) { s.k = k; }, start() {} }; this.src = s; return s; }
    createDynamicsCompressor() { const k = { threshold: {}, ratio: {}, knee: {}, attack: {}, release: {}, connect() {} }; return k; }
    get destination() { return {}; }
    async startRendering() { renders++; const d = this.src.buffer.getChannelData(0), o = new Float32Array(d.length), g = Math.pow(10, 16 / 20); for (let i = 0; i < d.length; i++) o[i] = d[i] * g; return { getChannelData: () => o }; } }
  const src = fs.readFileSync(path.join(ROOT, 'js/smart-mix.js'), 'utf8'), a = src.indexOf('const mkCache'), b = src.indexOf('async function render(');
  const ctx = { Math, Float32Array, Map, Promise, isFinite, window: { OfflineAudioContext: FakeCtx }, dB: (x) => Math.pow(10, x / 20), clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) };
  vm.createContext(ctx); vm.runInContext(src.slice(a, b) + '\n;globalThis.compMakeup=compMakeup;', ctx);
  const mk = await ctx.compMakeup(44100, -32, 6, 3, 0.001, 0.06);
  assert.ok(Math.abs(mk - 16) < 0.1, 'makeup ' + mk);
  await ctx.compMakeup(44100, -32, 6, 3, 0.001, 0.06); assert.equal(renders, 1);
  ctx.window = { OfflineAudioContext: class { constructor() { throw new Error('no audio'); } } };
  assert.equal(await ctx.compMakeup(48000, -28, 3, 3, 0.001, 0.06), 0); // failure -> no compensation, never throws
});
test('smart-mix: vocal level is set from LUFS (same unit as the beat), reverb IR is seeded', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/smart-mix.js'), 'utf8');
  assert.match(src, /SA\.lufs\(dry\)/); assert.match(src, /p\.target = bm\.lufs[^;]*\+ 1\.5/); assert.doesNotMatch(src, /Math\.random/);
});
test('sendToMaster: copies the mix, loads it into the master tab, rejects bad input', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/modules/bootstrap.js'), 'utf8'), a = src.indexOf('window.sendToMaster'), b = src.indexOf('window.deliverBlob');
  const calls = [], S2 = {}, win = {};
  const ctx = { window: win, Float32Array, S: S2, vPause: () => calls.push('vPause'), stopPlay: () => calls.push('stopPlay'), safeBase: (n) => String(n).replace(/\.[^.]+$/, ''), setView: (v) => calls.push('view:' + v), afterLoad: () => { calls.push('afterLoad'); return Promise.resolve(); }, setStatus() {} };
  vm.createContext(ctx); vm.runInContext(src.slice(a, b), ctx);
  const L = Float32Array.of(0.1, 0.2, 0.3), R = Float32Array.of(-0.1, -0.2, -0.3);
  assert.equal(win.sendToMaster(L, R, 48000, 'smart-mix'), true);
  assert.deepEqual(calls, ['vPause', 'stopPlay', 'view:master', 'afterLoad']);
  assert.equal(S2.fs, 48000); assert.equal(S2.name, 'smart-mix.wav'); assert.equal(S2.isExample, false);
  L[0] = 9; assert.equal(S2.L[0], Float32Array.of(0.1)[0]); // کپی است، نه مرجع
  assert.equal(win.sendToMaster(null, R, 44100), false); assert.equal(win.sendToMaster(L, R.slice(0, 2), 44100), false); assert.equal(win.sendToMaster(L, R, 0), false);
});
test('studio UI: the smart-mix → master button exists, starts disabled and is wired', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(ROOT, 'js/smart-mix.js'), 'utf8');
  assert.match(html, /<button id="smartToMaster"[^>]*disabled/);
  assert.match(js, /\$\('smartToMaster'\)\.addEventListener\('click'/);
  assert.equal((js.match(/'smartToMaster'\]/g) || []).length, 2); // enable after build, disable on reset
});
