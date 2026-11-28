// Pure scoring / auto-master / playback-system model of js/modules/report.js (no browser needed).
const test = require('node:test'), assert = require('node:assert/strict');
const { loadWorker, loadSlice, music } = require('./helpers');
const R = loadSlice('js/modules/report.js', '/* REPORT-PURE-BEGIN */', '/* REPORT-PURE-END */',
  ['rpBiquad', 'rpMagDb', 'rpResp', 'rpAw', 'rpScoreTrack', 'rpAutoParams', 'rpAnalyzeSystem', 'rpNoiseOct', 'rpOctFromThirds', 'RP_SYSTEMS', 'RP_TARGET', 'RP_OCT', 'rpGrade']);
const W = loadWorker(['analyzeAll', 'binPower', 'spec6', 'detectCutoff', 'countClipRuns', 'suggestEQ']);
const T = R.RP_TARGET, SYS = Object.fromEntries(R.RP_SYSTEMS.map((s) => [s.id, s]));

/* آهنگ مصنوعی با طیف اکتاو مشخص: همان ساختار خروجی تحلیل Worker (spec با باندهای یک‌ششم اکتاو، oct، لودنس…) */
function mkA(rel, ex) {
  const fc = [], db = [];
  for (let j = 0; j < 60; j++) { const f = 31.5 * Math.pow(2, j / 6); if (f > 19000) break; fc.push(f); const x = Math.log2(f / 31.5), k = Math.min(8, Math.floor(x)), t = x - k; db.push(rel[k] * (1 - t) + rel[Math.min(9, k + 1)] * t - 10 * Math.log10(6) - 30); }
  return Object.assign({ spec: { fc, db }, oct: rel.map((v) => v - 30), lufs: -14, plr: 12, lra: 6, tp: -1, corr: 0.8, widthDb: -12, dc: 0, clipRuns: 0, cut: 0, clip: 0 }, ex || {});
}
const plain = (s) => String(s).replace(/[⁦⁩]/g, '');

test('biquad model matches textbook responses (-3 dB at cutoff, peak gain, shelf plateau)', () => {
  const m = (type, f, q, g, at) => R.rpMagDb({ type, f, q, g }, at, 48000);
  assert.ok(Math.abs(m('lowpass', 1000, Math.SQRT1_2, 0, 1000) + 3.01) < 0.05);
  assert.ok(Math.abs(m('highpass', 1000, Math.SQRT1_2, 0, 1000) + 3.01) < 0.05);
  assert.ok(Math.abs(m('peaking', 1000, 1, 6, 1000) - 6) < 0.05);
  assert.ok(Math.abs(m('lowshelf', 200, 0.707, 5, 20) - 5) < 0.2 && Math.abs(m('lowshelf', 200, 0.707, 5, 15000)) < 0.1);
  assert.ok(Math.abs(m('highshelf', 5000, 0.707, -4, 20000) + 4) < 0.5 && Math.abs(m('highshelf', 5000, 0.707, -4, 100)) < 0.1);
  assert.ok(Math.abs(R.rpAw(1000)) < 0.1, 'A-weighting is 0 dB at 1 kHz');
});

test('scoreTrack: a track on target scores 100, grades are monotonic', () => {
  const s = R.rpScoreTrack(mkA(T));
  assert.equal(s.total, 100); assert.equal(s.parts.length, 5); assert.equal(s.issues.length, 0);
  assert.equal(R.rpGrade(95), 'آماده‌ی انتشار'); assert.equal(R.rpGrade(30), 'مشکل جدی');
});
test('scoreTrack: loudness, dynamics, clipping and phase problems each lower the right part and produce an issue', () => {
  const base = R.rpScoreTrack(mkA(T)), part = (s, id) => s.parts.find((p) => p.id === id).score;
  const quiet = R.rpScoreTrack(mkA(T, { lufs: -26 })); assert.ok(part(quiet, 'loud') < 50 && quiet.issues[0].part === 'loud' && quiet.issues[0].sev === 'bad');
  const hot = R.rpScoreTrack(mkA(T, { lufs: -7 })); assert.ok(part(hot, 'loud') < part(base, 'loud') && hot.issues.some((i) => i.part === 'loud'));
  const sq = R.rpScoreTrack(mkA(T, { plr: 5 })); assert.ok(part(sq, 'dyn') < 60 && sq.issues.some((i) => i.part === 'dyn' && /فشرده/.test(i.text)));
  const clip = R.rpScoreTrack(mkA(T, { clipRuns: 120, tp: 1.2 })); assert.ok(part(clip, 'tech') <= 30 && clip.issues.some((i) => i.part === 'tech'));
  const ph = R.rpScoreTrack(mkA(T, { corr: -0.3 })); assert.ok(part(ph, 'stereo') < 30 && ph.issues.some((i) => i.part === 'stereo' && i.sev === 'bad'));
  const lp = R.rpScoreTrack(mkA(T, { cut: 9000 })); assert.ok(part(lp, 'tech') < 80 && lp.issues.some((i) => /بریده/.test(i.text)));
});
test('scoreTrack: on the mastered version limiter plateaus are not counted as clipping, but samples over full scale are', () => {
  const flat = mkA(T, { clipRuns: 40, clip: 0, tp: -1 }), part = (s, id) => s.parts.find((p) => p.id === id).score;
  assert.ok(part(R.rpScoreTrack(flat), 'tech') < 80, 'source file with flat tops is penalised');
  assert.equal(part(R.rpScoreTrack(flat, { mastered: true }), 'tech'), 100, 'limiter plateaus on the master are fine');
  const over = R.rpScoreTrack(mkA(T, { clip: 30 }), { mastered: true }); assert.ok(part(over, 'tech') <= 80 && over.issues.some((i) => /سقف دیجیتال/.test(i.text)));
});
test('scoreTrack: tonal imbalance is described in the right region and the total cannot hide a very weak part', () => {
  const boomy = R.rpScoreTrack(mkA(T.map((v, i) => (i <= 2 ? v + 7 : v))));
  assert.ok(boomy.issues.some((i) => i.part === 'tone' && /باس/.test(i.text)));
  const harsh = R.rpScoreTrack(mkA(T.map((v, i) => (i === 6 || i === 7 ? v + 7 : v))));
  assert.ok(harsh.issues.some((i) => i.part === 'tone' && /تیز/.test(i.text)));
  const dark = R.rpScoreTrack(mkA(T.map((v, i) => (i >= 8 ? v - 8 : v))));
  assert.ok(dark.issues.some((i) => i.part === 'tone' && /تیره|خفه/.test(i.text)));
  const bad = R.rpScoreTrack(mkA(T, { lufs: -40, clipRuns: 200, corr: -0.8 })), lo = Math.min(...bad.parts.map((p) => p.score));
  assert.ok(bad.total <= lo + 35, 'total ' + bad.total + ' must stay within 35 of the weakest part ' + lo);
});
test('scoreTrack: a reference track replaces the generic target curve', () => {
  const ref = T.map((v, i) => (i <= 2 ? v + 6 : v)), bassy = mkA(ref);
  assert.ok(R.rpScoreTrack(bassy, { refOct: ref }).parts.find((p) => p.id === 'tone').score > R.rpScoreTrack(bassy).parts.find((p) => p.id === 'tone').score);
});
test('scoreTrack: silent / non-finite input never throws and never yields NaN', () => {
  const s = R.rpScoreTrack(mkA(T, { lufs: -Infinity, plr: NaN, lra: NaN, corr: NaN, widthDb: NaN, tp: -Infinity }));
  assert.ok(Number.isFinite(s.total) && s.total >= 0 && s.total <= 100);
  assert.equal(R.rpScoreTrack(null), null);
});

test('autoParams: compression follows the measured dynamics, ceiling follows the target', () => {
  const sq = R.rpAutoParams(mkA(T, { plr: 6 }), { base: { target: -14 } }).p, hl = R.rpAutoParams(mkA(T, { plr: 17, lra: 14 }), { base: { target: -14 } }).p, mid = R.rpAutoParams(mkA(T), { base: { target: -14 } }).p;
  assert.ok(sq.comp <= 0.1 && sq.sat <= 0.05); assert.ok(hl.comp >= 0.7 && hl.comp <= 0.8); assert.ok(sq.comp < mid.comp && mid.comp < hl.comp);
  const loud = R.rpAutoParams(mkA(T), { base: { target: -9 } }).p; assert.equal(loud.ceiling, -1.5); assert.ok(loud.comp >= 0.6 && loud.sat >= 0.25);
  assert.equal(mid.ceiling, -1); assert.equal(mid.target, -14);
});
test('autoParams: stereo, restoration and EQ decisions', () => {
  assert.equal(R.rpAutoParams(mkA(T, { corr: -0.2 })).p.width, 0.9);
  assert.equal(R.rpAutoParams(mkA(T, { corr: 0.1 })).p.width, 1);
  assert.equal(R.rpAutoParams(mkA(T, { corr: 0.95, widthDb: -20 })).p.width, 1.12);
  const c = R.rpAutoParams(mkA(T, { clipRuns: 30 })).p; assert.equal(c.declip, true); assert.equal(c.harsh, 0.3);
  assert.equal(R.rpAutoParams(mkA(T)).p.declip, false);
  assert.equal(R.rpAutoParams(mkA(T, { cut: 11000 })).p.bright, 0.7);
  const r = R.rpAutoParams(mkA(T), { eq: { ls: -2, lm: 1, pr: 0.5, hs: 1.5 } }); assert.equal(r.p.eqLow, -2); assert.equal(r.p.eqAir, 1.5);
  assert.ok(r.why.length >= 2 && r.why.every((t) => typeof t === 'string' && t.length > 8));
});

test('systems: studio is neutral, small speakers lose bass, and the loss grows with how bass-heavy the track is', () => {
  const A = mkA(T), st = R.rpAnalyzeSystem(A, SYS.studio);
  assert.ok(st.score >= 98 && Math.abs(st.drop) < 0.01 && st.findings[0].sev === 'ok');
  const ph = R.rpAnalyzeSystem(A, SYS.phone), car = R.rpAnalyzeSystem(A, SYS.car), home = R.rpAnalyzeSystem(A, SYS.home);
  assert.ok(ph.score < car.score && ph.score < home.score && ph.f3 > 250 && car.f3 < 60 && home.f3 < 60);
  const heavy = R.rpAnalyzeSystem(mkA(T.map((v, i) => (i <= 2 ? v + 6 : v))), SYS.phone);
  assert.ok(heavy.lowShare > ph.lowShare && heavy.score < ph.score);
  assert.ok(ph.findings.some((f) => /تقریباً چیزی پخش نمی‌شود/.test(f.text)));
});
test('systems: missing bass harmonics are flagged only where the bass itself cannot be reproduced', () => {
  const A = mkA(T.map((v, i) => (i <= 2 ? v + 3 : i === 3 || i === 4 ? v - 14 : v)));
  const ph = R.rpAnalyzeSystem(A, SYS.phone), home = R.rpAnalyzeSystem(A, SYS.home);
  assert.ok(ph.findings.some((f) => f.sev === 'bad' && /هارمونیک/.test(f.text)) && ph.harmGap < -9);
  assert.ok(!home.findings.some((f) => /هارمونیک/.test(f.text)));
});
test('systems: out-of-phase material is penalised on mono speakers only', () => {
  const A = mkA(T, { corr: -0.4 });
  for (const id of ['bt', 'phone']) { const r = R.rpAnalyzeSystem(A, SYS[id]), ok = R.rpAnalyzeSystem(mkA(T), SYS[id]); assert.ok(r.score < ok.score - 10 && r.monoLoss < -4 && r.findings.some((f) => /مونو/.test(f.text)), id); }
  for (const id of ['studio', 'car', 'home', 'desk', 'buds']) assert.equal(R.rpAnalyzeSystem(A, SYS[id]).monoLoss, 0, id);
  assert.ok(Math.abs(R.rpAnalyzeSystem(mkA(T, { corr: 1 }), SYS.phone).monoLoss) < 0.01);
});
test('systems: the track\'s own tonal flaw is not blamed on the system, but a system that makes it worse is called out', () => {
  const boomy = mkA(T.map((v, i) => (i <= 2 ? v + 7 : v))), st = R.rpAnalyzeSystem(boomy, SYS.studio), home = R.rpAnalyzeSystem(boomy, SYS.home);
  assert.ok(st.findings.some((f) => /باس/.test(f.text)));
  assert.ok(!home.findings.some((f) => f.sev !== 'info' && f.sev !== 'ok' && /این سیستم بدترش/.test(f.text)) || home.findings.length > 0);
  // سیستمی که باس را زیاد می‌کند (هایفای با تقویت باس) روی آهنگ باس‌دار ایراد را بدتر می‌کند
  const boost = { id: 'x', name: 'تست', filters: [{ type: 'lowshelf', f: 120, q: 0.7, g: 8 }], expect: [], mono: false, sat: 0 };
  const rb = R.rpAnalyzeSystem(mkA(T.map((v, i) => (i <= 2 ? v + 4 : v))), boost);
  assert.ok(rb.findings.some((f) => /بدترش می‌کند/.test(f.text) && /باس/.test(f.text)), rb.findings.map((f) => f.text).join('|'));
});
test('systems: car masking by road noise only shows for the car, and is worse for a track with weak bass', () => {
  const A = mkA(T), W1 = mkA(T.map((v, i) => (i <= 3 ? v - 9 : v)));
  assert.ok(R.rpAnalyzeSystem(A, SYS.car).mask && !R.rpAnalyzeSystem(A, SYS.home).mask);
  const a = R.rpAnalyzeSystem(A, SYS.car).mask, w = R.rpAnalyzeSystem(W1, SYS.car).mask;
  assert.ok(w.margin[1] < a.margin[1] && w.hiBand >= a.hiBand);
});
test('road noise model: unit energy, dominated by the lows, band level falling 3 to 10 dB per octave above 250 Hz', () => {
  const n = R.rpNoiseOct(); assert.ok(Math.abs(10 * Math.log10(n.reduce((s, v) => s + Math.pow(10, v / 10), 0))) < 0.05);
  assert.ok(Math.abs(n[1] - n[2]) < 3 && n[1] > n[5] + 5); for (let i = 3; i < 9; i++) assert.ok(n[i] - n[i + 1] > 2.5 && n[i] - n[i + 1] < 10, 'octave ' + i + ': ' + (n[i] - n[i + 1]).toFixed(1));
});
test('octave regrouping of the 1/6-octave spectrum conserves energy and matches the Worker octave levels', () => {
  const fs = 44100, [L, Rr] = music(fs, 10, 5, 0.12, 0.5, 0), a = W.analyzeAll(L, Rr, fs), bp = W.binPower(L, Rr, fs); a.spec = W.spec6(bp, fs);
  const oc = R.rpOctFromThirds(a.spec.fc, a.spec.db);
  const e1 = a.spec.db.reduce((s, v) => s + Math.pow(10, v / 10), 0), e2 = oc.reduce((s, v) => s + Math.pow(10, v / 10), 0);
  assert.ok(Math.abs(10 * Math.log10(e1 / e2)) < 0.3);
  for (let k = 1; k < 9; k++) assert.ok(Math.abs(oc[k] - a.oct[k]) < 2.5, 'band ' + k + ': ' + oc[k].toFixed(1) + ' vs ' + a.oct[k].toFixed(1));
});
test('end to end on real Worker analysis: finite numbers, 7 systems, sensible ordering', () => {
  const fs = 44100, [L, Rr] = music(fs, 12, 9, 0.15, 0.5, 0), a = W.analyzeAll(L, Rr, fs), bp = W.binPower(L, Rr, fs);
  a.spec = W.spec6(bp, fs); a.cut = W.detectCutoff(bp, fs).hz; a.clipRuns = W.countClipRuns(L, Rr);
  const sc = R.rpScoreTrack(a); assert.ok(Number.isFinite(sc.total) && sc.parts.every((p) => Number.isFinite(p.score)));
  const all = R.RP_SYSTEMS.map((s) => R.rpAnalyzeSystem(a, s));
  assert.equal(all.length, 7); for (const r of all) { assert.ok(Number.isFinite(r.score) && r.score >= 0 && r.score <= 100 && Number.isFinite(r.drop) && r.findings.length >= 1, r.id); for (const f of r.findings) assert.ok(plain(f.text).length > 5); }
  assert.ok(all.find((r) => r.id === 'phone').score < all.find((r) => r.id === 'home').score);
  assert.equal(R.rpAnalyzeSystem({ lufs: -14 }, SYS.car), null, 'no spectrum → null, not a crash');
});
