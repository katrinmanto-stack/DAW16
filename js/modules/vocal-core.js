const V = { fs: 44100, L: null, R: null, name: '', info: null, midi: null, hL: null, hR: null, tracks: null, trackVoices: [], bufA: null, bufB: null, bufT: null, tL: null, tR: null, tOut: null, tStats: null, custom: new Array(24).fill(0), tShift: 0, hTuned: false, which: 'A', playing: false, startAt: 0, offset: 0, dur: 0, src: null, gain: null, raf: 0, busy: false, gA: 1, gB: 1, gT: 1 };
const VOICES = [
  { id: 't3u', name: 'سوم بالا', steps: 2, level: -4, pan: -0.4 },
  { id: 't5u', name: 'پنجم بالا', steps: 4, level: -6, pan: 0.4 },
  { id: 't3d', name: 'سوم پایین', steps: -2, level: -5, pan: 0.5 },
  { id: 'o8d', name: 'اکتاو پایین', semis: -12, level: -7, pan: -0.2 },
  { id: 'o8u', name: 'اکتاو بالا', semis: 12, level: -9, pan: 0.2 }
];
const VSETS = [
  { name: 'دوصدایی', on: ['t3u'] },
  { name: 'سه‌صدایی', on: ['t3u', 't5u'] },
  { name: 'کر پهن', on: ['t3u', 't3d', 'o8d'] },
  { name: 'دوبله اکتاو', on: ['o8d'] }
];
const setVStatus = (t, p, only) => { // only: 'v' یا 't' برای نوشتن فقط در همان زبانه؛ بدون آن در هر دو (بارگذاری وکال)
  for (const pre of ['v', 't']) {
    if (only && only !== pre) continue;
    $(pre + 'Status').textContent = t || ''; if (typeof p === 'number') $(pre + 'Prog').style.width = Math.round(p * 100) + '%';
  }
};
const setHStatus = (t, p) => setVStatus(t, p, 'v'), setTStatus = (t, p) => setVStatus(t, p, 't');
const vBoth = (suf, fn) => { for (const pre of ['v', 't']) { const e = $(pre + suf); if (e) fn(e); } }; // عنصرهای هم‌نام در دو زبانه (vName و tName ...)
const noteName = (m) => NOTES_UI[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
const makeBufFs = (L, R, fs) => { const c = getCtx(); if (!c) return null; const b = c.createBuffer(2, L.length, fs); b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b; };
const rmsOf = (L, R) => { let s = 0; for (let i = 0; i < L.length; i += 2) s += L[i] * L[i] + R[i] * R[i]; return Math.sqrt(s / Math.max(1, L.length)) + 1e-9; };

function vOut(id, txt) { const o = $(id); if (o) o.textContent = txt.replace('-', '−'); }
function vSyncOutputs() {
  vOut('vTuneO', parseFloat($('vTune').value).toFixed(2)); vOut('vHumanO', parseFloat($('vHuman').value).toFixed(2)); vOut('vSoftO', parseFloat($('vSoft').value).toFixed(2));
  vOut('vLeadDbO', parseFloat($('vLeadDb').value).toFixed(1) + ' dB'); $('vLeadDb').disabled = !$('vLead').checked;
  for (const v of VOICES) {
    vOut('vv_' + v.id + '_lvO', parseFloat($('vv_' + v.id + '_lv').value).toFixed(1) + ' dB');
    const pn = parseFloat($('vv_' + v.id + '_pn').value); vOut('vv_' + v.id + '_pnO', Math.abs(pn) < 0.05 ? 'وسط' : (pn < 0 ? 'چپ ' : 'راست ') + Math.round(Math.abs(pn) * 100) + '٪');
    $('vv_' + v.id).classList.toggle('off', !$('vv_' + v.id + '_on').checked);
  }
}
function vMarkDirty() { if (V.hL) $('vDirty').hidden = false; }
function readVoices() {
  const human = parseFloat($('vHuman').value), out = [];
  for (const v of VOICES) {
    if (!$('vv_' + v.id + '_on').checked) continue;
    const i = out.length;
    const o = { id: v.id, level: parseFloat($('vv_' + v.id + '_lv').value), pan: parseFloat($('vv_' + v.id + '_pn').value), delay: human * (8 + 7 * i), detune: human * (4 + 2 * i) };
    if (v.steps !== undefined) o.steps = v.steps; else o.semis = v.semis;
    out.push(o);
  }
  return out;
}
const vKey = () => ({ tonic: $('vTonic').value | 0, minor: $('vMode').value === 'min' });

/* ---------- اتوتیون: نت‌های مجاز (۲۴ خانه ربع‌پرده، همان قاعده dsp6) ---------- */
const QT_UI = { maj: [0, 4, 8, 10, 14, 18, 22], min: [0, 4, 6, 10, 14, 16, 20], shur: [0, 3, 6, 10, 14, 16, 20] };
function currentAllowed() {
  const sc = $('vTuneScale').value, key = vKey(), a = new Array(24).fill(0);
  if (sc === 'chromatic') { for (let k = 0; k < 24; k += 2) a[k] = 1; return a; }
  if (sc === 'quarter') return a.fill(1);
  if (sc === 'custom') return V.custom.slice();
  for (const q of QT_UI[sc === 'follow' ? (key.minor ? 'min' : 'maj') : 'shur']) a[(q + key.tonic * 2) % 24] = 1;
  return a;
}
const tuneOffset = () => parseFloat($('vTuneRef').value) / 100;
const TUNE_MODELS = [
  { id: 'natural', name: 'طبیعی', desc: 'اصلاح نامحسوس، ویبراتو حفظ می‌شود', scale: 'follow', amt: 0.8, speed: 130, vib: 1, note: 'نزدیک‌ترین حالت به صدای خام. برای وکالی که فقط چند نتش کمی کج است.' },
  { id: 'pop', name: 'پاپ مدرن', desc: 'صاف و براق، اصلاح کمی شنیده می‌شود', scale: 'follow', amt: 1, speed: 35, vib: 0.5, note: 'صدای صاف و مدرن پاپ. ویبراتو کم می‌شود و نت‌ها سریع روی پله می‌نشینند.' },
  { id: 'rnb', name: 'R&B', desc: 'نرم و سُرخورنده، ویبراتو زنده', scale: 'follow', amt: 0.9, speed: 95, vib: 1, note: 'اصلاح نرم با سُر خوردن بین نت‌ها و ویبراتوی کامل. برای ملودی‌های کشیده.' },
  { id: 'trap', name: 'ترپ / رباتی (لیزری)', desc: 'پرش پله‌ای و فوری، افکت واضح', scale: 'follow', amt: 1, speed: 0, vib: 0, note: 'افکت عمدی لیزری: هر نت فوراً روی پله می‌پرد و ویبراتو حذف می‌شود. اگر گام آهنگ اشتباه تشخیص داده شده باشد، خیلی بد شنیده می‌شود، پس اول گام را چک کن.' },
  { id: 'iran', name: 'ایرانی (شور و ربع‌پرده)', desc: 'نت‌های شور با کرن، اصلاح ملایم', scale: 'shur', amt: 0.7, speed: 150, vib: 1, note: 'نت اصلی را روی نت شاهد دستگاه بگذار. شور اینجا تقریبی است. اگر نتی درست ننشست، «انتخاب دستی» را بزن و ربع‌پرده‌ها را خودت بچین.' }
];
const MODEL_NOTE_DEFAULT = 'یک مدل را انتخاب کن تا همه تنظیمات زیر برایت چیده شود. بعد می‌توانی هرکدام را دستی تغییر بدهی.';
const VOICE_PRESETS = [
  { name: 'بدون تغییر', form: 0, shift: 0 },
  { name: 'دخترانه', form: 3.5, shift: 3 },
  { name: 'پسرانه', form: -3, shift: -3 },
  { name: 'غول', form: -6, shift: -5 }
];
function vRefreshKeys() {
  const al = currentAllowed();
  if ($('vTuneScale').value !== 'custom') V.custom = al.slice(); // «انتخاب دستی» از آخرین مجموعه شروع می‌شود
  for (let k = 0; k < 24; k++) $('vk' + k).setAttribute('aria-pressed', String(!!al[k]));
}
const sgn = (v) => (v > 0 ? '+' : '') + v;
function vSyncTune() {
  vOut('vTuneAmtO', Math.round(parseFloat($('vTuneAmt').value) * 100) + '%'); vOut('vTuneSpeedO', Math.round($('vTuneSpeed').value) + ' ms');
  vOut('vTuneVibO', Math.round(parseFloat($('vTuneVib').value) * 100) + '%'); vOut('vTuneRefO', sgn(parseFloat($('vTuneRef').value)) + ' سنت');
  const f = parseFloat($('vTuneForm').value), sh = parseFloat($('vTuneShift').value);
  vOut('vTuneFormO', sgn(f) + ' نیم‌پرده'); vOut('vTuneShiftO', sgn(sh) + ' نیم‌پرده');
  vRefreshKeys();
  const sc = $('vTuneScale').value, amt = parseFloat($('vTuneAmt').value), sp = parseFloat($('vTuneSpeed').value), vb = parseFloat($('vTuneVib').value);
  let active = null;
  for (const m of TUNE_MODELS) {
    const on = m.scale === sc && Math.abs(m.amt - amt) < 1e-6 && m.speed === sp && Math.abs(m.vib - vb) < 1e-6, b = $('tm_' + m.id);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); if (on) active = m;
  }
  $('tModelNote').textContent = active ? active.note : MODEL_NOTE_DEFAULT;
  VOICE_PRESETS.forEach((v, i) => $('tv_' + i).setAttribute('aria-pressed', String(Math.abs(v.form - f) < 1e-6 && v.shift === sh)));
}
function vTuneMarkDirty() { if (V.tL) $('vTuneDirty').hidden = false; }
function vKeyChanged() { // گام آهنگ عوض شد: هم‌صداها همیشه، اتوتیون فقط وقتی نت‌ها از گام می‌آیند
  vSyncTune(); vSyncOutputs(); vMarkDirty();
  if (['follow', 'shur'].includes($('vTuneScale').value)) vTuneMarkDirty();
}
function vSyncKeySel(from) { // دو جفت منوی گام در دو زبانه همیشه یکی‌اند
  const [a, b] = from === 't' ? ['t', 'v'] : ['v', 't'];
  $(b + 'Tonic').value = $(a + 'Tonic').value; $(b + 'Mode').value = $(a + 'Mode').value;
}
function vSetWhich(w) { // نسخه پخش‌شونده در هر دو زبانه
  V.which = w;
  $('vabA').checked = w === 'A'; $('vabT').checked = w === 'T'; $('vabB').checked = w === 'B';
  $('tvA').checked = w === 'A'; $('tvT').checked = w === 'T';
}
function vUpdateButtons() {
  const sel = vOutSel(), hasT = !!V.tL;
  $('vSave').disabled = !sel; $('vToMaster').disabled = !sel;
  $('vabT').disabled = !hasT; $('vabB').disabled = !V.hL; $('vUseTuned').disabled = !hasT; $('tvT').disabled = !hasT;
  $('tSave').disabled = !hasT; $('tToMaster').disabled = !hasT; $('tToHarmony').disabled = !(hasT && V.info);
  const nm = sel ? (V.which === 'T' ? ' (اصلاح‌شده)' : ' (با هم‌صدا)') : '';
  $('vSave').textContent = 'ذخیره WAV' + nm; $('vToMaster').textContent = 'ارسال به مسترینگ' + nm;
}
function vOutSel() { // نسخه‌ای که پخش می‌شود همان است که ذخیره یا به مسترینگ فرستاده می‌شود
  if (V.which === 'T' && V.tL) return tuneSel();
  if (V.which === 'B' && V.hL) return { L: V.hL, R: V.hR, suffix: $('vLead').checked ? '_harmony' : '_harmonies-only' };
  return null;
}
const tuneSel = () => (V.tL ? { L: V.tL, R: V.tR, suffix: '_tuned' } : null);

