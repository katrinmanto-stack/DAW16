/* ویرایش دستی نت‌ها: نت‌ها از مسیر پیچ جدا می‌شوند و هر نت را می‌شود نیم‌پرده‌نیم‌پرده بالا/پایین برد. اعمال با «اعمال اتوتیون». */
const NE = { info: null, notes: [], ov: new Map() };
function neSegment(info, fs) {
  const f0 = info.f0, hopT = info.hop / fs, minF = Math.max(2, Math.ceil(0.06 / hopT)), notes = [], midi = (f) => Math.round(69 + 12 * Math.log2(f / 440));
  const close = (a, b, m) => { if ((b - a + 1) * hopT >= 0.08) notes.push({ a, b, m }); };
  for (let f = 0; f < f0.length;) {
    if (!(f0[f] > 0)) { f++; continue; }
    let g = f; while (g + 1 < f0.length && f0[g + 1] > 0) g++;
    let a = f, cur = midi(f0[f]), pend = null, ps = 0, cnt = 0;
    for (let i = f + 1; i <= g; i++) {
      const r = midi(f0[i]);
      if (r === cur) pend = null;
      else if (pend !== null && r === pend) { if (++cnt >= minF) { close(a, ps - 1, cur); a = ps; cur = pend; pend = null; } }
      else { pend = r; ps = i; cnt = 1; }
    }
    close(a, g, cur); f = g + 1;
  }
  return notes;
}
function noteOverrides() { return NE.info === V.info ? [...NE.ov].map(([i, m]) => ({ a: NE.notes[i].a, b: NE.notes[i].b, m })) : []; }
function neBuild() {
  if (!V.info) { $('nEdInfo').textContent = 'ابتدا وکال را بارگذاری و تحلیل کن.'; return; }
  NE.info = V.info; NE.ov = new Map(); NE.notes = neSegment(V.info, V.fs);
  const box = $('nEdList'), hopT = V.info.hop / V.fs; box.textContent = '';
  NE.notes.forEach((n, i) => {
    const row = document.createElement('div'), lab = document.createElement('span'); row.className = 'row small'; lab.style.flex = '1';
    const upd = () => { lab.textContent = (i + 1) + '. ' + ltr(noteName(n.m)) + ' · ' + (n.a * hopT).toFixed(1) + 's' + (NE.ov.has(i) ? ' ← ' + ltr(noteName(NE.ov.get(i))) : ''); };
    const mk = (txt, d) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'small'; b.textContent = txt; b.addEventListener('click', () => { const t = (NE.ov.has(i) ? NE.ov.get(i) : n.m) + d; if (t === n.m) NE.ov.delete(i); else NE.ov.set(i, t); upd(); vTuneMarkDirty(); }); return b; };
    row.append(lab, mk('−', -1), mk('+', 1)); box.append(row); upd();
  });
  $('nEdInfo').textContent = NE.notes.length + ' نت پیدا شد. هر نت را بالا/پایین ببر و بعد «اعمال اتوتیون» را بزن؛ نت‌های ویرایش‌شده دقیقاً به همان نت می‌روند و مستقل از گام مجاز هستند (حداکثر ۱۲ نیم‌پرده).';
}
$('nEdOpen').addEventListener('click', neBuild);
