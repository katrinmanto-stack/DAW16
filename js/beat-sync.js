/* هماهنگ‌سازی بیت با وکال: پیشنهاد تمپو و گام، سپس تغییر تمپو/گام بیت در Worker جدا (برگشت‌پذیر) */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const status = (t) => { $('syncStatus').textContent = t; }, val = (o) => (o && typeof o === 'object' ? o.bpm : o), keyName = (k) => (k ? names[k.tonic] + (k.minor ? ' مینور' : ' ماژور') : '—');
  let orig = null, srcBpm = null, busy = false;
  const lines = (arr) => { const el = $('syncReport'); el.textContent = ''; arr.forEach((t) => { const d = document.createElement('div'); d.textContent = '• ' + t; el.append(d); }); };

  async function suggest() {
    const { beat, vocal } = window.BeatStudio.getBuffers(); if (!beat || !vocal || busy) return;
    busy = true; $('syncSuggest').disabled = true;
    try {
      status('در حال تحلیل بیت و وکال…'); const SA = window.StudioAnalysis, src = orig ? orig.buffer : beat;
      const br = await SA.beatReport(src), v = await SA.vocal(vocal), bk = br.metrics.key, vk = v.pitch && v.pitch.key, vb = v.bpm, vB = val(vb), vC = (vb && vb.confidence) || 0, notes = [];
      srcBpm = br.metrics.bpm || null; let target = srcBpm;
      if (srcBpm && vB && vC >= 0.5) {
        let t = vB; while (t > srcBpm * 1.41) t /= 2; while (t < srcBpm / 1.41) t *= 2; const r = t / srcBpm;
        if (r < 0.8 || r > 1.25) notes.push('تمپوی وکال خیلی با بیت فاصله دارد؛ تغییر تمپو پیشنهاد نشد.');
        else if (Math.abs(r - 1) > 0.02) target = Math.round(t * 10) / 10;
      } else notes.push('تمپوی وکال با اطمینان کافی تشخیص داده نشد؛ تمپوی بیت دست‌نخورده ماند. اگر لازم است عدد را خودت بنویس.');
      let semis = 0;
      if (bk && vk) { let tv = vk.tonic; if (vk.minor && !bk.minor) tv = (tv + 3) % 12; else if (!vk.minor && bk.minor) tv = (tv + 9) % 12; semis = ((tv - bk.tonic + 18) % 12) - 6; }
      else notes.push('گام بیت یا وکال تشخیص داده نشد؛ جابه‌جایی گام را دستی بده.');
      if (Math.abs(semis) > 3) notes.push('جابه‌جایی بیش از ۳ نیم‌پرده رنگ صدای بیت را عوض می‌کند (حتی کیک و درام هم زیر یا بم می‌شوند). گوش بده و در صورت نیاز کمتر کن.');
      $('syncBpm').value = target || ''; $('syncSemis').value = semis;
      lines(['بیت: ' + (srcBpm ? srcBpm + ' BPM' : '—') + ' · ' + keyName(bk), 'وکال: ' + (vB ? Math.round(vB) + ' BPM (اطمینان ' + Math.round(vC * 100) + '٪)' : '—') + ' · ' + keyName(vk) + ' (تخمینی)', 'پیشنهاد: تمپو ' + (target || '—') + ' BPM، گام ' + (semis > 0 ? '+' : '') + semis + ' نیم‌پرده'].concat(notes));
      status('پیشنهاد آماده است؛ اعداد را بررسی کن و «اعمال روی بیت» را بزن.');
    } catch (e) { status('تحلیل انجام نشد: ' + e.message); }
    finally { busy = false; const b = window.BeatStudio.getBuffers(); $('syncSuggest').disabled = !(b.beat && b.vocal); }
  }

  function runWorker(buf, speed, semis, onp) {
    return new Promise((res, rej) => {
      const w = new Worker('./workers/sync-worker.js'), chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c).slice());
      w.onmessage = (e) => { const m = e.data; if (m.type === 'progress') onp(m.p); else { w.terminate(); if (m.type === 'error') rej(new Error(m.message)); else res(m.chs); } };
      w.onerror = (e) => { w.terminate(); rej(new Error(e.message || 'خطای پردازش')); };
      w.postMessage({ chs, fs: buf.sampleRate, speed, semis }, chs.map((c) => c.buffer));
    });
  }
  async function apply() {
    const { beat } = window.BeatStudio.getBuffers(); if (!beat || busy) return;
    busy = true; $('syncApply').disabled = true;
    try {
      const src = orig ? orig.buffer : beat, name = orig ? orig.name : window.BeatStudio.getNames().beat, tgt = Number($('syncBpm').value), semis = Math.round(Number($('syncSemis').value) || 0);
      if (!srcBpm && tgt) { status('در حال تشخیص تمپوی بیت…'); srcBpm = (await window.StudioAnalysis.beatReport(src)).metrics.bpm || null; }
      const speed = tgt && srcBpm ? tgt / srcBpm : 1;
      if (speed < 0.8 || speed > 1.25) throw new Error('تغییر تمپو باید بین ۸۰٪ و ۱۲۵٪ باشد (الان ' + Math.round(speed * 100) + '٪).');
      if (Math.abs(semis) > 6) throw new Error('جابه‌جایی گام باید بین ‎−۶ تا ‎+۶ نیم‌پرده باشد.');
      if (Math.abs(speed - 1) < 0.002 && !semis) throw new Error('تغییری برای اعمال وجود ندارد.');
      const chs = await runWorker(src, speed, semis, (p) => status('در حال پردازش بیت… ' + Math.round(p * 100) + '٪'));
      const out = new AudioBuffer({ numberOfChannels: chs.length, length: chs[0].length, sampleRate: src.sampleRate }); chs.forEach((c, i) => out.copyToChannel(c, i));
      orig = { buffer: src, name }; window.BeatStudio.setBeat(out, name + ' (هماهنگ‌شده)'); $('syncRestore').disabled = false;
      status('بیت هماهنگ شد (تمپو ' + Math.round(speed * 100) + '٪، گام ' + (semis > 0 ? '+' : '') + semis + '). برای مقایسه، پخش کن؛ با «برگرداندن بیت اصلی» برمی‌گردد.');
    } catch (e) { status('اعمال نشد: ' + e.message); }
    finally { busy = false; $('syncApply').disabled = !window.BeatStudio.getBuffers().beat; }
  }
  function restore() { if (!orig) return; window.BeatStudio.setBeat(orig.buffer, orig.name); orig = null; $('syncRestore').disabled = true; status('بیت اصلی برگردانده شد.'); }

  $('syncSuggest').addEventListener('click', suggest); $('syncApply').addEventListener('click', apply); $('syncRestore').addEventListener('click', restore);
  $('beatFile').addEventListener('change', () => { orig = null; srcBpm = null; $('syncRestore').disabled = true; }); // فایل بیت جدید انتخاب شد
})();
