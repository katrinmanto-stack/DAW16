const SHARE_DONE = 'فایل ساخته شد. در پنجره اشتراک‌گذاری محل ذخیره را انتخاب کن.';
function browserDownload(blob, name) { // فقط در مرورگر وب؛ در WebView اندروید دانلود با <a download> کار نمی‌کند
  const url = URL.createObjectURL(blob), el = document.createElement('a'); el.href = url; el.download = name;
  document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function deliverWav(L, R, fs, bits, dither, name, st) {
  st = st || setStatus;
  if (isNativeApp()) { await saveNativeWav(L, R, fs, bits, dither, asciiName(name) + '.wav', st); st(SHARE_DONE, 1); return; }
  st('در حال ساخت فایل WAV…', 0.3);
  const a = L.slice(), b = R.slice();
  const wav = await stage('ساخت WAV', () => callWorker({ cmd: 'encode', L: a, R: b, fs, bits, dither }, [a.buffer, b.buffer]));
  browserDownload(new Blob([wav], { type: 'audio/wav' }), name + '.wav');
  st('فایل WAV ساخته شد و دانلود می‌شود.', 1);
}
/* هر Blob (خروجی استودیو: WAV یا MP3): در اپ اندروید با Filesystem+Share، در وب با دانلود */
async function deliverBlob(blob, name, st) {
  st = st || setStatus;
  if (isNativeApp()) {
    const dot = name.lastIndexOf('.'), ext = dot > 0 ? name.slice(dot) : '', base = dot > 0 ? name.slice(0, dot) : name;
    await saveNativeBlob(blob, asciiName(base) + ext, st); st(SHARE_DONE, 1); return;
  }
  browserDownload(blob, name);
}
const safeBase = (n) => (n || 'track').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'track';
async function saveMaster() {
  if (!S.mL) return;
  const bits = document.querySelector('input[name="bits"]:checked').value | 0, dither = $('dither').checked;
  $('saveBtn').disabled = true;
  try {
    const base = S.isExample ? 'example' : safeBase(S.name);
    await deliverWav(S.mL, S.mR, S.fs, bits, dither, base + '_master');
  } catch (e) { setStatus(saveErrText(e), 0); }
  $('saveBtn').disabled = false;
}

/* ---- رویدادها ---- */
