function wire() {
  $('fileIn').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('refIn').addEventListener('change', (e) => { loadRef(e.target.files[0]); e.target.value = ''; });
  for (const id of SLIDERS) $(id).addEventListener('input', () => { syncOutputs(); markDirty(); if (id === 'ceiling') drawWave(); });
  $('declip').addEventListener('change', markDirty);
  for (const r of document.querySelectorAll('input[name="satType"]')) r.addEventListener('change', markDirty);
  $('presetSave').addEventListener('click', saveMyPreset);
  $('presetName').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveMyPreset(); });
  $('mono').addEventListener('change', applyMono);
  $('masterBtn').addEventListener('click', runMaster);
  $('saveBtn').addEventListener('click', saveMaster);
  $('autoEq').addEventListener('click', () => { if (S.an) { setEq(suggestEqLocal()); markDirty(); } });
  $('playBtn').addEventListener('click', () => { if (S.playing) pausePlay(); else startPlay(); });
  $('abA').addEventListener('change', () => switchTo('A'));
  $('abB').addEventListener('change', () => switchTo('B'));
  $('match').addEventListener('change', updateMatchNote);
  wireReport();
  const wv = $('wave'); let drag = false;
  const at = (ev) => { const r = wv.getBoundingClientRect(); seekTo((ev.clientX - r.left) / r.width); };
  wv.addEventListener('pointerdown', (ev) => { drag = true; wv.setPointerCapture(ev.pointerId); at(ev); });
  wv.addEventListener('pointermove', (ev) => { if (drag) at(ev); });
  wv.addEventListener('pointerup', () => { drag = false; }); wv.addEventListener('pointercancel', () => { drag = false; });
  let dc = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dc++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { if (--dc <= 0) { dc = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('drop', (e) => { e.preventDefault(); dc = 0; document.body.classList.remove('dragging'); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) loadFile(f); });
  const redraw = () => { drawWave(); drawSpec(); drawLT(); drawSys(); if (typeof drawVocal === 'function') drawVocal(); };
  if (window.ResizeObserver) { const ro = new ResizeObserver(redraw); ro.observe($('wave')); ro.observe($('spec')); ro.observe($('lt')); ro.observe($('vpitch')); ro.observe($('tpitch')); } else window.addEventListener('resize', redraw);
  if (window.matchMedia) { const mq = matchMedia('(prefers-color-scheme: dark)'); (mq.addEventListener ? mq.addEventListener('change', redraw) : mq.addListener(redraw)); }
  new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
function start() {
  buildPresets(); applyPreset('streaming', true); syncOutputs(); loadMy(); renderMy(); wire(); initVocal(); initTabs();
  const directNote = () => { $('saveNote').textContent = isNativeApp() ? 'بعد از ساخت فایل، پنجره اشتراک‌گذاری باز می‌شود. از آن «ذخیره در فایل‌ها» یا ارسال را انتخاب کن. دیدر را فقط برای 16 بیت روشن کن.' : 'فایل WAV مستقیم دانلود می‌شود. دیدر را فقط برای 16 بیت روشن کن.'; };
  directNote();
  const fs = 44100, ex = synthExample(fs, 16);
  S.fs = fs; S.L = ex[0]; S.R = ex[1]; S.isExample = true; S.name = 'آهنگ نمونه';
  afterLoad().catch((e) => setStatus('خطا در راه‌اندازی: ' + e.message, 0));
}
// فِیدر: CSS خودش نمی‌داند مقدار لغزنده چقدر است؛ نسبت مقدار را در --pn می‌گذاریم تا مسیر پرشده تا دسته بیاید.
function paintFader(el) { const mn = Number(el.min) || 0, mx = el.max === '' ? 100 : Number(el.max), v = (Number(el.value) - mn) / ((mx - mn) || 1); el.style.setProperty('--pn', String(Math.max(0, Math.min(1, v)))); }
function paintFaders() { document.querySelectorAll('input[type="range"]').forEach(paintFader); if (window.knobsRefresh) window.knobsRefresh(); }
document.addEventListener('input', (e) => { if (e.target && e.target.type === 'range') paintFader(e.target); }, true);
document.addEventListener('click', () => setTimeout(paintFaders, 0), true); // پیش‌تنظیم‌ها و پیشنهادها مقدار را با کد عوض می‌کنند
paintFaders();
window.getSharedAudioContext = getCtx; // beat-engine از همین AudioContext استفاده می‌کند
window.decodeToBuffer = decodeToBuffer;  // دیکد با نرخ واقعی فایل (برای استودیوی بیت و وکال)
window.sendToMaster = (L, R, fs, name) => {  // استودیو ← مستر: میکس نهایی را (با کپی) به تب مستر می‌فرستد؛ همان مسیر «ارسال به مستر» وکال
  if (!L || !R || !L.length || L.length !== R.length || !(fs > 0)) return false;
  vPause(); stopPlay();
  S.fs = fs; S.L = Float32Array.from(L); S.R = Float32Array.from(R); S.name = safeBase(name || 'mix') + '.wav'; S.isExample = false;
  setView('master');
  afterLoad().catch((e) => setStatus('خطا: ' + (e && e.message ? e.message : ''), 0));
  return true;
};
window.deliverBlob = deliverBlob;        // ذخیره‌ی بومی در اندروید / دانلود در وب (برای استودیوی بیت و وکال)
start();
