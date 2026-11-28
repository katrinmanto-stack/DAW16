'use strict';
/* ===== کارنامه‌ی آهنگ، تنظیم خودکار مستر و شبیه‌سازی سیستم‌های پخش =====
   بخش اول (بین دو نشانه) توابع خالص است و بدون مرورگر هم اجرا می‌شود (تست‌ها از همین بخش استفاده می‌کنند).
   بخش دوم رابط کاربری و اتصال به پخش است.
   همه‌ی نمره‌ها و پاسخ سیستم‌ها «مدل تقریبی»‌اند، نه اندازه‌گیری یک دستگاه واقعی. */

/* REPORT-PURE-BEGIN */
const RP_OCT = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const RP_TARGET = [-9, -3, 0, 1, 0.5, 0, -2, -4.5, -7.5, -12];
const rpC = (v, a, b) => Math.max(a, Math.min(b, v));
const rpL = (s) => '⁦' + s + '⁩';
const rpN = (v, d) => (isFinite(v) ? Math.abs(v).toFixed(d === undefined ? 1 : d) : '—');
const rpM = (v, d) => (v < 0 ? '−' : '') + rpN(v, d);
const rpS = (v, d) => (v < 0 ? '−' : v > 0 ? '+' : '') + rpN(v, d);
const rpPw = (db) => Math.pow(10, db / 10);
const rpDbOf = (p) => 10 * Math.log10(p + 1e-14);

/* ---------- ۱) فیلتر بایکوآد RBJ؛ همان فرمول‌هایی که BiquadFilterNode در WebAudio دارد ---------- */
function rpBiquad(type, f, q, gainDb, fs) {
  const w0 = 2 * Math.PI * f / fs, cw = Math.cos(w0), sw = Math.sin(w0), A = Math.pow(10, (gainDb || 0) / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass' || type === 'highpass') {
    const al = sw / (2 * q), hp = type === 'highpass';
    b0 = (hp ? 1 + cw : 1 - cw) / 2; b1 = hp ? -(1 + cw) : 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
  } else if (type === 'peaking') {
    const al = sw / (2 * q);
    b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
  } else { // lowshelf / highshelf با شیب S=1
    const sq = 2 * Math.sqrt(A) * (sw / 2) * Math.SQRT2;
    if (type === 'lowshelf') {
      b0 = A * ((A + 1) - (A - 1) * cw + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - sq);
      a0 = (A + 1) + (A - 1) * cw + sq; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - sq;
    } else {
      b0 = A * ((A + 1) + (A - 1) * cw + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sq);
      a0 = (A + 1) - (A - 1) * cw + sq; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sq;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function rpMagDb(x, f, fs) {
  fs = fs || 48000; const c = rpBiquad(x.type, x.f, x.q, x.g, fs), w = 2 * Math.PI * f / fs;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2, ni = -(c.b1 * s1 + c.b2 * s2), dr = 1 + c.a1 * c1 + c.a2 * c2, di = -(c.a1 * s1 + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di + 1e-30) + 1e-30);
}
function rpResp(list, f, fs) { let s = 0; for (const x of list) s += rpMagDb(x, f, fs); return s; }
/* وزن‌دهی A برای تخمین بلندی ادراکی */
function rpAw(f) {
  const f2 = f * f, ra = (12194 * 12194 * f2 * f2) / ((f2 + 20.6 * 20.6) * Math.sqrt((f2 + 107.7 * 107.7) * (f2 + 737.9 * 737.9)) * (f2 + 12194 * 12194));
  return 20 * Math.log10(ra) + 2;
}

/* ---------- ۲) سیستم‌های پخش (منحنی‌های نمونه‌ی رایج، نه اندازه‌گیری دستگاه شما) ----------
   filters: پاسخ کامل سیستم؛ expect: بخشی از آن که سازنده عمداً می‌دهد (مثل تقویت باس ماشین) و ایراد حساب نمی‌شود. */
const rpF = (type, f, q, g) => ({ type, f, q: q === undefined ? 0.707 : q, g: g || 0 });
const RP_SYSTEMS = [
  { id: 'studio', name: 'مانیتور استودیو', desc: 'مرجع بدون رنگ‌دهی؛ همان چیزی که با هدفون یا مانیتور خوب می‌شنوی.', filters: [], expect: [], mono: false, sat: 0 },
  { id: 'car', name: 'ضبط ماشین', desc: 'بلندگوهای درب، تویتر داشبورد و تقویت باس معمول کابین.', mono: false, sat: 0, noise: true,
    filters: [rpF('highpass', 38, 0.75), rpF('lowshelf', 90, 0.707, 5), rpF('peaking', 420, 0.9, -2), rpF('peaking', 3600, 1, 2.5), rpF('highshelf', 8500, 0.707, -3), rpF('lowpass', 15000, 0.7)],
    expect: [rpF('lowshelf', 90, 0.707, 4), rpF('peaking', 3600, 1, 1.5)] },
  { id: 'home', name: 'باند خانگی / هایفای', desc: 'بلندگوی کامل اتاق نشیمن با کمی تقویت باس از اثر اتاق.', mono: false, sat: 0,
    filters: [rpF('highpass', 42, 0.7), rpF('lowshelf', 80, 0.707, 2.5), rpF('peaking', 2500, 1, -1), rpF('highshelf', 10000, 0.707, -1.5), rpF('lowpass', 19000, 0.7)],
    expect: [rpF('lowshelf', 80, 0.707, 2)] },
  { id: 'desk', name: 'باند کامپیوتری کوچک', desc: 'دو بلندگوی ۲٫۰ کوچک روی میز؛ باس از حدود ۷۵ هرتز می‌افتد.', mono: false, sat: 0,
    filters: [rpF('highpass', 75, 1.1), rpF('peaking', 120, 1.4, 3), rpF('peaking', 2200, 1.2, 1.5), rpF('highshelf', 7000, 0.707, -2), rpF('lowpass', 16000, 0.7)], expect: [] },
  { id: 'bt', name: 'اسپیکر بلوتوثی', desc: 'اسپیکر قابل‌حمل: تقریباً مونو، باس تقویت‌شده و گرد شدن اوج‌ها.', mono: true, sat: 0.15,
    filters: [rpF('highpass', 80, 1.2), rpF('peaking', 120, 1.6, 3.5), rpF('peaking', 1500, 1, 2), rpF('highshelf', 6000, 0.707, -3), rpF('lowpass', 14000, 0.7)],
    expect: [rpF('peaking', 120, 1.6, 3)] },
  { id: 'phone', name: 'بلندگوی گوشی', desc: 'مونو و بدون باس زیر حدود ۳۰۰ هرتز، با قله‌ی تیز در ۳ تا ۴ کیلوهرتز.', mono: true, sat: 0.3,
    filters: [rpF('highpass', 320, 0.9), rpF('highpass', 320, 0.7), rpF('peaking', 1200, 1, 2), rpF('peaking', 3500, 1.6, 4), rpF('lowpass', 11000, 0.7)], expect: [] },
  { id: 'buds', name: 'ایرفون معمولی', desc: 'تنظیم رایج لوازم مصرفی: باس بیشتر و قله‌ی بالا در ۶ تا ۷ کیلوهرتز.', mono: false, sat: 0,
    filters: [rpF('lowshelf', 100, 0.707, 3), rpF('peaking', 3000, 1.1, 2), rpF('peaking', 6500, 3, 3), rpF('highshelf', 10000, 0.707, -2), rpF('lowpass', 17000, 0.7)],
    expect: [rpF('lowshelf', 100, 0.707, 3)] }
];
const rpSys = (id) => RP_SYSTEMS.find((s) => s.id === id) || RP_SYSTEMS[0];

/* صدای جاده: چگالی توان تخت تا ۱۰۰ هرتز، بعد افت ۶ دسی‌بل در هر اکتاو و از ۱٫۵ کیلوهرتز ۱۲ دسی‌بل؛ یعنی سطح هر باند اکتاو حدود ۳ تا ۹ دسی‌بل در هر اکتاو پایین می‌آید
   (نزدیک به طیف واقعی کابین). سطحش ۱۲ دسی‌بل زیر سطح کل برنامه است. */
const RP_ROAD_DB = -12;
function rpNoiseOct() {
  const P = new Array(10).fill(0);
  for (let k = 0; k < 10; k++) { const lo = RP_OCT[k] / Math.SQRT2, hi = RP_OCT[k] * Math.SQRT2; for (let f = lo; f < hi; f += 0.5) P[k] += 1 / ((1 + (f / 100) * (f / 100)) * (1 + (f / 1500) * (f / 1500))); }
  const tot = P.reduce((a, b) => a + b, 0); return P.map((p) => rpDbOf(p / tot));
}
function rpOctFromThirds(fc, db) {
  const P = new Array(10).fill(0);
  for (let i = 0; i < fc.length; i++) { const k = Math.round(Math.log2(fc[i] / 31.25)); if (k >= 0 && k < 10) P[k] += rpPw(db[i]); }
  return P.map(rpDbOf);
}

/* ---------- ۳) تحلیل یک آهنگ روی یک سیستم ---------- */
/* هسته: سطح هر اکتاو پس از عبور از سیستم (پایه همان A.oct است و فقط تغییر انرژی هر اکتاو از روی باندهای ریزتر اضافه می‌شود)
   و انحراف تعادل تُن نسبت به هدف (+ رنگ‌دهی مورد انتظار همان سیستم)، با وزن شنیدنی بودن هر باند. */
function rpSysCore(A, sys, refT) {
  const sp = A.spec, fc = sp.fc;
  const H = fc.map((f) => rpResp(sys.filters, f)), Ho = RP_OCT.map((f) => rpResp(sys.filters, f)), Eo = RP_OCT.map((f) => rpResp(sys.expect, f));
  const gb = new Array(10).fill(0), ga = new Array(10).fill(0);
  for (let i = 0; i < fc.length; i++) { const k = Math.round(Math.log2(fc[i] / 31.25)); if (k >= 0 && k < 10) { const pw = rpPw(sp.db[i]); gb[k] += pw; ga[k] += pw * rpPw(H[i]); } }
  const ob = A.oct && A.oct.length === 10 ? A.oct.slice() : rpOctFromThirds(fc, sp.db);
  const oa = ob.map((v, k) => v + (gb[k] > 0 ? rpDbOf(ga[k]) - rpDbOf(gb[k]) : Ho[k]));
  const Href = rpResp(sys.filters, 1000);
  const nb = (v) => { const m = (v[4] + v[5] + v[6]) / 3; return v.map((x) => x - m); };
  const na = nb(oa), nt = nb(refT.map((v, i) => v + Eo[i])), dev = na.map((v, i) => v - nt[i]);
  const w = Ho.map((h, i) => { const rel = h - Href; const a = rel >= -6 ? 1 : Math.max(0.1, 1 - (-6 - rel) / 8.9); return a * ((i === 0 || i === 9) ? 0.5 : 1); });
  let sw = 0, se = 0; for (let i = 0; i < 10; i++) { sw += w[i]; se += w[i] * dev[i] * dev[i]; }
  const grp = (x, y) => { let s = 0, ww = 0; for (let i = x; i <= y; i++) { s += w[i] * dev[i]; ww += w[i]; } return { v: ww ? s / ww : 0, w: ww / (y - x + 1) }; };
  return { H, Ho, Href, ob, oa, dev, w, rms: Math.sqrt(se / Math.max(1e-6, sw)), g: { bass: grp(1, 2), lowmid: grp(3, 4), pres: grp(6, 7), air: grp(8, 9) } };
}
function rpAnalyzeSystem(A, sys, o) {
  o = o || {}; const sp = A && A.spec; if (!sp || !sp.fc || !sp.fc.length) return null;
  const refT = o.refOct || RP_TARGET, fc = sp.fc, isRef = !sys.filters.length;
  const C = rpSysCore(A, sys, refT), R0 = isRef ? C : rpSysCore(A, RP_SYSTEMS[0], refT);
  const { H, Href, oa, ob } = C;
  const corner = (dir, drop) => { // پایین‌ترین/بالاترین فرکانسی که هنوز در محدوده‌ی «افت drop دسی‌بل» است
    if (dir < 0) { for (let f = 500; f >= 20; f /= Math.pow(2, 1 / 12)) if (rpResp(sys.filters, f) < Href - drop) return f; return 20; }
    for (let f = 2000; f <= 20000; f *= Math.pow(2, 1 / 12)) if (rpResp(sys.filters, f) < Href - drop) return f; return 20000;
  };
  const f3 = corner(-1, 3), f10 = corner(-1, 10), fh3 = corner(1, 3);
  // سهم انرژی آهنگ در ناحیه‌ای که سیستم بیش از ۱۰ دسی‌بل ضعیف‌تر می‌دهد
  let tot = 0, lost = 0; for (let i = 0; i < fc.length; i++) { const p = rpPw(sp.db[i]); tot += p; if (fc[i] < 1000 && H[i] < Href - 10) lost += p; }
  const lowShare = tot > 0 ? lost / tot : 0;
  // بلندی ادراکی (وزن A)
  let pa = 0, pb = 0; for (let i = 0; i < fc.length; i++) { const w = rpAw(fc[i]); pb += rpPw(sp.db[i] + w); pa += rpPw(sp.db[i] + H[i] + w); }
  const drop = rpDbOf(pa) - rpDbOf(pb);
  // سازگاری مونو
  const corr = isFinite(A.corr) ? rpC(A.corr, -1, 1) : 1, monoLoss = sys.mono ? Math.max(-30, 10 * Math.log10(Math.max(1e-3, (1 + corr) / 2))) : 0;
  // هارمونیک باس: انرژی ۱۵۰ تا ۷۰۰ هرتز نسبت به زیر ۱۸۰ هرتز
  const lowE = rpPw(ob[0]) + rpPw(ob[1]) + rpPw(ob[2]), harmE = rpPw(ob[3]) + rpPw(ob[4]), harmGap = rpDbOf(harmE) - rpDbOf(lowE);
  // پوشانده شدن با صدای جاده
  let mask = null;
  if (sys.noise) {
    const nz = rpNoiseOct(), totA = rpDbOf(oa.reduce((s, v) => s + rpPw(v), 0));
    const margin = oa.map((v, i) => (v - totA) - (RP_ROAD_DB + nz[i]));
    let hi = -1; for (let k = 0; k <= 3; k++) if (margin[k] < 3) hi = k;
    mask = { margin, hiBand: hi, hz: hi >= 0 ? Math.round(RP_OCT[hi] * Math.SQRT2) : 0 };
  }
  // نمره: ایرادهای ذاتی خود آهنگ (تعادل تُن روی مرجع) فقط تا حدی روی همه‌ی سیستم‌ها اثر دارد؛ بقیه‌ی کسر فقط از اثر خود سیستم می‌آید
  const penBase = Math.min(35, 7 * Math.max(0, R0.rms - 2));
  let pen = 0.35 * penBase + (isRef ? 0 : Math.min(30, 6 * Math.max(0, C.rms - R0.rms)));
  const penLoss = Math.min(30, 60 * Math.max(0, lowShare - 0.3)); pen += penLoss;
  const harmBad = f3 > 110 && harmGap < -9; if (harmBad) pen += 8;
  const penMono = sys.mono ? Math.min(20, 6 * Math.max(0, -2 - monoLoss)) : 0; pen += penMono;
  let penMask = 0; if (mask) { for (let k = 0; k <= 2; k++) penMask += Math.max(0, Math.min(1, (6 - mask.margin[k]) / 6)) * 3; pen += penMask; }
  const score = Math.round(rpC(100 - pen, 0, 100));
  // یافته‌ها
  const nm = sys.name, fi = [];
  const add = (sev, text, tip) => fi.push({ sev, text, tip: tip || '' });
  if (f3 > 110) {
    add(lowShare > 0.55 ? 'bad' : 'warn', 'زیر حدود ' + rpL(Math.round(f3 / 5) * 5 + ' Hz') + ' تقریباً چیزی پخش نمی‌شود و حدود ' + rpL(Math.round(lowShare * 100) + '٪') + ' انرژی آهنگ در همین ناحیه است.', '');
    if (harmBad) add('bad', 'هارمونیک‌های باس (۱۵۰ تا ۷۰۰ هرتز) ضعیف‌اند، برای همین کیک و باس روی این سیستم تقریباً محو می‌شود.', 'کمی ساچوریشن «لامپی» یا هارمونیک باس اضافه کن تا باس با هارمونیک‌هایش شنیده شود.');
    else if (lowShare > 0.3) add('info', 'باس از راه هارمونیک‌ها شنیده می‌شود و جان کمی دارد، ولی گم نمی‌شود.', '');
  }
  // ایرادهای تُنی: روی مرجع همه نشان داده می‌شوند؛ روی بقیه‌ی سیستم‌ها فقط وقتی خود سیستم ایراد را بدتر کند
  const show = (k) => { const s = C.g[k], r = R0.g[k]; if (f3 > 110 && (k === 'bass' || k === 'lowmid')) return false; if (s.w < 0.6 || Math.abs(s.v) <= (k === 'air' ? 4 : 3.5)) return false; return isRef || Math.abs(s.v) - Math.abs(r.v) >= 1.5 || s.v * r.v < 0; };
  const sev = (v) => (Math.abs(v) > 6 ? 'bad' : 'warn'), at = isRef ? '' : ' روی ' + nm, worse = isRef ? '' : ' (این سیستم بدترش می‌کند)';
  if (show('bass')) { const v = C.g.bass.v; if (v > 0) add(sev(v), 'باس' + at + ' پُرتر از حد است (' + rpL(rpS(v) + ' dB') + ' نسبت به تعادل مناسب)؛ احتمال گنگی و بوم' + worse + '.', 'باس ۶۰ تا ۱۲۰ هرتز را در میکس کمی کم کن یا EQ باس مستر را منفی بگذار.'); else add(sev(v), 'باس' + at + ' کم‌جان است (' + rpL(rpS(v) + ' dB') + ')' + worse + '.', 'باس ۶۰ تا ۱۲۰ هرتز را در میکس کمی بیشتر کن.'); }
  if (show('lowmid')) { const v = C.g.lowmid.v; if (v > 0) add('warn', 'ناحیه‌ی ۲۵۰ تا ۷۰۰ هرتز' + at + ' پُر است (' + rpL(rpS(v) + ' dB') + ')؛ صدا مات و گرفته می‌شود' + worse + '.', 'حدود ۳۰۰ هرتز را کمی کم کن.'); else add('warn', 'بدنه‌ی صدا (۲۵۰ تا ۷۰۰ هرتز)' + at + ' کم است و توخالی به گوش می‌آید' + worse + '.', 'حدود ۳۰۰ هرتز را کمی بیشتر کن.'); }
  if (show('pres')) { const v = C.g.pres.v; if (v > 0) add(sev(v), 'ناحیه‌ی ۲ تا ۶ کیلوهرتز' + at + ' بلند می‌شود (' + rpL(rpS(v) + ' dB') + ')؛ صدا تیز است و گوش را خسته می‌کند' + worse + '.', 'کاهش زبری مستر یا یک EQ ملایم حدود ۳٫۵ کیلوهرتز کمک می‌کند.'); else add('warn', 'حضور و وضوح (۲ تا ۶ کیلوهرتز)' + at + ' کم است و وکال عقب می‌افتد' + worse + '.', 'حدود ۳٫۵ کیلوهرتز را کمی بیشتر کن.'); }
  if (show('air')) { const v = C.g.air.v; if (v > 0) add('warn', 'بالاها (۸ کیلوهرتز به بالا)' + at + ' زیاد است و ریزه‌ی تیز شنیده می‌شود' + worse + '.', 'دی‌اسر یا کاهش «هوا» در مستر.'); else add('info', 'جزئیات بالا' + at + ' کم است و صدا تیره‌تر شنیده می‌شود' + worse + '.', ''); }
  if (sys.mono && monoLoss < -2) add(monoLoss < -4 ? 'bad' : 'warn', 'در مونو حدود ' + rpL(rpN(monoLoss) + ' dB') + ' افت می‌کند؛ بخشی از صدا با هم‌فازی ضعیف خنثی می‌شود.', 'عرض استریو و افکت‌های استریویی را کمتر کن و با «شنیدن مونو» بسنج.');
  if (mask && mask.hiBand >= 0) add(mask.margin[0] < 0 ? 'warn' : 'info', 'با صدای جاده (حدود ۱۰۰ کیلومتر در ساعت) زیر ' + rpL(mask.hz + ' Hz') + ' صدا تقریباً زیر نویز می‌رود.', '');
  if (Math.abs(drop) >= 3 && !isRef) add('info', 'کل صدا حدود ' + rpL(rpN(drop) + ' dB') + (drop < 0 ? ' آرام‌تر' : ' بلندتر') + ' از مرجع شنیده می‌شود (در پخش شبیه‌سازی‌شده بلندی برابر می‌شود تا فقط تُن را مقایسه کنی).', '');
  const sevRank = { bad: 0, warn: 1, info: 2, ok: 3 };
  if (!fi.some((x) => x.sev === 'bad' || x.sev === 'warn')) {
    const inherent = ['bass', 'lowmid', 'pres', 'air'].some((k) => R0.g[k].w >= 0.6 && Math.abs(R0.g[k].v) > (k === 'air' ? 4 : 3.5));
    fi.unshift(isRef ? { sev: 'ok', text: 'تعادل تُن نزدیک به هدف است.', tip: '' }
      : inherent ? { sev: 'info', text: 'ایراد تعادل تُن آهنگ (که در کارنامه آمده) روی ' + nm + ' هم می‌ماند، ولی این سیستم بدترش نمی‌کند.', tip: '' }
        : { sev: 'ok', text: 'تعادل آهنگ روی ' + nm + ' خوب حفظ می‌شود.', tip: '' });
  }
  fi.sort((a, b) => sevRank[a.sev] - sevRank[b.sev]);
  return { id: sys.id, score, drop, f3, f10, fh3, lowShare, monoLoss, harmGap, rms: C.rms, rmsRef: R0.rms, dev: C.dev, w: C.w, ob, oa, H, mask, findings: fi.slice(0, 5) };
}

/* ---------- ۴) کارنامه‌ی آهنگ (نمره‌ی ۰ تا ۱۰۰ و پنج زیرنمره) ---------- */
function rpGrade(s) { return s >= 90 ? 'آماده‌ی انتشار' : s >= 80 ? 'خیلی خوب' : s >= 65 ? 'خوب، با چند نکته' : s >= 50 ? 'نیاز به کار' : 'مشکل جدی'; }
function rpScoreTrack(A, o) {
  o = o || {}; if (!A) return null;
  const target = o.target !== undefined ? o.target : -14, refOct = o.refOct || RP_TARGET, parts = [], issues = [];
  const add = (id, name, w, score, note) => parts.push({ id, name, w, score: Math.round(rpC(score, 0, 100)), note });
  const iss = (part, sev, text, tip) => issues.push({ part, sev, text, tip: tip || '' });
  const tl = rpL(rpM(target) + ' LUFS');
  // لودنس
  const dL = A.lufs - target, aL = Math.abs(dL), sL = aL <= 1 ? 100 : 100 - 9 * (aL - 1), lufsTxt = rpL(rpM(A.lufs) + ' LUFS');
  if (!isFinite(A.lufs)) add('loud', 'بلندی', 0.22, 0, 'آهنگ ساکت است');
  else {
    add('loud', 'بلندی', 0.22, sL, aL <= 1 ? 'بلندی ' + lufsTxt + '، روی هدف' : 'بلندی ' + lufsTxt + '، ' + rpN(aL) + ' dB ' + (dL < 0 ? 'کمتر' : 'بیشتر') + ' از هدف');
    if (dL < -1) iss('loud', aL > 5 ? 'bad' : 'warn', 'آهنگ ' + rpN(aL) + ' دسی‌بل از هدف (' + tl + ') آرام‌تر است و کنار آهنگ‌های دیگر ضعیف شنیده می‌شود.', 'مسترینگ بلندی را به هدف می‌رساند.');
    else if (dL > 1) iss('loud', aL > 4 ? 'bad' : 'warn', 'آهنگ ' + rpN(aL) + ' دسی‌بل از هدف (' + tl + ') بلندتر است؛ پلتفرم‌ها صدا را پایین می‌آورند و این بلندی فایده‌ای ندارد.', 'مسترینگ بلندی را به هدف برمی‌گرداند.');
  }
  // دینامیک
  const plr = A.plr, lra = A.lra;
  const sP = !isFinite(plr) ? 50 : plr >= 9 && plr <= 15 ? 100 : plr < 9 ? 100 - 14 * (9 - plr) : 100 - 5 * (plr - 15);
  const sR = !isFinite(lra) ? 100 : lra >= 3 && lra <= 10 ? 100 : lra < 3 ? 100 - 20 * (3 - lra) : 100 - 6 * (lra - 10);
  add('dyn', 'دینامیک', 0.22, 0.75 * sP + 0.25 * rpC(sR, 0, 100), isFinite(plr) ? (plr < 6 ? 'به‌شدت فشرده' : plr < 9 ? 'فشرده' : plr <= 15 ? 'دینامیک سالم' : 'دینامیک زیاد') + ' (PLR ' + rpL(rpN(plr) + ' dB') + ')' : '—');
  if (isFinite(plr) && plr < 9) iss('dyn', plr < 6 ? 'bad' : 'warn', 'آهنگ از قبل فشرده است (PLR ' + rpL(rpN(plr) + ' dB') + ')؛ ضربه‌ها له شده‌اند و پلتفرم‌ها هم بلندیش را پایین می‌آورند.', 'مسترینگ دینامیک را برنمی‌گرداند. اگر ممکن است لیمیتر یا کلیپر میکس را کمتر بگیر.');
  else if (isFinite(plr) && plr > 15) iss('dyn', 'info', 'دینامیک خیلی زیاد است (PLR ' + rpL(rpN(plr) + ' dB') + ')؛ بخش‌های آرام کنار بخش‌های بلند گم می‌شوند.', 'کمپرسور ملایم مولتی‌باند مستر کمک می‌کند.');
  if (isFinite(lra) && lra > 12) iss('dyn', 'info', 'بلندی بین بخش‌های آهنگ خیلی فرق می‌کند (LRA ' + rpL(rpN(lra) + ' LU') + ').', 'برای پخش در ماشین و گوشی کمی فشرده‌سازی لازم است.');
  // تعادل تُن
  if (A.oct && A.oct.length === 10) {
    const nm = (v) => { let m = 0; for (let i = 2; i <= 7; i++) m += v[i]; m /= 6; return v.map((x) => x - m); };
    const a = nm(A.oct), b = nm(refOct), d = a.map((x, i) => x - b[i]);
    let se = 0, sw = 0; d.forEach((x, i) => { const w = (i === 0 || i === 9) ? 0.5 : 1; se += w * x * x; sw += w; });
    const rms = Math.sqrt(se / sw), who = o.refOct ? 'نسبت به آهنگ مرجع' : 'نسبت به تعادل معمول';
    add('tone', 'تعادل تُن', 0.24, 100 - 8 * Math.max(0, rms - 1.5), rms < 2.5 ? 'تعادل نزدیک به هدف است' : rms < 4 ? 'کمی انحراف ' + who : 'انحراف زیاد ' + who);
    const g = (x, y) => { let s = 0; for (let i = x; i <= y; i++) s += d[i]; return s / (y - x + 1); };
    const bass = g(0, 2), lm = g(3, 4), pr = g(6, 7), air = g(8, 9), sv = (v) => (Math.abs(v) > 6 ? 'bad' : 'warn');
    const eqTip = 'EQ مستر تا حدود ۴ دسی‌بل اصلاح می‌کند؛ انحراف بیشتر را بهتر است در میکس درست کنی.';
    if (bass > 3.5) iss('tone', sv(bass), 'باس و ساب از حد معمول پُرتر است (' + rpL(rpS(bass) + ' dB') + ')؛ روی بلندگوی کوچک و ماشین گنگ می‌شود.', eqTip);
    else if (bass < -3.5) iss('tone', sv(bass), 'باس کم‌جان است (' + rpL(rpS(bass) + ' dB') + ').', eqTip);
    if (lm > 3.5) iss('tone', 'warn', 'ناحیه‌ی ۲۵۰ تا ۷۰۰ هرتز پُر است (' + rpL(rpS(lm) + ' dB') + ')؛ صدا گرفته و مات می‌شود.', eqTip);
    else if (lm < -3.5) iss('tone', 'warn', 'بدنه‌ی صدا کم است و توخالی شنیده می‌شود.', eqTip);
    if (pr > 3.5) iss('tone', sv(pr), 'ناحیه‌ی ۲ تا ۶ کیلوهرتز بلند است (' + rpL(rpS(pr) + ' dB') + ')؛ ممکن است تیز و خسته‌کننده باشد.', 'کاهش زبری و EQ حضور مستر کمک می‌کند.');
    else if (pr < -3.5) iss('tone', 'warn', 'حضور و وضوح (۲ تا ۶ کیلوهرتز) کم است و وکال عقب می‌افتد.', eqTip);
    if (air > 4) iss('tone', 'warn', 'بالاها (۸ کیلوهرتز به بالا) زیاد است و ریزه‌ی تیز شنیده می‌شود.', 'کاهش «هوا» یا کاهش زبری.');
    else if (air < -4) iss('tone', 'info', 'بالاها کم است و صدا تیره یا خفه به نظر می‌رسد.', 'بازسازی روشنی و «هوا» در مستر کمک می‌کند، ولی جزئیات واقعی را برنمی‌گرداند.');
  }
  // استریو
  const corr = isFinite(A.corr) ? A.corr : 1, wd = isFinite(A.widthDb) ? A.widthDb : -20;
  let sS = corr >= 0.6 ? 100 : corr >= 0 ? 50 + 83 * corr : Math.max(0, 50 + 100 * corr);
  if (wd > -3) sS -= 15; if (Math.abs(A.dc || 0) > 0.01) sS -= 10;
  add('stereo', 'استریو و مونو', 0.12, sS, corr >= 0.6 ? 'سازگار با مونو' : corr >= 0.2 ? 'کمی عرض زیاد، هنوز مونو‌پذیر' : 'خطر خنثی شدن در مونو');
  if (corr < 0.2) iss('stereo', corr < 0 ? 'bad' : 'warn', 'همبستگی استریو ' + rpL(rpN(corr, 2)) + ' است؛ روی بلندگوی مونو (گوشی، بلوتوث) بخشی از صدا کم می‌شود یا از بین می‌رود.', 'عرض استریو را کمتر کن و با «شنیدن مونو» گوش بده.');
  if (Math.abs(A.dc || 0) > 0.01) iss('stereo', 'warn', 'آفست DC دارد و اوج‌ها را بی‌دلیل بالا می‌برد.', 'مستر آن را حذف می‌کند.');
  // سلامت فنی
  // روی نسخه‌ی مسترشده، سقف لیمیتر «سطح صاف» می‌سازد که آشکارساز ترکیدگی را گول می‌زند؛ پس آنجا فقط نمونه‌های رد شده از سقف دیجیتال شمرده می‌شوند
  let pn = 0; const runs = o.mastered ? 0 : (A.clipRuns || 0), over = o.mastered ? (A.clip || 0) : 0;
  if (runs >= 50) pn += 45; else if (runs >= 5) pn += 25; else if (runs >= 1) pn += 8;
  if (over > 0) pn += over >= 50 ? 40 : 20;
  if (A.tp > 0) pn += 25; else if (A.tp > -0.5) pn += 12; else if (A.tp > -0.9) pn += 5;
  if (A.cut > 0) pn += A.cut >= 16000 ? 0 : A.cut >= 12000 ? 10 : 25;
  add('tech', 'سلامت فنی', 0.2, 100 - pn, runs >= 5 || over > 0 ? 'ترکیدگی دیجیتال دارد' : A.tp > -0.9 ? 'پیک بالاتر از ' + rpL('−1 dBTP') : A.cut > 0 && A.cut < 16000 ? 'پهنای باند محدود' : 'بدون ترکیدگی و بدون برش');
  if (runs >= 5) iss('tech', runs >= 50 ? 'bad' : 'warn', 'حدود ' + runs + ' نقطه ترکیده (کلیپ) پیدا شد.', 'ترمیم کلیپ مستر روشن می‌شود؛ بهتر است ورودی را با هدروم بیشتر بگیری.');
  if (over > 0) iss('tech', 'bad', over + ' نمونه‌ی خروجی به سقف دیجیتال خورده و ترکیده است.', 'سقف True Peak را پایین‌تر بیاور.');
  if (A.tp > -0.9) iss('tech', A.tp > 0 ? 'bad' : 'warn', 'پیک واقعی ' + rpL(rpM(A.tp) + ' dBTP') + ' است و بعد از تبدیل به MP3/AAC ممکن است اعوجاج بدهد.', 'مستر سقف را روی ' + rpL('−1 dBTP') + ' می‌گذارد.');
  if (A.cut > 0 && A.cut < 16000) iss('tech', A.cut < 12000 ? 'warn' : 'info', 'صدا از حدود ' + rpL(rpN(A.cut / 1000) + ' kHz') + ' به بالا بریده شده؛ نشانه‌ی فایل فشرده یا کم‌کیفیت.', 'روشنی بازسازی می‌شود ولی جزئیات واقعی برنمی‌گردد.');
  // جمع‌بندی: میانگین وزنی، ولی ضعیف‌ترین بخش نمی‌گذارد نمره بیش از ۳۵ امتیاز از خودش بالاتر برود
  let tw = 0, ts = 0, lo = 100; for (const p of parts) { tw += p.w; ts += p.w * p.score; if (p.score < lo) lo = p.score; }
  const total = Math.round(Math.min(ts / tw, lo + 35));
  const rank = { bad: 0, warn: 1, info: 2 }, sc = {}; for (const p of parts) sc[p.id] = p.score;
  issues.sort((x, y) => (rank[x.sev] - rank[y.sev]) || (sc[x.part] - sc[y.part]));
  return { total, grade: rpGrade(total), parts, issues: issues.slice(0, 7), target };
}

/* ---------- ۵) تنظیم خودکار مستر از روی تحلیل ----------
   o.base: تنظیمات فعلی (هدف، سقف، رهایی، نوع گرما)، o.eq: پیشنهاد EQ ({ls,lm,pr,hs}). */
function rpAutoParams(A, o) {
  o = o || {}; const b = o.base || {}, why = [], p = {};
  const T = b.target !== undefined ? b.target : -14, plr = A.plr, lra = A.lra, clipped = (A.clipRuns || 0) >= 5, loud = T > -11;
  p.target = T; p.satType = b.satType || 'soft'; p.release = b.release !== undefined ? b.release : 120;
  p.ceiling = loud ? -1.5 : (b.ceiling !== undefined ? b.ceiling : -1);
  if (loud) why.push('هدف بلند است، پس سقف را روی ' + rpL('−1.5 dBTP') + ' گذاشتم تا بعد از تبدیل به MP3 اعوجاج نکند.');
  // کمپرسور و گرما بر پایه‌ی دینامیک فعلی
  let comp = !isFinite(plr) ? 0.4 : plr < 8 ? 0.1 : plr < 10 ? 0.25 : plr < 13 ? 0.4 : plr < 16 ? 0.5 : 0.65, sat = 0.12;
  if (isFinite(plr) && plr < 8) { sat = 0.04; why.push('آهنگ از قبل فشرده است (PLR ' + rpL(rpN(plr) + ' dB') + ')، پس کمپرسور و ساچوریشن را کم گذاشتم.'); }
  else if (isFinite(plr) && plr >= 16) why.push('دینامیک زیاد است (PLR ' + rpL(rpN(plr) + ' dB') + ')، پس کمپرسور را بیشتر گذاشتم.');
  else why.push('دینامیک سالم است، پس کمپرسور متوسط (' + comp.toFixed(2) + ') گذاشتم.');
  if (isFinite(lra) && lra > 12) { comp = Math.min(0.8, comp + 0.1); why.push('بلندی بین بخش‌ها زیاد فرق می‌کند، پس کمپرسور کمی بیشتر شد.'); }
  if (loud) { comp = Math.max(comp, 0.6); sat = Math.max(sat, 0.25); why.push('برای هدف بلند، کمپرسور و ساچوریشن بیشتر لازم است.'); }
  p.comp = Math.round(rpC(comp, 0, 1) * 20) / 20; p.sat = Math.round(sat * 50) / 50;
  // استریو
  const corr = isFinite(A.corr) ? A.corr : 1, wd = isFinite(A.widthDb) ? A.widthDb : -20;
  if (corr < 0.2) { p.width = corr < 0 ? 0.9 : 1; why.push('همبستگی استریو کم است (' + rpL(rpN(corr, 2)) + ')، پس عرض را زیاد نکردم تا در مونو نیفتد.'); }
  else if (corr > 0.85 && wd < -14) { p.width = 1.12; why.push('تصویر استریو باریک است، پس عرض را کمی باز کردم.'); }
  else p.width = b.width !== undefined ? b.width : 1.05;
  // ترمیم
  p.declip = clipped; if (clipped) why.push('حدود ' + A.clipRuns + ' نقطه ترکیده پیدا شد، پس ترمیم کلیپ روشن شد.');
  let air = 0, pr = 0;
  if (A.oct && A.oct.length === 10) {
    const nm = (v) => { let m = 0; for (let i = 2; i <= 7; i++) m += v[i]; m /= 6; return v.map((x) => x - m); };
    const d = nm(A.oct).map((x, i) => x - nm(o.refOct || RP_TARGET)[i]); air = (d[8] + d[9]) / 2; pr = (d[6] + d[7]) / 2;
  }
  if (A.cut > 0) { p.bright = 0.7; why.push('صدا از حدود ' + rpL(rpN(A.cut / 1000) + ' kHz') + ' بریده شده، پس بازسازی روشنی را بالا بردم.'); }
  else if (air < -3) { p.bright = 0.4; why.push('بالاها کم است، پس کمی روشنی اضافه شد.'); }
  else p.bright = 0.15;
  p.harsh = clipped || pr + air > 6 ? 0.3 : 0; if (p.harsh) why.push('برای کم کردن زبری و تیزی، کاهش زبری را کمی بالا بردم.');
  p.denoise = 0;
  if (o.eq) { p.eqLow = o.eq.ls; p.eqLowMid = o.eq.lm; p.eqPres = o.eq.pr; p.eqAir = o.eq.hs; if (o.eq.ls || o.eq.lm || o.eq.pr || o.eq.hs) why.push('EQ را از روی طیف آهنگ پیشنهاد دادم (حداکثر ' + rpL('±4 dB') + ').'); }
  return { p, why };
}
/* REPORT-PURE-END */

/* ===== بخش دوم: رابط کاربری کارنامه، تنظیم خودکار و پخش با سیستم شبیه‌سازی‌شده ===== */
const SYS = { id: 'studio', listen: false, road: false, chain: null, noise: null, res: {}, nbuf: null, nctx: null };
const RP_LV = (v) => (v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad');
const RP_SEV_ICON = { bad: '×', warn: '!', info: 'i', ok: '✓' };

function rpCur() { return S.which === 'B' && S.man ? S.man : S.an; }
function rpOpts() { const t = parseFloat($('target').value); return { target: isFinite(t) ? t : -14, refOct: S.refOct || null }; }

/* --- کارنامه --- */
function rpSetScore(id, sc, label) {
  const el = $(id), ring = el.querySelector('.ring'), lab = el.querySelector('.lab'), gr = el.querySelector('.gr');
  if (!sc) { el.hidden = true; return; }
  el.hidden = false; ring.style.setProperty('--v', String(sc.total)); ring.dataset.lv = RP_LV(sc.total);
  ring.querySelector('.num').textContent = String(sc.total); lab.textContent = label; gr.textContent = sc.grade;
}
function rpEl(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
function renderReport() {
  if (!S.an) return;
  const o = rpOpts(), A = rpScoreTrack(S.an, o), M = S.man ? rpScoreTrack(S.man, Object.assign({ mastered: true }, o)) : null;
  S.rep = { A, M };
  rpSetScore('scoreA', A, 'آهنگ اصلی'); rpSetScore('scoreB', M, 'مسترشده');
  const d = $('scoreDelta'); if (M) { const x = M.total - A.total; d.textContent = (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x); d.dataset.dir = x > 0 ? 'up' : x < 0 ? 'down' : 'same'; d.hidden = false; } else d.hidden = true;
  $('partsLegend').hidden = !M;
  const box = $('reportParts'); box.textContent = '';
  for (const p of A.parts) {
    const q = M && M.parts.find((x) => x.id === p.id), r = rpEl('div', 'part');
    const nm = rpEl('div', 'pn'); nm.append(rpEl('b', '', p.name), rpEl('span', 'small muted', (q || p).note));
    const bars = rpEl('div', 'bars'), b1 = rpEl('i', 'b1'), b2 = rpEl('i', 'b2'); b1.style.width = p.score + '%'; b1.dataset.lv = RP_LV(p.score);
    bars.append(b1); if (q) { b2.style.width = q.score + '%'; b2.dataset.lv = RP_LV(q.score); bars.append(b2); }
    const v = rpEl('div', 'pv'); v.append(rpEl('b', 'num', String((q || p).score))); if (q) v.append(rpEl('span', 'small muted', 'قبلاً ' + p.score));
    r.append(nm, bars, v); box.appendChild(r);
  }
  const ul = $('reportTips'); ul.textContent = '';
  const src = A.issues;
  if (!src.length) ul.appendChild(rpEl('li', 'iss ok', 'ایراد مهمی پیدا نشد.'));
  for (const it of src) {
    const before = A.parts.find((x) => x.id === it.part).score, after = M ? M.parts.find((x) => x.id === it.part).score : 0, fixed = !!M && after >= 80 && after >= before + 5;
    const li = rpEl('li', 'iss ' + (fixed ? 'ok' : it.sev));
    li.append(rpEl('span', 'ic', fixed ? '✓' : RP_SEV_ICON[it.sev]));
    const t = rpEl('div', 'it'); t.append(rpEl('span', '', it.text)); if (it.tip) t.append(rpEl('span', 'small muted', it.tip));
    if (fixed) t.append(rpEl('span', 'small fixed', 'با مسترینگ بهتر شد'));
    li.appendChild(t); ul.appendChild(li);
  }
  renderSystems();
}
function rpRenderWhy() {
  const ul = $('autoWhy'); ul.textContent = ''; const w = S.autoWhy || [];
  for (const t of w) ul.appendChild(rpEl('li', '', t));
  $('autoWhyWrap').hidden = !w.length;
}
/* تنظیم خودکار: از روی تحلیل، همه‌ی لغزنده‌ها را می‌چیند (بدون اجرای مسترینگ) */
function rpAutoApply() {
  if (!S.an) return null;
  const g = (id) => parseFloat($(id).value);
  const base = { target: g('target'), ceiling: g('ceiling'), release: g('release'), width: g('width'), satType: getSatType() };
  const r = rpAutoParams(S.an, { base, eq: suggestEqLocal(), refOct: S.refOct || null });
  for (const k of ['target', 'ceiling', 'release', 'comp', 'sat', 'width', 'bright', 'harsh', 'denoise', 'eqLow', 'eqLowMid', 'eqPres', 'eqAir']) {
    if (r.p[k] === undefined) continue; const el = $(k); el.value = clamp(r.p[k], parseFloat(el.min), parseFloat(el.max));
  }
  setSatType(r.p.satType); $('declip').checked = !!r.p.declip; syncOutputs();
  S.autoWhy = r.why; rpRenderWhy();
  if (typeof paintFaders === 'function') paintFaders();
  return r;
}
async function rpAutoMaster() { if (!S.an || S.busy) return; rpAutoApply(); await runMaster(); }

/* --- سیستم‌های پخش --- */
function buildSystems() {
  const box = $('sysChips'); box.textContent = '';
  for (const s of RP_SYSTEMS) {
    const id = 'sys_' + s.id, inp = document.createElement('input'); inp.type = 'radio'; inp.name = 'sysSel'; inp.id = id; inp.value = s.id; inp.checked = s.id === SYS.id;
    const lb = document.createElement('label'); lb.htmlFor = id; lb.className = 'sys-chip'; lb.dataset.id = s.id;
    lb.append(rpEl('span', 'nm', s.name), rpEl('span', 'sc num', '—'));
    inp.addEventListener('change', () => { SYS.id = s.id; renderSystems(); if (SYS.listen) routeSystem(S.playing); });
    box.append(inp, lb);
  }
}
function renderSystems() {
  if (!S.an || !$('sysChips').children.length) return;
  const cur = rpCur(), o = rpOpts(); SYS.res = {};
  let best = null, worst = null;
  for (const s of RP_SYSTEMS) {
    const r = rpAnalyzeSystem(cur, s, o); if (!r) continue; SYS.res[s.id] = r;
    const lb = $('sysChips').querySelector('label[data-id="' + s.id + '"]'), sc = lb.querySelector('.sc');
    sc.textContent = String(r.score); sc.dataset.lv = RP_LV(r.score);
    if (s.id !== 'studio') { if (!best || r.score > best.r.score) best = { s, r }; if (!worst || r.score < worst.r.score) worst = { s, r }; }
  }
  const sys = rpSys(SYS.id), r = SYS.res[sys.id]; if (!r) return;
  $('sysDesc').textContent = sys.desc;
  $('sysSum').textContent = best && worst ? 'بهترین ترجمه: ' + best.s.name + ' (' + best.r.score + ') · ضعیف‌ترین: ' + worst.s.name + ' (' + worst.r.score + ')' : '';
  $('roadRow').hidden = !sys.noise;
  const ul = $('sysFind'); ul.textContent = '';
  for (const f of r.findings) {
    const li = rpEl('li', 'iss ' + f.sev); li.append(rpEl('span', 'ic', RP_SEV_ICON[f.sev]));
    const t = rpEl('div', 'it'); t.append(rpEl('span', '', f.text)); if (f.tip) t.append(rpEl('span', 'small muted', f.tip)); li.appendChild(t); ul.appendChild(li);
  }
  $('sysVer').textContent = 'تحلیل روی نسخه‌ی ' + (cur === S.man ? 'مسترشده' : 'اصلی');
  drawSys(); rpBanner();
}
function drawSys() {
  const cv = $('sysCv'); if (!S.an || !cv) return; const cur = rpCur(), r = SYS.res[SYS.id], sys = rpSys(SYS.id); if (!r || !cur || !cur.spec) return;
  const { g, w, h } = fitCanvas(cv), padL = 34, padR = 10, padT = 10, padB = 22, x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const sp = cur.spec, fc = sp.fc; let off = 0, c = 0; for (let i = 0; i < fc.length; i++) if (fc[i] >= 500 && fc[i] <= 2000) { off += sp.db[i]; c++; } off = c ? off / c : 0;
  const base = sp.db.map((v) => v - off), aft = sp.db.map((v, i) => v + r.H[i] - off);
  let lo = Infinity, hi = -Infinity; for (let i = 0; i < fc.length; i++) { if (fc[i] < 40) continue; lo = Math.min(lo, base[i], aft[i]); hi = Math.max(hi, base[i], aft[i]); }
  const YMIN = Math.max(-60, Math.floor((lo - 2) / 10) * 10), YMAX = Math.min(25, Math.ceil((hi + 2) / 10) * 10);
  const fx = (f) => x0 + (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * (x1 - x0), fy = (d) => y1 - (clamp(d, YMIN, YMAX) - YMIN) / (YMAX - YMIN) * (y1 - y0);
  const grid = cssv('--grid'), ink2 = cssv('--ink-2');
  g.font = '11px ' + cssv('--font-num'); g.fillStyle = ink2; g.strokeStyle = grid; g.lineWidth = 1; g.textAlign = 'right';
  for (let d = YMIN; d <= YMAX; d += 10) { const y = Math.round(fy(d)) + 0.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.fillText(String(d).replace('-', '−'), x0 - 5, y + 4); }
  g.textAlign = 'center';
  for (const f of [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) { const x = Math.round(fx(f)) + 0.5; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke(); g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), x, h - 7); }
  if (r.f10 > 60) { // ناحیه‌ای که سیستم بیش از ۱۰ دسی‌بل ضعیف می‌دهد
    g.fillStyle = 'rgba(255,93,82,.12)'; g.fillRect(x0, y0, fx(r.f10) - x0, y1 - y0); g.fillStyle = ink2; g.textAlign = 'left'; g.fillText('شنیده نمی‌شود', x0 + 6, y0 + 13);
  }
  const line = (arr, col, wd) => { g.beginPath(); g.strokeStyle = col; g.lineWidth = wd; g.lineJoin = 'round'; for (let i = 0; i < fc.length; i++) { const x = fx(fc[i]), y = fy(arr[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); };
  line(base, cssv('--wave-a'), 2);
  if (sys.filters.length) line(aft, cssv('--wave-b'), 2.6);
}

/* --- زنجیره‌ی پخش --- */
function rpSatCurve(a) { const n = 2048, c = new Float32Array(n), k = 1 + 2 * a; for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / k; } return c; }
function rpSoftClip() { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2)); } return c; }
function rpBuildChain(ctx, sys, o) {
  o = o || {}; const input = ctx.createGain();
  if (sys.mono) { input.channelCount = 1; input.channelCountMode = 'explicit'; input.channelInterpretation = 'speakers'; }
  let node = input; const nodes = [input];
  for (const f of sys.filters) {
    const b = ctx.createBiquadFilter(); b.type = f.type; b.frequency.value = f.f;
    if (f.type === 'highpass' || f.type === 'lowpass') b.Q.value = 20 * Math.log10(f.q); else if (f.type === 'peaking') b.Q.value = f.q;
    if (f.type === 'peaking' || f.type === 'lowshelf' || f.type === 'highshelf') b.gain.value = f.g;
    node.connect(b); node = b; nodes.push(b);
  }
  if (sys.sat > 0) { const ws = ctx.createWaveShaper(); ws.curve = rpSatCurve(sys.sat); ws.oversample = '2x'; node.connect(ws); node = ws; nodes.push(ws); }
  const trim = ctx.createGain(); trim.gain.value = Math.pow(10, (o.trimDb || 0) / 20); node.connect(trim); node = trim; nodes.push(trim);
  const safe = ctx.createWaveShaper(); safe.curve = rpSoftClip(); safe.oversample = '2x'; node.connect(safe); nodes.push(safe);
  return { input, output: safe, nodes };
}
function rpNoiseBuf(ctx) {
  if (SYS.nbuf && SYS.nctx === ctx) return SYS.nbuf;
  const rate = ctx.sampleRate, n = Math.round(rate * 4), fade = Math.round(rate * 0.05), b = ctx.createBuffer(1, n, rate), d = b.getChannelData(0);
  const a = 1 - 2 * Math.PI * 100 / rate, bb = 1 - Math.exp(-2 * Math.PI * 1500 / rate), x = new Float32Array(n + fade); let seed = 987654321, y = 0, z = 0, m = 0;
  for (let i = 0; i < n + fade + 4000; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; y = a * y + (seed / 4294967296 * 2 - 1); z += bb * (y - z); if (i >= 4000) x[i - 4000] = z; }
  // حلقه‌ی بی‌درز: ابتدای بافر با ادامه‌ی طبیعیِ انتهای آن (نمونه‌های n تا n+fade) هم‌توان محو می‌شود
  for (let i = 0; i < n; i++) { if (i < fade) { const t = i / fade; d[i] = x[i] * Math.sqrt(t) + x[n + i] * Math.sqrt(1 - t); } else d[i] = x[i]; m += d[i]; }
  m /= n; let e = 0; for (let i = 0; i < n; i++) { d[i] -= m; e += d[i] * d[i]; } const k = 1 / Math.sqrt(e / n); for (let i = 0; i < n; i++) d[i] *= k;
  SYS.nbuf = b; SYS.nctx = ctx; return b;
}
function rpNoiseGain() { const Leff = activeLufs() + 20 * Math.log10(Math.max(1e-6, matchGainLin())); return Math.pow(10, (Leff + 0.7 + RP_ROAD_DB) / 20); }
function rpStopNoise() { if (SYS.noise) { try { SYS.noise.src.stop(); } catch (e) {} try { SYS.noise.src.disconnect(); SYS.noise.gain.disconnect(); } catch (e) {} SYS.noise = null; } }
function rpUpdateNoise() { if (SYS.noise && S.ctx) SYS.noise.gain.gain.value = rpNoiseGain(); }
function rpDropChain() { rpStopNoise(); if (SYS.chain) { try { SYS.chain.output.disconnect(); } catch (e) {} try { SYS.chain.input.disconnect(); } catch (e) {} SYS.chain = null; } }
function sysActive() { return SYS.listen && SYS.id !== 'studio'; }
function routeSystem(playingNow) {
  const ctx = S.ctx; if (!ctx || !S.gain) return;
  rpDropChain(); try { S.gain.disconnect(); } catch (e) {}
  if (!sysActive()) { S.gain.connect(ctx.destination); rpBanner(); return; }
  const sys = rpSys(SYS.id), r = rpAnalyzeSystem(rpCur(), sys, rpOpts()), ch = rpBuildChain(ctx, sys, { trimDb: r ? clamp(-r.drop, -9, 9) : 0 });
  S.gain.connect(ch.input); ch.output.connect(ctx.destination); SYS.chain = ch;
  if (sys.noise && SYS.road && playingNow) {
    const src = ctx.createBufferSource(), gn = ctx.createGain(); src.buffer = rpNoiseBuf(ctx); src.loop = true; gn.gain.value = rpNoiseGain();
    src.connect(gn); gn.connect(ctx.destination); src.start(); SYS.noise = { src, gain: gn };
  }
  rpBanner();
}
function rpBanner() {
  const b = $('sysBanner'); if (!b) return; const on = sysActive(); b.hidden = !on;
  if (on) $('sysBannerTxt').textContent = 'شنیدن روی «' + rpSys(SYS.id).name + '»' + (SYS.road && rpSys(SYS.id).noise ? ' با صدای جاده' : '') + ' (شبیه‌سازی)';
  const lc = $('sysListen'); if (lc) lc.checked = SYS.listen;
}
function wireReport() {
  buildSystems();
  $('autoMasterBtn').addEventListener('click', rpAutoMaster);
  $('sysListen').addEventListener('change', (e) => { SYS.listen = e.target.checked; routeSystem(S.playing); });
  $('roadNoise').addEventListener('change', (e) => { SYS.road = e.target.checked; if (SYS.listen) routeSystem(S.playing); rpBanner(); });
  $('sysOff').addEventListener('click', () => { SYS.listen = false; routeSystem(S.playing); });
  const ro = window.ResizeObserver ? new ResizeObserver(() => drawSys()) : null; if (ro) ro.observe($('sysCv'));
}
