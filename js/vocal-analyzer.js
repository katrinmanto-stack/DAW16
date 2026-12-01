/* Vocal/beat analysis UI. The heavy DSP runs in workers/studio-worker.js so the UI never freezes. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const names = ['دو', 'دو♯', 'ر', 'ر♯', 'می', 'فا', 'فا♯', 'سل', 'سل♯', 'لا', 'لا♯', 'سی'];
  let worker = null, jobId = 0; const jobs = new Map();
  function failWorker(instance, error) {
    if (worker === instance) worker = null;
    try { instance.terminate(); } catch (_) { /* already stopped */ }
    for (const [id, job] of jobs) { jobs.delete(id); job.rej(error); }
  }
  function ensureWorker() {
    if (worker) return worker;
    const instance = new Worker('./workers/studio-worker.js'); worker = instance;
    instance.onmessage = (ev) => {
      const m = ev && ev.data; if (!m || !Number.isInteger(m.id)) return;
      const j = jobs.get(m.id); if (!j) return;
      if (m.type === 'progress') { if (j.onp) { try { j.onp(m.p); } catch (_) { /* non-fatal UI callback */ } } return; }
      jobs.delete(m.id);
      if (m.type === 'done') j.res(m.result); else j.rej(new Error(m.message || 'خطای تحلیل'));
    };
    const fail = (e) => failWorker(instance, new Error((e && e.message) || 'ارتباط با موتور تحلیل قطع شد.'));
    instance.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); fail(e); };
    instance.onmessageerror = () => fail(new Error('پاسخ موتور تحلیل قابل خواندن نیست.'));
    return instance;
  }
  function run(cmd, buf, onp) { // کپی کانال‌ها منتقل می‌شود تا بافر اصلی پخش دست‌نخورده بماند
    return new Promise((res, rej) => {
      const a = new Float32Array(buf.getChannelData(0)), b = buf.numberOfChannels > 1 ? new Float32Array(buf.getChannelData(1)) : a.slice(), id = ++jobId;
      jobs.set(id, { res, rej, onp });
      try { ensureWorker().postMessage({ id, cmd, L: a, R: b, fs: buf.sampleRate }, [a.buffer, b.buffer]); }
      catch (error) { jobs.delete(id); rej(error instanceof Error ? error : new Error(String(error))); }
    });
  }
  const midiName = (m) => names[((m % 12) + 12) % 12] + ' ' + (Math.floor(m / 12) - 1);
  const keyName = (k) => names[k.tonic] + (k.minor ? ' مینور' : ' ماژور');
  const pct = (v) => Math.round(v * 100) + '٪';
  function render(r) {
    const cards = $('vocalAnalysis').querySelectorAll('.metric b'), p = r.pitch, bpm = r.bpm.bpm;
    if (!p.frames) {
      cards[0].textContent = 'نامشخص'; cards[1].textContent = 'نامشخص'; cards[2].textContent = bpm ? bpm + ' BPM' : 'نامشخص'; cards[3].textContent = 'داده کافی نیست';
      $('analysisNote').textContent = 'صدای وکال ممکن است خیلی کم، پرنویز، چندصدایی یا غیرملودیک باشد؛ تحلیل پیچ در این حالت قابل اتکا نیست.'; return;
    }
    cards[0].textContent = keyName(p.key) + ' (اطمینان ' + pct(p.key.confidence) + ')';
    cards[1].textContent = midiName(p.low) + ' تا ' + midiName(p.high);
    cards[2].textContent = bpm ? bpm + ' BPM (اطمینان ' + pct(r.bpm.confidence) + ')' : 'نامشخص';
    cards[3].textContent = p.devCents < 20 ? 'نسبتاً پایدار' : p.devCents < 32 ? 'متوسط' : 'متغیر';
    $('analysisNote').textContent = p.frames + ' فریم دارای پیچ تشخیص داده شد. میانگین فاصله از نزدیک‌ترین نیم‌پرده حدود ' + Math.round(p.devCents) + ' سنت است (مقدار کمتر یعنی کوک دقیق‌تر؛ ویبراتو و سرخوردن نت‌ها آن را بالا می‌برند). گام از روی نت‌های پرتکرار تخمین زده می‌شود و قطعی نیست.';
  }
  const LV = { ok: 'ok', warn: 'warn', bad: 'bad', info: 'info' };
  const num = (v, d = 1) => (isFinite(v) ? v.toFixed(d) : '—');
  function chip(label, val) { const s = document.createElement('span'); s.append(label + ' '); const b = document.createElement('b'); b.textContent = val; s.append(b); return s; }
  function showReport(el, chips, findings) { // فقط textContent: هیچ HTML خارجی وارد صفحه نمی‌شود
    el.textContent = '';
    const row = document.createElement('div'); row.className = 'chips'; chips.forEach((c) => row.append(chip(c[0], c[1]))); el.append(row);
    const order = { bad: 0, warn: 1, info: 2, ok: 3 };
    findings.slice().sort((a, b) => order[a.level] - order[b.level]).forEach((f) => {
      const d = document.createElement('div'); d.className = 'finding ' + (LV[f.level] || 'info'); d.append(f.text);
      if (f.conf != null) { const c = document.createElement('span'); c.className = 'conf'; c.textContent = 'اطمینان ' + f.conf + '٪'; d.append(c); }
      if (f.tip) { const t = document.createElement('span'); t.className = 'tip'; t.textContent = '← ' + f.tip; d.append(t); }
      el.append(d);
    });
  }
  function pitchFindings(p) {
    if (!p || !p.frames) return [];
    const out = [], kc = Math.min(0.7, p.key.confidence);
    if (p.devCents > 35) out.push({ level: 'warn', text: 'احتمال خارج‌خوانی: میانگین فاصله از نیم‌پرده حدود ' + Math.round(p.devCents) + ' سنت است.', tip: 'اتوتیون ملایم (سرعت کند) کمک می‌کند. ویبراتو و ربع‌پرده این عدد را بالا می‌برند.', conf: 0.5 });
    else out.push({ level: 'ok', text: 'کوک نسبتاً دقیق است (میانگین ' + Math.round(p.devCents) + ' سنت از نیم‌پرده).', tip: '', conf: 0.5 });
    if (p.offScale > 0.15) out.push({ level: 'warn', text: 'حدود ' + Math.round(p.offScale * 100) + '٪ نت‌ها خارج از گام تشخیص‌داده‌شده‌اند.', tip: 'گام را دستی در تب اتوتیون انتخاب کن؛ اگر آهنگ ایرانی است، ممکن است این‌ها فواصل دستگاه‌ها باشند.', conf: kc });
    return out;
  }
  let busy = false;
  async function analyze(setNote) {
    const { beat, vocal } = window.BeatStudio.getBuffers(); if (!vocal || busy) return null;
    busy = true; $('analyzeVocal').disabled = true; $('matchTracks').disabled = true;
    try {
      $('analysisNote').textContent = 'در حال تحلیل وکال…';
      const v = await run('vocal', vocal, (p) => { $('analysisNote').textContent = 'در حال تحلیل وکال… ' + Math.round(p * 100) + '٪'; });
      render(v);
      $('analysisNote').textContent = 'در حال ساخت گزارش کامل…';
      const rep = await run('vocalReport', vocal, (p) => { $('analysisNote').textContent = 'در حال ساخت گزارش کامل… ' + Math.round(p * 100) + '٪'; });
      render(v);
      const m = rep.metrics;
      showReport($('vocalReport'), [['پیک', num(m.peakDb) + ' dBFS'], ['RMS', num(m.activeRms) + ' dBFS'], ['SNR', num(m.snr, 0) + ' dB'], ['دینامیک', num(m.dr, 0) + ' dB'], ['کلیپ', String(m.clipRuns)]], rep.findings.concat(pitchFindings(v.pitch)));
      const b = beat ? (await run('bpm', beat)).bpm : { bpm: null, confidence: 0 };
      return { vocal: v.pitch, vocalBpm: v.bpm, beatBpm: b };
    } catch (e) { $('analysisNote').textContent = 'تحلیل انجام نشد: ' + e.message; return null; }
    finally { busy = false; $('analyzeVocal').disabled = !vocal; $('matchTracks').disabled = !(beat && vocal); }
  }
  $('detectInstruments').addEventListener('click', async () => {
    const { beat } = window.BeatStudio.getBuffers(); if (!beat || busy) return;
    busy = true; $('detectInstruments').disabled = true; const el = $('instReport');
    try {
      $('instNote').textContent = 'در حال تشخیص سازها…';
      const r = await run('instruments', beat, (p) => { $('instNote').textContent = 'در حال تشخیص سازها… ' + Math.round(p * 100) + '٪'; });
      el.textContent = '';
      r.items.forEach((it) => {
        const row = document.createElement('div'); row.className = 'inst' + (it.conf < 35 ? ' weak' : ''); row.title = it.why;
        const lb = document.createElement('span'); lb.className = 'lb'; lb.textContent = it.name;
        const bar = document.createElement('span'); bar.className = 'bar'; const fill = document.createElement('i'); fill.style.width = it.conf + '%'; bar.append(fill);
        const pc = document.createElement('span'); pc.className = 'pc'; pc.textContent = it.conf + '%';
        row.append(lb, bar, pc); el.append(row);
      });
      const n = document.createElement('div'); n.className = 'inst-note';
      const top = r.items.filter((i) => i.conf >= 55).map((i) => i.name);
      n.textContent = (top.length ? 'احتمالاً حاضر: ' + top.join('، ') + '. ' : 'هیچ ساز با اطمینان بالا تشخیص داده نشد. ') + r.note;
      el.append(n); $('instNote').textContent = 'تشخیص سازها کامل شد (فقط ۹۰ ثانیه‌ی میانی آهنگ بررسی می‌شود).';
    } catch (e) { $('instNote').textContent = 'تشخیص سازها انجام نشد: ' + e.message; }
    finally { busy = false; $('detectInstruments').disabled = false; }
  });
  $('analyzeBeat').addEventListener('click', async () => {
    const { beat } = window.BeatStudio.getBuffers(); if (!beat || busy) return;
    busy = true; $('analyzeBeat').disabled = true;
    try {
      $('beatNote').textContent = 'در حال تحلیل بیت…';
      const rep = await run('beatReport', beat, (p) => { $('beatNote').textContent = 'در حال تحلیل بیت… ' + Math.round(p * 100) + '٪'; });
      const m = rep.metrics;
      showReport($('beatReport'), [['لودنس', num(m.lufs) + ' LUFS'], ['پیک', num(m.peakDb) + ' dBFS'], ['PLR', num(m.plr) + ' dB'], ['همبستگی', num(m.corr, 2)], ['تمپو', m.bpm ? m.bpm + ' BPM' : '—'], ['گام', names[m.key.tonic] + (m.key.minor ? ' مینور' : ' ماژور')]], rep.findings);
      $('beatNote').textContent = 'تحلیل بیت کامل شد. همه‌ی مقادیر تخمینی‌اند و با گوش بررسی شوند.';
    } catch (e) { $('beatNote').textContent = 'تحلیل بیت انجام نشد: ' + e.message; }
    finally { busy = false; $('analyzeBeat').disabled = false; }
  });
  $('analyzeVocal').addEventListener('click', async () => { const r = await analyze(); if (r) window.__lastVocalAnalysis = r; });
  window.StudioAnalysis = { vocal: (b) => run('vocal', b), vocalReport: (b) => run('vocalReport', b), beatReport: (b) => run('beatReport', b), lufs: (b) => run('lufs', b).then((r) => r.lufs) };
  function runMix(vocal, beat, gains, onp) {
    return new Promise((res, rej) => {
      const cp = (b) => { const a = new Float32Array(b.getChannelData(0)); return [a, b.numberOfChannels > 1 ? new Float32Array(b.getChannelData(1)) : a.slice()]; };
      const [vl, vr] = cp(vocal), [bl, br] = cp(beat), id = ++jobId; jobs.set(id, { res, rej, onp });
      ensureWorker().postMessage({ id, cmd: 'mix', v: { L: vl, R: vr, fs: vocal.sampleRate }, b: { L: bl, R: br, fs: beat.sampleRate }, gains }, [vl.buffer, vr.buffer, bl.buffer, br.buffer]);
    });
  }
  let prevGains = null, sugg = null;
  const setSlider = (id, v) => { const el = $(id); el.value = v; if (typeof Event === 'function' && el.dispatchEvent) el.dispatchEvent(new Event('input')); };
  $('matchTracks').addEventListener('click', async () => {
    const { beat, vocal } = window.BeatStudio.getBuffers(); if (!beat || !vocal || busy) return;
    busy = true; $('matchTracks').disabled = true; $('applyGains').hidden = true; const el = $('matchReport');
    try {
      el.textContent = 'در حال بررسی تطبیق…';
      const gains = { vocal: Number($('vocalGain').value), beat: Number($('beatGain').value) };
      const r = await runMix(vocal, beat, gains, (p) => { el.textContent = 'در حال بررسی تطبیق… ' + Math.round(p * 100) + '٪'; });
      showReport(el, [['وکال به بیت', (r.metrics.diff >= 0 ? '+' : '') + num(r.metrics.diff) + ' LU'], ['لودنس وکال', num(r.metrics.lufsVocal) + ' LUFS'], ['لودنس بیت', num(r.metrics.lufsBeat) + ' LUFS']], r.findings);
      sugg = r.suggest; prevGains = null;
      if (sugg && sugg.vocalGain != null) { $('applyGains').textContent = 'اعمال پیشنهاد ولوم'; $('applyGains').hidden = false; }
    } catch (e) { el.textContent = 'بررسی تطبیق انجام نشد: ' + e.message; }
    finally { busy = false; $('matchTracks').disabled = false; }
  });
  $('applyGains').addEventListener('click', () => {
    if (!sugg) return;
    if (!prevGains) { prevGains = { v: $('vocalGain').value, b: $('beatGain').value }; setSlider('vocalGain', sugg.vocalGain); setSlider('beatGain', sugg.beatGain); $('applyGains').textContent = 'برگرداندن ولوم قبلی'; }
    else { setSlider('vocalGain', prevGains.v); setSlider('beatGain', prevGains.b); prevGains = null; $('applyGains').textContent = 'اعمال پیشنهاد ولوم'; }
  });
})();
