function initVocal() {
  for (const id of ['vTonic', 'tTonic']) {
    const sel = $(id); sel.textContent = '';
    NOTES_UI.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; sel.appendChild(o); });
  }
  const box = $('vVoices'); box.textContent = '';
  for (const v of VOICES) {
    const d = document.createElement('div'); d.className = 'voice'; d.id = 'vv_' + v.id;
    const lb = document.createElement('label'); lb.className = 'check';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = 'vv_' + v.id + '_on'; cb.checked = v.id === 't3u';
    lb.append(cb, document.createTextNode(' ' + v.name)); d.appendChild(lb);
    for (const [k, lab, min, max, step, val] of [['lv', 'ولوم', -18, 0, 0.5, v.level], ['pn', 'جای استریو', -1, 1, 0.1, v.pan]]) {
      const c = document.createElement('div'); c.className = 'ctl';
      const l = document.createElement('label'); l.htmlFor = 'vv_' + v.id + '_' + k; l.textContent = lab;
      const o = document.createElement('output'); o.id = 'vv_' + v.id + '_' + k + 'O'; o.className = 'num'; o.htmlFor = l.htmlFor;
      const r = document.createElement('input'); r.type = 'range'; r.id = 'vv_' + v.id + '_' + k; r.min = min; r.max = max; r.step = step; r.value = val;
      c.append(l, o, r); d.appendChild(c);
    }
    box.appendChild(d);
  }
  const sets = $('vSets'); sets.textContent = '';
  for (const s of VSETS) { const b = document.createElement('button'); b.type = 'button'; b.textContent = s.name; b.addEventListener('click', () => { for (const v of VOICES) $('vv_' + v.id + '_on').checked = s.on.includes(v.id); vSyncOutputs(); vMarkDirty(); }); sets.appendChild(b); }
  // دکمه‌های نت‌ها: ردیف بالا نیم‌پرده‌ها، ردیف پایین ربع‌پرده‌ها (خانه فرد k بین نت (k-1)/2 و بعدی)
  for (const [boxId, odd] of [['vKeysMain', 0], ['vKeysQ', 1]]) {
    const box = $(boxId); box.textContent = '';
    for (let i = 0; i < 12; i++) {
      const k = i * 2 + odd, b = document.createElement('button'); b.type = 'button'; b.id = 'vk' + k; b.textContent = NOTES_UI[i] + (odd ? '+' : '');
      b.title = odd ? 'ربع‌پرده بالاتر از ' + NOTES_UI[i] : NOTES_UI[i]; b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { const cur = currentAllowed(); V.custom = cur; V.custom[k] = V.custom[k] ? 0 : 1; $('vTuneScale').value = 'custom'; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
      box.appendChild(b);
    }
  }
  const tm = $('tModels'); tm.textContent = '';
  for (const m of TUNE_MODELS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'preset'; b.id = 'tm_' + m.id; b.setAttribute('aria-pressed', 'false');
    const t = document.createElement('b'); t.textContent = m.name; const d = document.createElement('span'); d.textContent = m.desc; b.append(t, d);
    b.addEventListener('click', () => { $('vTuneScale').value = m.scale; $('vTuneAmt').value = m.amt; $('vTuneSpeed').value = m.speed; $('vTuneVib').value = m.vib; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
    tm.appendChild(b);
  }
  const tv = $('vTuneVoices'); tv.textContent = '';
  VOICE_PRESETS.forEach((v, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.id = 'tv_' + i; b.textContent = v.name; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => { $('vTuneForm').value = v.form; $('vTuneShift').value = v.shift; vSyncTune(); vTuneMarkDirty(); drawVocal(); });
    tv.appendChild(b);
  });
  vSyncOutputs(); vSyncTune();
  const aside = document.querySelector('#viewVocal aside'), tAside = document.querySelector('#viewTune aside');
  const onAside = (e, draw) => {
    if (e.target.name === 'vbits') return;
    if (e.target.id === 'vTonic' || e.target.id === 'vMode') { vSyncKeySel('v'); vKeyChanged(); } else { vSyncOutputs(); vMarkDirty(); }
    if (draw) drawVocal();
  };
  const onTune = (e, draw) => {
    if (e.target.name === 'tbits') return;
    if (e.target.id === 'tTonic' || e.target.id === 'tMode') { vSyncKeySel('t'); vKeyChanged(); } else { vSyncTune(); vTuneMarkDirty(); }
    if (draw) drawVocal();
  };
  aside.addEventListener('input', (e) => onAside(e, false)); aside.addEventListener('change', (e) => onAside(e, true));
  tAside.addEventListener('input', (e) => onTune(e, false)); tAside.addEventListener('change', (e) => onTune(e, true));
  $('vTuneBtn').addEventListener('click', vTune);
  $('vTuneAuto').addEventListener('click', () => {
    const t = V.info && V.info.tuning;
    if (!t || t.conf < 0.35) { $('vTuneNote').textContent = 'کوک مشخصی پیدا نشد. احتمالاً خواننده با ربع‌پرده می‌خواند یا وکال خیلی بی‌ثبات است. کوک مرجع را صفر نگه دار.'; return; }
    $('vTuneRef').value = clamp(Math.round(t.offset * 100), -50, 50); vSyncTune(); vTuneMarkDirty(); drawVocal();
  });
  for (const id of ['vIn', 'tIn']) $(id).addEventListener('change', (e) => { loadVocal(e.target.files[0]); e.target.value = ''; });
  $('vBuild').addEventListener('click', vBuild);
  for (const id of ['vPlay', 'tPlay']) $(id).addEventListener('click', () => { if (V.playing) vPause(); else vStart(); });
  for (const [id, w] of [['vabA', 'A'], ['vabT', 'T'], ['vabB', 'B'], ['tvA', 'A'], ['tvT', 'T']]) $(id).addEventListener('change', () => vSwitch(w));
  $('vMatch').addEventListener('change', () => { $('tMatch').checked = $('vMatch').checked; vApplyGain(); });
  $('tMatch').addEventListener('change', () => { $('vMatch').checked = $('tMatch').checked; vApplyGain(); });
  $('vSave').addEventListener('click', vSave); $('vToMaster').addEventListener('click', vToMaster);
  $('tSave').addEventListener('click', tSave); $('tToMaster').addEventListener('click', tToMaster);
  $('tToHarmony').addEventListener('click', () => { $('vUseTuned').checked = true; setView('vocal'); });
  for (const cv of [$('vpitch'), $('tpitch')]) { // لمس یا کشیدن روی نمودار، جابه‌جایی در زمان
    let drag = false;
    const at = (ev) => { const r = cv.getBoundingClientRect(), pad = 38; vSeek((ev.clientX - r.left - pad) / Math.max(1, r.width - pad - 10)); };
    cv.addEventListener('pointerdown', (ev) => { drag = true; cv.setPointerCapture(ev.pointerId); at(ev); });
    cv.addEventListener('pointermove', (ev) => { if (drag) at(ev); });
    cv.addEventListener('pointerup', () => { drag = false; }); cv.addEventListener('pointercancel', () => { drag = false; });
  }
  drawVocal();
}

/* ---------- بارگذاری و تحلیل وکال ---------- */
async function loadVocal(file) {
  if (!file) return;
  vStop(); setVStatus('در حال خواندن فایل…', 0.02);
  try {
    const d = await decodeFile(file);
    if (d.L.length < d.fs * 2) { setVStatus('فایل خیلی کوتاه است. حداقل دو ثانیه لازم است.', 0); return; }
    if (d.L.length > d.fs * 600) { setVStatus('وکال بیشتر از ۱۰ دقیقه است. بخش کوتاه‌تری را امتحان کن.', 0); return; }
    Object.assign(V, { fs: d.fs, L: d.L, R: d.R, name: file.name, hL: null, hR: null, tracks: null, bufB: null, tL: null, tR: null, tOut: null, tStats: null, bufT: null, which: 'A', info: null, midi: null, offset: 0, dur: d.L.length / d.fs });
    V.tShift = 0; V.hTuned = false; vSetWhich('A'); $('vTuneDirty').hidden = true; $('vTuneNote').textContent = ''; $('vTuneRef').value = 0; vSyncTune(); vUpdateButtons();
    vBoth('Name', (e) => { e.textContent = file.name; }); vBoth('Meta', (e) => { e.textContent = (d.fs / 1000) + ' kHz · ' + fmtT(V.dur); });
    ['vBuild', 'vPlay', 'tPlay', 'vSave', 'vToMaster', 'vTuneBtn', 'vTuneAuto', 'tSave', 'tToMaster', 'tToHarmony'].forEach((id) => { $(id).disabled = true; }); vBoth('Info', (e) => { e.hidden = true; }); $('vDirty').hidden = true;
    V.bufA = makeBufFs(V.L, V.R, V.fs); drawVocal();
    setVStatus('در حال تحلیل پیچ… برای وکال طولانی چند ده ثانیه طول می‌کشد.', 0.1);
    const vL = V.L.slice(), vR = V.R.slice();
    const info = await callWorker({ cmd: 'vocal', L: vL, R: vR, fs: V.fs }, [vL.buffer, vR.buffer], (p, t) => setVStatus(t + '…', p));
    V.info = info; V.midi = new Float32Array(info.f0.length); for (let i = 0; i < info.f0.length; i++) V.midi[i] = info.f0[i] > 0 ? 69 + 12 * Math.log2(info.f0[i] / 440) : 0;
    const k = info.key;
    for (const id of ['vTonic', 'vMode', 'tTonic', 'tMode', 'vTuneScale']) $(id).disabled = false;
    $('vTuneBtn').disabled = false; $('vTuneAuto').disabled = false;
    $('vTonic').value = k ? k.tonic : 0; $('vMode').value = k && k.minor ? 'min' : 'maj'; vSyncKeySel('v'); vSyncTune();
    $('vKeyNote').textContent = k ? 'گام از روی ملودی تشخیص داده شد و ممکن است اشتباه باشد. اگر آهنگ در گام دیگری است، دستی درستش کن، چون هم‌صداها از روی آن ساخته می‌شوند.' : 'نت‌های کافی برای تشخیص گام پیدا نشد. گام آهنگ را خودت انتخاب کن.';
    $('tKeyNote').textContent = k ? 'گام از روی ملودی تشخیص داده شد و ممکن است اشتباه باشد. اگر آهنگ در گام دیگری است، دستی درستش کن، چون «هم‌گام با گام آهنگ» و مدل‌ها نت‌ها را از روی آن می‌چینند.' : 'نت‌های کافی برای تشخیص گام پیدا نشد. گام آهنگ را خودت انتخاب کن.';
    vBoth('Info', (ci) => {
      ci.textContent = '';
      const add = (t) => { const s = document.createElement('span'); s.className = 'chip'; s.textContent = t; ci.appendChild(s); };
      if (info.lo !== null) add('محدوده صدا: ' + ltr(noteName(info.lo) + ' – ' + noteName(info.hi)));
      add('بخش خوانده‌شده: ' + ltr(Math.round(info.voicedRatio * 100) + '%'));
      ci.hidden = false;
    });
    const low = info.voicedRatio < 0.1;
    vBoth('Note', (e) => { e.textContent = low ? 'تقریباً هیچ بخش خوانده‌شده‌ای پیدا نشد. مطمئنی فایل وکال خشک و بدون موسیقی است؟' : ''; e.className = 'small ' + (low ? 'warnline' : 'muted'); });
    const tu = info.tuning;
    if (tu && tu.conf >= 0.6 && Math.abs(tu.offset) > 0.08) $('vTuneNote').textContent = 'کوک این وکال حدود ' + ltr((tu.offset > 0 ? '+' : '−') + Math.round(Math.abs(tu.offset) * 100) + ' سنت') + ' نسبت به ۴۴۰ هرتز است. اگر می‌خواهی اصلاح روی کوک خود وکال انجام شود، «تشخیص کوک این وکال» را بزن.';
    else if (tu && tu.conf < 0.35 && info.voicedRatio >= 0.1) $('vTuneNote').textContent = 'نت‌های این وکال روی نیم‌پرده‌های استاندارد نمی‌نشینند (ربع‌پرده یا بی‌کوکی). برای موسیقی ایرانی «شور» یا «انتخاب دستی» را به کار ببر و کروماتیک را نه.';
    $('vBuild').disabled = false; $('vPlay').disabled = false; $('tPlay').disabled = false;
    setVStatus(low ? 'تحلیل انجام شد، اما نتیجه احتمالاً ضعیف است.' : 'تحلیل انجام شد. اتوتیون یا هم‌صدا را انتخاب کن.', 0);
    drawVocal(); vTime();
  } catch (e) { setVStatus('این فایل خوانده نشد: ' + (e && e.message ? e.message : ''), 0); }
}

/* ---------- ساخت هم‌صداها ---------- */
async function vBuild() {
  if (!V.info || V.busy) return;
  const vs = readVoices(); if (!vs.length) { setHStatus('حداقل یک هم‌صدا را روشن کن.', 0); return; }
  V.busy = true; $('vBuild').disabled = true; $('vSave').disabled = true; $('vToMaster').disabled = true;
  const wasPlaying = V.playing, pos = vPos();
  const opt = { key: vKey(), tune: parseFloat($('vTune').value), soft: parseFloat($('vSoft').value), lead: $('vLead').checked ? parseFloat($('vLeadDb').value) : null, voices: vs };
  try {
    setHStatus('در حال ساخت هم‌صداها…', 0.05);
    const useT = !!(V.tL && $('vUseTuned').checked);
    const r = await callWorker({ cmd: 'harmony', opt, tuned: useT }, null, (p, t) => setHStatus(t + '…', p));
    V.hL = r.L; V.hR = r.R; V.tracks = r.tracks; V.trackVoices = vs.map((v) => v.id);
    V.bufB = makeBufFs(V.hL, V.hR, V.fs); vGains();
    $('vDirty').hidden = true; vSetWhich('B'); V.hTuned = useT; vUpdateButtons();
    setHStatus('هم‌صداها ساخته شد' + (useT ? ' (از روی وکال اصلاح‌شده)' : '') + '. نسخه‌ها را با هم مقایسه کن.', 1);
    if (wasPlaying) { V.offset = pos; vStart(); }
    vUpdateButtons();
  } catch (e) { setHStatus('ساخت هم‌صدا ناموفق بود: ' + (e && e.message ? e.message : ''), 0); }
  V.busy = false; $('vBuild').disabled = false; vUpdateButtons(); drawVocal();
}

/* ---------- اعمال اتوتیون ---------- */
async function vTune() {
  if (!V.info || V.busy) return;
  const al = currentAllowed(); if (!al.some((x) => x)) { setTStatus('حداقل یک نت مجاز را روشن کن.', 0); return; }
  V.busy = true; $('vTuneBtn').disabled = true; $('vBuild').disabled = true;
  const wasPlaying = V.playing, pos = vPos();
  try {
    setTStatus('در حال اصلاح پیچ…', 0.05);
    const r = await callWorker({ cmd: 'tune', overrides: noteOverrides(), allowed: al, offset: tuneOffset(), amount: parseFloat($('vTuneAmt').value), speed: parseFloat($('vTuneSpeed').value), vib: parseFloat($('vTuneVib').value), maxShift: 3, shift: parseFloat($('vTuneShift').value), formant: parseFloat($('vTuneForm').value) }, null, (p, t) => setTStatus(t + '…', p));
    V.tL = r.L; V.tR = r.R; V.tOut = r.out; V.tStats = r.stats; V.tShift = parseFloat($('vTuneShift').value); V.bufT = makeBufFs(V.tL, V.tR, V.fs);
    $('vTuneDirty').hidden = true; if (V.hL) $('vDirty').hidden = false; // هم‌صداهای قبلی از روی نسخه قدیمی بودند
    vSetWhich('T'); vGains(); vUpdateButtons();
    setTStatus('اتوتیون اعمال شد. میانگین اصلاح ' + ltr(Math.round(r.stats.meanAbsCents) + ' سنت') + ' و ' + Math.round(r.stats.changedPct * 100) + '٪ نت‌ها بیش از ده سنت جابه‌جا شدند. «صدای اصلی» و «اصلاح‌شده» را مقایسه کن.', 1);
    if (wasPlaying) { V.offset = pos; vStart(); }
  } catch (e) { setTStatus('اتوتیون ناموفق بود: ' + (e && e.message ? e.message : ''), 0); }
  V.busy = false; $('vTuneBtn').disabled = false; $('vBuild').disabled = false; vUpdateButtons(); drawVocal();
}

/* ---------- پخش ---------- */
