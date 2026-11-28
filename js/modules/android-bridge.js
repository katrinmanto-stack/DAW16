const isNativeApp = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
/* ---- WAV تکه‌تکه: کل فایل هیچ‌وقت یک‌جا در حافظه ساخته نمی‌شود (برای گوشی‌های با حافظه کم) ---- */
function wavHeader(N, fs, bits) {
  const bytes = bits / 8, dataLen = N * 2 * bytes, dv = new DataView(new ArrayBuffer(44));
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, fs, true); dv.setUint32(28, fs * 2 * bytes, true); dv.setUint16(32, 2 * bytes, true); dv.setUint16(34, bits, true);
  ws(36, 'data'); dv.setUint32(40, dataLen, true);
  return new Uint8Array(dv.buffer);
}
function pcmBlock(L, R, a, b, bits, dither, st) { // هم‌ارز دقیق encodeWav در Worker (همان دیدر TPDF و همان ترتیب نمونه‌ها)
  const bytes = bits / 8, out = new Uint8Array((b - a) * 2 * bytes), dv = new DataView(out.buffer), max = Math.pow(2, bits - 1) - 1, min = -max - 1;
  const rnd = () => { st.seed = (st.seed * 1664525 + 1013904223) >>> 0; return st.seed / 4294967296; };
  let o = 0;
  for (let n = a; n < b; n++) for (let c = 0; c < 2; c++) {
    let v = (c ? R[n] : L[n]) * max;
    if (dither) v += rnd() - rnd();
    v = Math.round(v); if (v > max) v = max; else if (v < min) v = min;
    if (bits === 16) { dv.setInt16(o, v, true); o += 2; } else { dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255); o += 3; }
  }
  return out;
}
function* wavChunks(L, R, fs, bits, dither) { // هر تکه مضرب ۳ بایت است (جز آخری) تا base64 هر تکه مستقل باشد
  const N = L.length, F = 49152, st = { seed: 123456789 }; let pend = wavHeader(N, fs, bits);
  for (let a = 0; a < N; a += F) {
    const blk = pcmBlock(L, R, a, Math.min(N, a + F), bits, dither, st), m = new Uint8Array(pend.length + blk.length);
    m.set(pend); m.set(blk, pend.length);
    const cut = m.length - (m.length % 3); pend = m.slice(cut); yield m.subarray(0, cut);
  }
  if (pend.length) yield pend;
}
const errMsg = (e) => String(e && (e.message || e.errorMessage) || e || '').slice(0, 160);
async function stage(label, fn) { // خطا را با نام مرحله برمی‌گرداند تا معلوم شود کجا خراب شده
  try { return await fn(); } catch (e) { const m = errMsg(e), x = new Error(label + ': ' + m); x.code = e && e.code; x.cancel = /cancel/i.test(m); x.stage = label; throw x; }
}
function saveErrText(e) {
  if (e && (e.cancel || e.code === 'declined' || /cancel/i.test(String(e.message)))) return 'ذخیره لغو شد.';
  const m = errMsg(e); return 'ذخیره انجام نشد. ' + (m ? ltr(m) : '') + (e && e.code ? ' ' + ltr('(' + e.code + ')') : '');
}
function asciiName(n) { // نام فایل در حافظه موقت اندروید فقط حروف لاتین، تا مشکل نام فارسی در FileProvider پیش نیاید
  const s = n.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+/, '');
  if (s === n) return n;
  const d = new Date(), t = String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  return (s || 'song') + '_' + t;
}
function getCapacitorPlugin(name) {
  const cap = window.Capacitor;
  if (!cap) throw new Error('محیط اندروید Capacitor شناسایی نشد.');
  // Capacitor 2/3/4 معمولاً پلاگین‌ها را از Plugins در دسترس می‌گذارد.
  const legacy = cap.Plugins && cap.Plugins[name];
  if (legacy) return legacy;
  // در بعضی نسخه‌ها/باندل‌ها پلاگین به‌صورت global ثبت شده است.
  const globalPlugin = window[name];
  if (globalPlugin) return globalPlugin;
  // در نسخه‌های جدید registerPlugin متعلق به runtime است؛ فقط اگر واقعاً موجود باشد.
  if (typeof cap.registerPlugin === 'function') {
    try { return cap.registerPlugin(name); } catch (_) {}
  }
  throw new Error('پلاگین ' + name + ' در WebView ثبت نشده است. نسخه Capacitor و نصب پلاگین را بررسی کن.');
}
/* نوشتن تکه‌تکه‌ی هر فایل (WAV، MP3 و ...) در حافظه موقت و باز کردن پنجره اشتراک‌گذاری.
   chunks می‌تواند generator همگام یا ناهمگام باشد؛ هر تکه (جز آخری) باید مضرب ۳ بایت باشد */
async function nativeSave(name, chunks, total, st) {
  st = st || setStatus;
  const FSY = getCapacitorPlugin('Filesystem'), SH = getCapacitorPlugin('Share');
  if (!FSY.writeFile || !FSY.appendFile || !FSY.getUri) throw new Error('رابط Filesystem ناقص است؛ متدهای writeFile/appendFile/getUri در دسترس نیستند.');
  if (!SH.share) throw new Error('رابط Share ناقص است؛ متد share در دسترس نیست.');
  try { // پاک‌کردن خروجی‌های قبلی حافظه موقت تا فضا پر نشود
    if (FSY.readdir && FSY.deleteFile) { const ls = await FSY.readdir({ path: '', directory: 'CACHE' }); for (const f of (ls.files || [])) { const n = f.name || f; if (/\.(wav|mp3)$/i.test(n) && n !== name) { try { await FSY.deleteFile({ path: n, directory: 'CACHE' }); } catch (_) {} } } }
  } catch (_) {}
  let done = 0, first = true;
  for await (const chunk of chunks) {
    const data = toB64(chunk);
    await stage('نوشتن فایل', () => first ? FSY.writeFile({ path: name, data, directory: 'CACHE' }) : FSY.appendFile({ path: name, data, directory: 'CACHE' }));
    first = false; done += chunk.length;
    st('در حال نوشتن فایل… ' + Math.round(done / total * 100) + '٪', 0.3 + 0.6 * done / total);
  }
  const uri = (await stage('آدرس فایل', () => FSY.getUri({ path: name, directory: 'CACHE' }))).uri;
  try { await stage('اشتراک‌گذاری', () => SH.share({ title: name, url: uri, dialogTitle: 'ذخیره یا ارسال فایل' })); }
  catch (e) { if (e.cancel) throw e; await stage('اشتراک‌گذاری (روش دوم)', () => SH.share({ title: name, files: [uri], dialogTitle: 'ذخیره یا ارسال فایل' })); }
}
function saveNativeWav(L, R, fs, bits, dither, name, st) {
  return nativeSave(name, wavChunks(L, R, fs, bits, dither), 44 + L.length * 2 * (bits / 8), st);
}
async function* blobChunks(blob) { // ۳×۹۸۳۰۴ بایت: مضرب ۳، پس base64 هر تکه مستقل است
  const CH = 3 * 98304;
  for (let a = 0; a < blob.size; a += CH) yield new Uint8Array(await blob.slice(a, a + CH).arrayBuffer());
}
function saveNativeBlob(blob, name, st) { return nativeSave(name, blobChunks(blob), Math.max(1, blob.size), st); }
