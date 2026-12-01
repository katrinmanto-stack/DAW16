/* میکس هوشمند: تحلیل ← برنامه‌ی اصلاح ← رندر آفلاین (EQ، De-Esser، کمپرسور، کاهش نویز، ریورب، دیلی) ← مقایسه و خروجی WAV/MP3 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), dB = (x) => Math.pow(10, x / 20), clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const status = (t) => { $('smartStatus').textContent = t; };
  const CEIL = 0.891; // حدود ‎−1 dBFS؛ بیت از قبل مسترشده دوباره لیمیت نمی‌شود، فقط محافظ پیک داریم.
  let busy = false, last = null;

  function plan(vr, br, bg) {
    const m = vr.metrics, sp = vr.shares, bm = br.metrics, sib = sp.db.sib - sp.db.pres, N = [];
    const p = { hpf: sp.rumble > 0.03 ? 100 : 80, mud: sp.mud > 0.35 ? -2.5 : 0, pres: sp.db.pres - sp.db.mud < -12 ? 2.5 : 0.8, air: sp.db.air - sp.db.pres < -30 ? 0 : 1.5, ess: sib > -3 ? 6 : sib > -6 ? 3 : 0 };
    p.comp = m.dr > 24 ? { thr: -24, ratio: 3.5 } : m.dr >= 8 ? { thr: -20, ratio: 2 } : null;
    p.nr = m.snr < 25 ? { thr: Math.min(m.noiseDb + 8, -45), red: m.snr < 15 ? 10 : 6 } : null;
    p.target = bm.lufs + 20 * Math.log10(Math.max(0.05, bg)) + 1.5; /* LUFS وکال؛ همان هدف +1.5 LU در mixReport */ p.bpm = bm.bpm || null;
    N.push('EQ وکال: فیلتر بالاگذر ' + p.hpf + ' هرتز' + (p.mud ? '، کاهش ' + Math.abs(p.mud) + ' dB در ۳۰۰ هرتز' : '') + '، حضور ' + (p.pres > 0 ? '+' : '') + p.pres + ' dB در ۳٫۵ کیلوهرتز' + (p.air ? '، هوا +' + p.air + ' dB' : ''));
    N.push(p.ess ? 'De-Esser روی ۶ کیلوهرتز به بالا (نسبت ' + p.ess + ':۱)' : 'De-Esser لازم نبود.');
    N.push(p.comp ? 'کمپرسور وکال ' + p.comp.ratio + ':۱' : 'وکال از قبل فشرده است؛ کمپرسور اضافه نشد.');
    N.push(p.nr ? 'کاهش نویز ملایم (حداکثر ' + p.nr.red + ' dB در سکوت‌ها)' : 'نویز کم است؛ کاهش نویز اعمال نشد.');
    N.push(bm.plr != null && bm.lufs > -9 ? 'بیت ظاهراً از قبل مستر شده؛ لیمیتر یا فشرده‌سازی اضافه نشد.' : 'روی بیت فقط یک کات ملایم ۱٫۲ dB در ۳ کیلوهرتز برای جای وکال اعمال شد.');
    return { p, notes: N };
  }

  function expander(buf, thrDb, redDb) { // اکسپندر ملایم ۱:۲ زیر آستانه، باز شدن سریع برای حفظ شروع کلمات
    const fs = buf.sampleRate, n = buf.length, nc = buf.numberOfChannels, out = new AudioBuffer({ numberOfChannels: nc, length: n, sampleRate: fs });
    const src = [], dst = []; for (let c = 0; c < nc; c++) { src.push(buf.getChannelData(c)); dst.push(out.getChannelData(c)); }
    const aA = Math.exp(-1 / (0.005 * fs)), aR = Math.exp(-1 / (0.15 * fs)), aO = Math.exp(-1 / (0.002 * fs)), aC = Math.exp(-1 / (0.08 * fs)), thr = dB(thrDb), minG = dB(-redDb);
    let env = 0, g = 1;
    for (let i = 0; i < n; i++) {
      let a = 0; for (let c = 0; c < nc; c++) { const v = src[c][i] < 0 ? -src[c][i] : src[c][i]; if (v > a) a = v; }
      env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
      const tg = env >= thr ? 1 : Math.max(minG, env / thr); g = tg > g ? tg + (g - tg) * aO : tg + (g - tg) * aC;
      for (let c = 0; c < nc; c++) dst[c][i] = src[c][i] * g;
    }
    return out;
  }
  function impulse(ctx, sec) { let seed = 20240611; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; /* بذر ثابت: رندر تکرارپذیر */
    const n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate); for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) { const t = i / n; d[i] = (rnd() * 2 - 1) * Math.pow(1 - t, 3.5) * (t < 0.01 ? t / 0.01 : 1); } } return b; }
  function activeRms(buf) { const d = buf.getChannelData(0), w = Math.round(buf.sampleRate * 0.05); let s = 0, k = 0; for (let i = 0; i + w <= d.length; i += w) { let e = 0; for (let j = i; j < i + w; j++) e += d[j] * d[j]; e /= w; if (e > 1e-5) { s += e; k++; } } return k ? 10 * Math.log10(s / k) : -60; }
  function guard(buf) { let pk = 0; const ch = []; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); ch.push(d); for (let i = 0; i < d.length; i++) { const a = d[i] < 0 ? -d[i] : d[i]; if (a > pk) pk = a; } } if (pk > CEIL) { const g = CEIL / pk; ch.forEach((d) => { for (let i = 0; i < d.length; i++) d[i] *= g; }); return 20 * Math.log10(g); } return 0; }

  /* DynamicsCompressorNode به‌طور خودکار Makeup Gain اعمال می‌کند و قابل خاموش‌کردن نیست. برای De-Esser که فقط روی باند بالا است،
     این گین باند بالا را بلند می‌کرد. اینجا مقدارش روی خودِ دستگاه/مرورگر اندازه‌گیری می‌شود (سینوس -70 dBFS، بسیار زیر آستانه) و خنثی می‌شود. */
  const mkCache = new Map();
  async function compMakeup(rate, thr, ratio, knee, atk, rel) {
    const key = [rate, thr, ratio, knee, atk, rel].join('|'); if (mkCache.has(key)) return mkCache.get(key);
    let mk = 0;
    try {
      const O = window.OfflineAudioContext || window.webkitOfflineAudioContext, n = Math.ceil(rate * 0.8), c = new O(1, n, rate), b = c.createBuffer(1, n, rate), d = b.getChannelData(0), amp = dB(-70);
      for (let i = 0; i < n; i++) d[i] = amp * Math.sin(2 * Math.PI * 1000 * i / rate);
      const s = c.createBufferSource(), k = c.createDynamicsCompressor();
      k.threshold.value = thr; k.ratio.value = ratio; k.knee.value = knee; k.attack.value = atk; k.release.value = rel;
      s.buffer = b; s.connect(k); k.connect(c.destination); s.start(0);
      const r = (await c.startRendering()).getChannelData(0); let e = 0, e0 = 0;
      for (let i = Math.floor(n * 0.5); i < n; i++) { e += r[i] * r[i]; e0 += d[i] * d[i]; }
      const v = 10 * Math.log10((e + 1e-30) / (e0 + 1e-30)); mk = isFinite(v) ? clamp(v, 0, 30) : 0;
    } catch (_) { mk = 0; }
    mkCache.set(key, mk); return mk;
  }
  async function render(vBuf, bBuf, o) { // o.p == null: میکس ساده
    const O = window.OfflineAudioContext || window.webkitOfflineAudioContext, rate = o.rate || (bBuf || vBuf).sampleRate, bs = o.off < 0 ? -o.off : 0, vs = o.off > 0 ? o.off : 0;
    const dur = o.dur != null ? o.dur : Math.max(bBuf ? bs + bBuf.duration : 0, vBuf ? vs + vBuf.duration : 0) + (o.tail || 0), ctx = new O(2, Math.ceil(dur * rate), rate);
    // Q در فیلترهای پایین/بالاگذرِ WebAudio بر حسب dB است (نه خطی)؛ برای باترورث ۰٫۷۰۷ باید ‎-3.01 dB‎ شود.
    const bq = (t, f, q, g) => { const n = ctx.createBiquadFilter(); n.type = t; n.frequency.value = f; n.Q.value = t === 'lowpass' || t === 'highpass' ? 20 * Math.log10(q) : q; if (g != null) n.gain.value = g; return n; };
    const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; }, out = ctx.createGain(); out.connect(ctx.destination);
    if (bBuf) { const s = ctx.createBufferSource(), g = gain(o.bg); s.buffer = bBuf; if (o.p) { const pk = bq('peaking', 3000, 0.7, -1.2); s.connect(pk); pk.connect(g); } else s.connect(g); g.connect(out); s.start(bs); }
    if (!vBuf) return ctx.startRendering(); // فقط بیت
    const v = ctx.createBufferSource(); v.buffer = vBuf; let n = v; const add = (x) => { n.connect(x); n = x; return x; };
    const p = o.p;
    if (p) {
      add(bq('highpass', p.hpf, 0.707)); if (p.mud) add(bq('peaking', 300, 1, p.mud)); add(bq('peaking', 3500, 0.9, p.pres)); if (p.air) add(bq('highshelf', 10000, 0.7, p.air));
      if (p.ess) { // De-Esser: تقسیم باند LR4 در ۶ کیلوهرتز، فشرده‌سازی فقط باند بالا
        const lo1 = bq('lowpass', 6000, 0.707), lo2 = bq('lowpass', 6000, 0.707), hi1 = bq('highpass', 6000, 0.707), hi2 = bq('highpass', 6000, 0.707), dc = ctx.createDynamicsCompressor(), sum = ctx.createGain(), lat = ctx.createDelay(0.05);
        dc.threshold.value = p.ess > 4 ? -32 : -28; dc.ratio.value = p.ess; dc.knee.value = 3; dc.attack.value = 0.001; dc.release.value = 0.06;
        const mkDb = await compMakeup(rate, dc.threshold.value, dc.ratio.value, dc.knee.value, dc.attack.value, dc.release.value), mkG = gain(dB(-mkDb));
        n.connect(lo1); lo1.connect(lo2); lat.delayTime.value = Math.round(0.006 * rate) / rate; lo2.connect(lat); lat.connect(sum); n.connect(hi1); hi1.connect(hi2); hi2.connect(dc); dc.connect(mkG); mkG.connect(sum); n = sum;
      }
      if (p.comp) { const c = ctx.createDynamicsCompressor(); c.threshold.value = p.comp.thr; c.ratio.value = p.comp.ratio; c.knee.value = 6; c.attack.value = 0.012; c.release.value = 0.18; add(c); }
    }
    const vg = add(gain(o.vg)); vg.connect(out);
    if (o.rev > 0) { const pre = ctx.createDelay(0.1), hp = bq('highpass', 300, 0.707), cv = ctx.createConvolver(), lp = bq('lowpass', 7000, 0.707), rg = gain(o.rev); pre.delayTime.value = 0.025; cv.buffer = impulse(ctx, 1.6); vg.connect(pre); pre.connect(hp); hp.connect(cv); cv.connect(lp); lp.connect(rg); rg.connect(out); }
    if (o.dly > 0) { const d = ctx.createDelay(2), f1 = bq('highpass', 400, 0.707), f2 = bq('lowpass', 4000, 0.707), fb = gain(0.3), dg = gain(o.dly); d.delayTime.value = o.dt; vg.connect(d); d.connect(f1); f1.connect(f2); f2.connect(fb); fb.connect(d); f2.connect(dg); dg.connect(out); }
    v.start(vs); return ctx.startRendering();
  }

  // --- سلامت‌سنجی خروجی رندر: روی بعضی دستگاه‌ها یکی از نودهای WebAudio ممکن است سکوت یا NaN بدهد ---
  function stat(buf) { let pk = 0, bad = 0; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = d[i]; if (v - v !== 0) { bad++; continue; } const a = v < 0 ? -v : v; if (a > pk) pk = a; } } return { pk, bad }; }
  function healthy(buf, refDb) { const s = stat(buf); if (s.bad || s.pk > 100) return false; if (refDb == null) return true; const r = activeRms(buf); return r > refDb - 15 && r < refDb + 25; }
  const dbTxt = (x) => (x <= -59 ? '-∞' : x.toFixed(1));
  const fmtBuf = (b) => b.sampleRate + ' Hz، ' + (b.numberOfChannels > 1 ? 'استریو' : 'مونو') + '، ' + b.duration.toFixed(1) + ' ثانیه، RMS ' + dbTxt(activeRms(b)) + ' dBFS';
  function scale(buf, g) { if (g === 1) return; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= g; } }
  function shiftLeft(buf, sh) { if (sh > 0) for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); d.copyWithin(0, sh); d.fill(0, Math.max(0, d.length - sh)); } } // جبران تأخیر ۶ms پیش‌نگاهِ کمپرسورها
  const latSamples = (pv, rate) => ((pv && pv.ess ? 1 : 0) + (pv && pv.comp ? 1 : 0)) * Math.round(0.006 * rate);
  function sumInto(dst, src) { const n = Math.min(dst.length, src.length); for (let c = 0; c < dst.numberOfChannels; c++) { const a = dst.getChannelData(c), b = src.getChannelData(Math.min(c, src.numberOfChannels - 1)); for (let i = 0; i < n; i++) { let x = a[i], y = b[i]; if (x - x !== 0) x = 0; if (y - y !== 0) y = 0; a[i] = x + y; } } }

  async function build() {
    const { beat, vocal } = window.BeatStudio.getBuffers(); if (!beat || !vocal || busy) return;
    busy = true; $('smartBuild').disabled = true; abStop();
    try {
      const SA = window.StudioAnalysis, bg = Number($('beatGain').value), vs = Number($('vocalGain').value), off = Number($('vocalOffset').value);
      status('تحلیل وکال…'); const vr = await SA.vocalReport(vocal);
      status('تحلیل بیت…'); const br = await SA.beatReport(beat);
      const { p, notes } = plan(vr, br, bg), vIn = p.nr ? expander(vocal, p.nr.thr, p.nr.red) : vocal, warn = [];
      const rawRms = activeRms(vIn), rawDb = rawRms <= -59 ? null : rawRms;
      // ۱) رندر خشکِ وکال برای تنظیم سطح؛ اگر خروجی ناسالم بود، مرحله‌ی مشکوک (De-Esser ← کمپرسور ← همه‌ی فیلترها) کنار گذاشته می‌شود
      status('تنظیم سطح وکال…');
      const variants = [[null, p], ['De-Esser', Object.assign({}, p, { ess: 0 })], ['کمپرسور و De-Esser', Object.assign({}, p, { ess: 0, comp: null })], ['EQ و فیلترها', null]];
      let pv = null, dry = null;
      for (let k = 0; k < variants.length; k++) {
        const [name, cand] = variants[k], d = await render(vIn, null, { p: cand, vg: 1, off: 0, rev: 0, dly: 0 });
        if (k === variants.length - 1 || healthy(d, rawDb)) { pv = cand; dry = d; if (k) warn.push('هشدار: ' + variants[k][0] + ' روی این دستگاه خروجی خراب/ساکت می‌داد و کنار گذاشته شد.'); break; }
      }
      const dryLufs = SA.lufs ? await SA.lufs(dry).catch(() => null) : null; // هم‌واحد با لودنس بیت (BS.1770، استریو)
      p.vg = clamp(p.target - (dryLufs != null && dryLufs > -69 ? dryLufs : activeRms(dry) + 3), -12, 12); notes.push('سطح وکال نسبت به بیت ' + (p.vg > 0 ? '+' : '') + p.vg.toFixed(1) + ' dB تنظیم شد.');
      const dt = p.bpm ? 60 / p.bpm * 0.75 : 0.375; let rev = Number($('smartRev').value) / 100, dly = Number($('smartDly').value) / 100;
      status('رندر میکس ساده…'); const plain = await render(vocal, beat, { p: null, bg, vg: vs, off, rev: 0, dly: 0 });
      // ۲) میکس هوشمند: بیت و وکال جدا رندر می‌شوند و در جاوااسکریپت جمع می‌شوند تا بتوانیم وجود وکال را اندازه بگیریم
      const rate = beat.sampleRate, dur = Math.max((off < 0 ? -off : 0) + beat.duration, (off > 0 ? off : 0) + vocal.duration) + 2, vgLin = dB(p.vg) * vs, refV = rawDb == null || vgLin < 0.02 ? null : rawDb + 20 * Math.log10(vgLin);
      status('رندر بیت…'); const smart = await render(null, beat, { p, bg, off, dur, rate });
      status('رندر وکال…'); let vStem = await render(vIn, null, { p: pv, vg: vgLin, off, rev, dly, dt, dur, rate });
      if (!healthy(vStem, refV) && (rev > 0 || dly > 0)) { rev = 0; dly = 0; warn.push('هشدار: ریورب/دیلی روی این دستگاه خروجی خراب/ساکت می‌داد و کنار گذاشته شد.'); vStem = await render(vIn, null, { p: pv, vg: vgLin, off, rev, dly, dt, dur, rate }); }
      if (!healthy(vStem, refV) && pv) { pv = null; warn.push('هشدار: زنجیره‌ی پردازش وکال ناسالم بود؛ وکال بدون EQ/کمپرسور وارد میکس شد.'); vStem = await render(vIn, null, { p: null, vg: vgLin, off, rev, dly, dt, dur, rate }); }
      const lat = latSamples(pv, rate); shiftLeft(vStem, lat); const vR = activeRms(vStem), bR = activeRms(smart); sumInto(smart, vStem); vStem = null;
      const g1 = guard(plain), g2 = guard(smart); if (g2 < 0) notes.push('برای جلوگیری از کلیپ، سطح کل ' + g2.toFixed(1) + ' dB کم شد.');
      warn.forEach((t) => notes.push(t));
      notes.push('تشخیص — وکال: ' + fmtBuf(vocal)); notes.push('تشخیص — بیت: ' + fmtBuf(beat));
      notes.push('تشخیص — در میکس: RMS وکال ' + dbTxt(vR) + ' dBFS، بیت ' + dbTxt(bR) + ' dBFS' + (vR <= -59 && rawDb != null && vgLin >= 0.02 ? ' ← وکال در میکس ساکت است!' : '') + '.');
      last = { plain, smart, cfg: { vIn, pv, lat, vgLin, off, rev, dly, dt, dur, rate, gLin: g2 < 0 ? dB(g2) : 1 } }; showNotes(notes);
      ['smartPlayOrig', 'smartPlayMix', 'smartPlayVoc', 'smartWav', 'smartMp3', 'smartToMaster'].forEach((id) => { $(id).disabled = false; });
      status('آماده است. با دو دکمه‌ی پخش، قبل و بعد را مقایسه کن (ممکن است سطح دو نسخه اندکی فرق کند).');
    } catch (e) { status('ساخت میکس انجام نشد: ' + e.message); }
    finally { busy = false; $('smartBuild').disabled = false; }
  }
  async function soloVocal() { // فقط وکالِ پردازش‌شده (با همان ریورب/دیلی و همان کاهش سطح)، برای جداکردن مشکل میکس از مشکل پخش
    if (!last || busy) return; busy = true; $('smartPlayVoc').disabled = true;
    try {
      if (!last.voc) { status('رندر وکال تنها…'); const c = last.cfg; last.voc = await render(c.vIn, null, { p: c.pv, vg: c.vgLin, off: c.off, rev: c.rev, dly: c.dly, dt: c.dt, dur: c.dur, rate: c.rate }); shiftLeft(last.voc, c.lat); scale(last.voc, c.gLin); }
      status('در حال پخش وکال تنها…'); abPlay('voc');
    } catch (e) { status('پخش وکال تنها انجام نشد: ' + e.message); }
    finally { busy = false; $('smartPlayVoc').disabled = !last; }
  }
  function showNotes(notes) { const el = $('smartReport'); el.textContent = ''; notes.forEach((t) => { const d = document.createElement('div'); d.textContent = '• ' + t; el.append(d); }); }

  const ab = { ctx: null, src: null, pos: 0, t0: 0, which: null };
  function abStop() { if (ab.src) { ab.pos += ab.ctx.currentTime - ab.t0; try { ab.src.stop(); } catch (_) { } ab.src = null; } $('smartStop').disabled = true; }
  function abPlay(which) {
    if (!last) return; if (ab.src) abStop();
    ab.ctx = ab.ctx || (typeof window.getSharedAudioContext === 'function' && window.getSharedAudioContext()) || new (window.AudioContext || window.webkitAudioContext)(); if (ab.ctx.state === 'suspended') ab.ctx.resume();
    const s = ab.ctx.createBufferSource(); s.buffer = last[which]; s.connect(ab.ctx.destination); if (ab.pos >= s.buffer.duration) ab.pos = 0;
    s.start(0, ab.pos); ab.t0 = ab.ctx.currentTime; ab.src = s; $('smartStop').disabled = false;
    s.onended = () => { if (ab.src === s) { ab.src = null; ab.pos = 0; $('smartStop').disabled = true; } };
  }
  async function save(blob, name) { // اپ اندروید: Filesystem+Share؛ وب: دانلود
    if (typeof window.deliverBlob === 'function') return window.deliverBlob(blob, name, status);
    const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function mp3Blob(buf, kbps) {
    if (![32000, 44100, 48000].includes(buf.sampleRate)) throw new Error('نرخ نمونه‌برداری ' + buf.sampleRate + ' برای MP3 پشتیبانی نمی‌شود؛ بیت ۴۴٫۱ یا ۴۸ کیلوهرتز بده.');
    if (!window.lamejs) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = './js/vendor/lame.min.js'; s.onload = res; s.onerror = () => rej(new Error('کتابخانه lamejs پیدا نشد؛ npm install و سپس npm run build را اجرا کن.')); document.head.append(s); });
    const nc = Math.min(2, buf.numberOfChannels), enc = new window.lamejs.Mp3Encoder(nc, buf.sampleRate, kbps), L = buf.getChannelData(0), R = nc > 1 ? buf.getChannelData(1) : null, B = 1152 * 40, parts = [];
    const toI = (d, a, e) => { const o = new Int16Array(e - a); for (let i = a; i < e; i++) { const s = d[i] > 1 ? 1 : d[i] < -1 ? -1 : d[i]; o[i - a] = s < 0 ? s * 32768 : s * 32767; } return o; };
    for (let i = 0, k = 0; i < L.length; i += B, k++) {
      const e = Math.min(L.length, i + B), m = R ? enc.encodeBuffer(toI(L, i, e), toI(R, i, e)) : enc.encodeBuffer(toI(L, i, e)); if (m.length) parts.push(new Uint8Array(m));
      if (k % 8 === 0) { status('کدگذاری MP3… ' + Math.round(i / L.length * 100) + '٪'); await new Promise((r) => setTimeout(r)); }
    }
    const f = enc.flush(); if (f.length) parts.push(new Uint8Array(f)); return new Blob(parts, { type: 'audio/mpeg' });
  }

  $('smartBuild').addEventListener('click', build);
  $('smartPlayOrig').addEventListener('click', () => abPlay('plain')); $('smartPlayMix').addEventListener('click', () => abPlay('smart')); $('smartPlayVoc').addEventListener('click', soloVocal); $('smartStop').addEventListener('click', abStop);
  $('smartWav').addEventListener('click', async () => { if (!last) return; try { await save(window.BeatStudio.wavBlob(last.smart, 1), 'smart-mix.wav'); status('WAV آماده شد.'); } catch (e) { status('ذخیره‌ی WAV انجام نشد: ' + e.message); } });
  $('smartToMaster').addEventListener('click', () => {
    if (!last || busy) return; abStop();
    const b = last.smart, L = b.getChannelData(0), R = b.numberOfChannels > 1 ? b.getChannelData(1) : L;
    if (typeof window.sendToMaster === 'function' && window.sendToMaster(L, R, b.sampleRate, 'smart-mix')) status('میکس به تب مستر فرستاده شد.'); else status('ارسال به مستر انجام نشد.');
  });
  $('smartMp3').addEventListener('click', async () => { if (!last || busy) return; busy = true; try { await save(await mp3Blob(last.smart, 192), 'smart-mix.mp3'); status('MP3 (۱۹۲kbps) آماده شد.'); } catch (e) { status('خروجی MP3 انجام نشد: ' + e.message); } finally { busy = false; } });
  [['smartRev', 'smartRevOut'], ['smartDly', 'smartDlyOut']].forEach(([i, o]) => $(i).addEventListener('input', () => { $(o).textContent = $(i).value + '%'; }));
  const reset = () => { abStop(); last = null; ['smartPlayOrig', 'smartPlayMix', 'smartPlayVoc', 'smartWav', 'smartMp3', 'smartToMaster'].forEach((b) => { $(b).disabled = true; }); };
  ['beatFile', 'vocalFile'].forEach((id) => $(id).addEventListener('change', reset)); window.addEventListener('studio:beat-changed', reset);
})();
