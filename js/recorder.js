/* ضبط وکال روی بیت.
   - ورودی قابل انتخاب (مثلاً میکروفون USB مثل RØDE NT-USB)، با پردازش خودکار دستگاه (حذف اکو، نویزگیر، AGC) خاموش
   - ضبط PCM خام و بدون فشرده‌سازی با AudioWorklet (در نبودش ScriptProcessor)، ذخیره‌ی خروجی ۲۴ بیت
   - بیت هم‌زمان با ضبط پخش می‌شود (با شمارش معکوس)؛ متر سطح، جبران تأخیر و برش خودکار تا ابتدای بیت */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), BS = () => window.BeatStudio;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('rec.' + k); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('rec.' + k, v); } catch (_) { /* حافظه در دسترس نیست */ } }
  };
  const say = (t) => { $('recordMeta').textContent = t; };
  const MAX_SEC = 20 * 60;
  const R = { mode: 'idle', stream: null, track: null, src: null, an: null, cap: null, raf: 0, chunks: [], frames: 0, t0: null, tb: 0, armed: false, beatSrc: null, osc: [], hold: -90, holdAt: 0, clipAt: 0, quietAt: 0, take: null, worklet: null, done: null };

  const WORKLET = `class RecCap extends AudioWorkletProcessor {
    constructor() { super(); this.on = false; this.buf = new Float32Array(4096); this.n = 0;
      this.port.onmessage = (e) => { if (e.data === 'go') { this.on = true; this.port.postMessage({ start: currentTime }); } else if (e.data === 'stop') { this.on = false; this.flush(); this.port.postMessage({ done: true }); } }; }
    flush() { if (this.n) { const o = this.buf.slice(0, this.n); this.port.postMessage({ pcm: o }, [o.buffer]); this.n = 0; } }
    process(inputs) {
      if (!this.on) return true;
      const c = inputs[0] && inputs[0][0], len = c ? c.length : 128;
      for (let i = 0; i < len; i++) { this.buf[this.n++] = c ? c[i] : 0; if (this.n === this.buf.length) { const o = this.buf; this.port.postMessage({ pcm: o }, [o.buffer]); this.buf = new Float32Array(4096); this.n = 0; } }
      return true;
    }
  }
  registerProcessor('rec-cap', RecCap);`;

  function micError(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'مجوز میکروفون داده نشده. از تنظیمات اندروید ← برنامه‌ها ← این برنامه ← مجوزها، «میکروفون» را روشن کن.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'میکروفون پیدا نشد. میکروفون USB را (با کابل OTG) دوباره وصل کن و «به‌روزرسانی» را بزن.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'میکروفون در اختیار برنامه‌ی دیگری است یا اتصالش قطع شد.';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'این محیط اجازه‌ی ضبط نمی‌دهد (اتصال امن لازم است).';
    return 'دسترسی به میکروفون ممکن نشد: ' + ((e && e.message) || n || 'خطای ناشناخته');
  }

  // ---------- فهرست ورودی‌ها ----------
  const isRode = (l) => /rode|rød|nt-usb/i.test(l || '');
  async function listDevices(askPermission) {
    const md = navigator.mediaDevices; if (!md || !md.enumerateDevices) return;
    if (askPermission && md.getUserMedia) { try { const s = await md.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop()); } catch (e) { say(micError(e)); } }
    let devs = []; try { devs = (await md.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'); } catch (_) { /* ignore */ }
    const sel = $('recDevice'), want = sel.value || store.get('device', '');
    sel.textContent = '';
    const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.append(o); };
    add('', 'ورودی پیش‌فرض دستگاه');
    devs.forEach((d, i) => add(d.deviceId, d.label || 'میکروفون ' + (i + 1)));
    const rode = devs.find((d) => isRode(d.label)), saved = devs.find((d) => d.deviceId === want);
    sel.value = saved ? saved.deviceId : rode && !want ? rode.deviceId : '';
    $('recHint').textContent = rode ? 'RØDE NT-USB شناسایی شد.' : devs.length ? '' : 'اندروید معمولاً خودش میکروفون USB وصل‌شده را ورودی می‌کند. «تست میکروفون» را بزن؛ اگر متر حرکت نکرد، کابل OTG را دوباره وصل کن.';
  }

  // ---------- باز و بسته کردن میکروفون ----------
  async function openMic() {
    if (R.stream) return;
    const md = navigator.mediaDevices; if (!md || !md.getUserMedia) throw new Error('no-media');
    const ctx = BS().context(), id = $('recDevice').value;
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } };
    let stream;
    try { stream = await md.getUserMedia({ audio: id ? Object.assign({ deviceId: { exact: id } }, base) : base }); }
    catch (e) {
      if (id && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) { stream = await md.getUserMedia({ audio: base }); $('recDevice').value = ''; say('میکروفون انتخاب‌شده در دسترس نبود؛ ورودی پیش‌فرض استفاده شد.'); } else throw e;
    }
    await ctx.resume().catch(() => { });
    R.stream = stream; R.track = stream.getAudioTracks()[0]; R.src = ctx.createMediaStreamSource(stream);
    R.an = ctx.createAnalyser(); R.an.fftSize = 1024; R.src.connect(R.an);
    const st = R.track.getSettings ? R.track.getSettings() : {}, auto = st.echoCancellation || st.noiseSuppression || st.autoGainControl;
    $('recInfo').textContent = (R.track.label || 'میکروفون') + ' · ' + (st.sampleRate ? st.sampleRate + ' Hz · ' : '') + (st.channelCount === 2 ? 'استریو' : 'مونو') + (auto ? ' · هشدار: پردازش خودکار دستگاه خاموش نشد' : ' · بدون پردازش خودکار');
    store.set('device', $('recDevice').value); listDevices(false);
    R.hold = -90; R.holdAt = 0; R.quietAt = performance.now(); meterLoop();
  }
  function closeMic() {
    cancelAnimationFrame(R.raf); R.raf = 0;
    try { R.src && R.src.disconnect(); } catch (_) { /* ignore */ }
    if (R.stream) R.stream.getTracks().forEach((t) => t.stop());
    R.stream = R.track = R.src = R.an = null; setLevel(-90, -90, false);
  }

  // ---------- متر سطح ----------
  function setLevel(db, hold, clip) {
    const pct = (v) => clamp((v + 60) / 60, 0, 1) * 100;
    $('recLevel').style.clipPath = 'inset(0 ' + (100 - pct(db)) + '% 0 0)'; $('recHoldMark').style.insetInlineStart = pct(hold) + '%';
    $('recLed').classList.toggle('clip', !!clip); $('recPeakTxt').textContent = hold > -80 ? 'پیک ' + hold.toFixed(1) + ' dBFS' : 'پیک —';
  }
  function meterLoop() {
    if (!R.an) return;
    const buf = new Float32Array(R.an.fftSize); R.an.getFloatTimeDomainData(buf);
    let pk = 0; for (let i = 0; i < buf.length; i++) { const a = buf[i] < 0 ? -buf[i] : buf[i]; if (a > pk) pk = a; }
    const db = pk > 1e-5 ? 20 * Math.log10(pk) : -100, now = performance.now();
    if (db > R.hold || now - R.holdAt > 1200) { if (db > R.hold) R.holdAt = now; R.hold = db > R.hold ? db : Math.max(db, R.hold - 0.7); }
    if (db > -0.5) R.clipAt = now;
    if (db > -70) R.quietAt = now;
    if (R.mode === 'test' && now - R.quietAt > 3500) { say('هیچ سیگنالی نمی‌رسد. ورودی را بالا بیاور یا میکروفون را در فهرست عوض کن؛ اگر USB است، کابل را دوباره وصل کن.'); R.quietAt = now; }
    setLevel(db, R.hold, now - R.clipAt < 1500); if (R.mode === 'rec' || R.mode === 'count') tickClock();
    R.raf = requestAnimationFrame(meterLoop);
  }
  const mmss = (s) => { s = Math.max(0, s); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + (s % 60).toFixed(1).padStart(4, '0'); };
  function tickClock() {
    if (!R.armed) return; // تا زمانی که شروع ضبط/بیت زمان‌بندی نشده ساعت را دست نزن
    const ctx = BS().context(), left = R.tb - ctx.currentTime;
    if (left > 0) $('recTime').textContent = String(Math.ceil(left));
    else { if (R.mode === 'count') setMode('rec'); $('recTime').textContent = mmss(-left); if (R.frames > MAX_SEC * ctx.sampleRate) stopRecording('max'); }
  }

  // ---------- حالت و دکمه‌ها ----------
  function setMode(m) { R.mode = m; $('recPanel').dataset.state = m; refresh(); }
  function refresh() {
    const m = R.mode, busy = m === 'count' || m === 'rec' || m === 'finishing', needBeat = $('recBeatOn').checked && !BS().getBuffers().beat;
    $('recordStart').disabled = busy || needBeat; $('recordStop').disabled = !(m === 'count' || m === 'rec');
    $('recTest').disabled = busy; $('recTest').textContent = m === 'test' ? 'پایان تست' : 'تست میکروفون';
    $('recDevice').disabled = busy; $('recRefresh').disabled = busy; $('recSave').hidden = !R.take;
    $('recordStart').lastChild.textContent = { count: 'شمارش معکوس…', rec: 'در حال ضبط', finishing: 'در حال ذخیره…' }[m] || 'شروع ضبط';
    if (m === 'idle') $('recTime').textContent = mmss(0);
  }

  // ---------- گرفتن نمونه‌ها ----------
  async function makeCapture(ctx) {
    const zero = ctx.createGain(); zero.gain.value = 0; zero.connect(ctx.destination);
    if (ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        if (R.worklet !== ctx) { const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })); try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); } R.worklet = ctx; }
        const node = new AudioWorkletNode(ctx, 'rec-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
        node.port.onmessage = onMsg; R.src.connect(node); node.connect(zero);
        return { kind: 'worklet', arm: () => node.port.postMessage('go'), disarm: () => node.port.postMessage('stop'), close: () => { try { R.src.disconnect(node); node.disconnect(); zero.disconnect(); } catch (_) { /* ignore */ } node.port.onmessage = null; } };
      } catch (_) { /* به ScriptProcessor برمی‌گردیم */ }
    }
    const sp = ctx.createScriptProcessor(4096, 1, 1); let on = false, first = true;
    sp.onaudioprocess = (e) => { if (!on) return; if (first) { first = false; onMsg({ data: { start: e.playbackTime - 2 * 4096 / ctx.sampleRate } }); } onMsg({ data: { pcm: e.inputBuffer.getChannelData(0).slice() } }); };
    R.src.connect(sp); sp.connect(zero);
    return { kind: 'script', arm: () => { first = true; on = true; }, disarm: () => { on = false; onMsg({ data: { done: true } }); }, close: () => { try { R.src.disconnect(sp); sp.disconnect(); zero.disconnect(); } catch (_) { /* ignore */ } sp.onaudioprocess = null; } };
  }
  function onMsg(e) {
    const d = e.data;
    if (d.start != null && R.t0 == null) R.t0 = d.start;
    if (d.pcm) { R.chunks.push(d.pcm); R.frames += d.pcm.length; }
    if (d.done && R.done) R.done();
  }
  function beep(ctx, when, hz) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(0.3, when + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, when + 0.14);
    o.connect(g); g.connect(ctx.destination); o.start(when); o.stop(when + 0.18); R.osc.push(o);
  }

  async function startRecording() {
    if (R.mode === 'count' || R.mode === 'rec' || R.mode === 'finishing') return;
    const useBeat = $('recBeatOn').checked, beat = BS().getBuffers().beat;
    if (useBeat && !beat) { say('ابتدا بیت را انتخاب کن، یا «پخش بیت هنگام ضبط» را خاموش کن.'); return; }
    const ctx = BS().context(); ctx.resume(); // باید هم‌زمان با لمس کاربر انجام شود
    R.armed = false; setMode('count'); say('در حال آماده‌سازی میکروفون…');
    try { await openMic(); R.cap = await makeCapture(ctx); }
    catch (e) { say(micError(e)); closeMic(); setMode('idle'); return; }
    R.chunks = []; R.frames = 0; R.t0 = null; R.take = null; R.osc = [];
    const count = Number($('recCount').value) || 0, now = ctx.currentTime, tb = now + 0.25 + count;
    R.tb = tb; R.cap.arm(); R.armed = true;
    for (let i = 0; i < count; i++) beep(ctx, tb - (count - i), 784);
    if (useBeat) { R.beatSrc = BS().playBeat(tb); R.beatSrc.onended = () => { if (R.mode === 'rec') setTimeout(() => stopRecording('end'), 400); }; }
    say(count ? 'ضبط فعال است. بعد از آخرین بوق، با شروع بیت بخوان.' : 'ضبط شروع شد.');
    $('recTime').textContent = String(count || 0);
  }

  async function stopRecording(reason) {
    if (R.mode !== 'count' && R.mode !== 'rec') return;
    const ctx = BS().context(), early = ctx.currentTime < R.tb;
    R.armed = false; setMode('finishing'); BS().stop(); R.osc.forEach((o) => { try { o.stop(); } catch (_) { /* قبلاً تمام شده */ } }); R.osc = [];
    const wait = new Promise((res) => { R.done = res; setTimeout(res, 1200); });
    R.cap.disarm(); await wait; R.done = null; R.cap.close(); R.cap = null;
    const settings = R.track && R.track.getSettings ? R.track.getSettings() : {}, inLat = Number(settings.latency) || 0;
    closeMic();
    if (early || !R.frames) { say('ضبط لغو شد.'); setMode('idle'); return; }
    // ۱) همه‌ی نمونه‌ها را پشت هم بگذار
    const rate = ctx.sampleRate, raw = new Float32Array(R.frames); let o = 0; for (const c of R.chunks) { raw.set(c, o); o += c.length; } R.chunks = [];
    // ۲) لحظه‌ی صفرِ بیت در نمونه‌های ضبط‌شده: فاصله‌ی شروع ضبط تا شروع بیت + تأخیر خروجی و ورودی + جبران دستی
    const manual = Number($('recLat').value) / 1000, outLat = Number(ctx.outputLatency) || 0;
    const D = (R.tb - (R.t0 == null ? R.tb : R.t0)) + outLat + inLat + manual, skip = Math.round(D * rate);
    const len = Math.max(1, raw.length - skip), out = new Float32Array(len);
    if (skip >= 0) out.set(raw.subarray(Math.min(skip, raw.length))); else out.set(raw, -skip);
    let pk = 0; for (let i = 0; i < out.length; i++) { const a = out[i] < 0 ? -out[i] : out[i]; if (a > pk) pk = a; }
    const buf = ctx.createBuffer(1, out.length, rate); buf.copyToChannel(out, 0); R.take = buf;
    BS().setVocal(buf, 'ضبط ' + new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }));
    const off = $('vocalOffset'); off.value = 0; off.dispatchEvent(new Event('input'));
    const pkDb = pk > 1e-6 ? 20 * Math.log10(pk) : -100;
    say('ضبط انجام شد · ' + (out.length / rate).toFixed(1) + ' ثانیه · پیک ' + pkDb.toFixed(1) + ' dBFS · ' + rate + ' Hz · تأخیر جبران‌شده ' + Math.round(D * 1000) + ' ms' +
      (pkDb > -0.5 ? ' · هشدار: ضبط کلیپ شده؛ گین میکروفون را کم کن.' : pkDb < -30 ? ' · سطح ضبط خیلی کم است؛ گین میکروفون را بالا ببر.' : '') +
      (reason === 'max' ? ' · به سقف ۲۰ دقیقه رسید.' : '') + ' · اگر وکال جلو یا عقب بود، «جبران تأخیر» را عوض کن و دوباره ضبط کن، یا از دکمه‌های تنظیم دقیق هم‌ترازی استفاده کن.');
    setMode('idle');
  }

  async function toggleTest() {
    if (R.mode === 'test') { closeMic(); setMode('idle'); say('تست میکروفون تمام شد.'); return; }
    if (R.mode !== 'idle') return;
    BS().context().resume();
    try { setMode('test'); await openMic(); say('کمی بخوان؛ پیک نباید به انتهای متر برسد (قرمز). گین را از روی خود میکروفون تنظیم کن.'); }
    catch (e) { say(micError(e)); closeMic(); setMode('idle'); }
  }

  // ---------- ذخیره‌ی ضبط خام ۲۴ بیت ----------
  function wav24(buf) {
    const n = buf.length, ch = buf.getChannelData(0), ab = new ArrayBuffer(44 + n * 3), v = new DataView(ab), w = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 3, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, buf.sampleRate, true); v.setUint32(28, buf.sampleRate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true); w(36, 'data'); v.setUint32(40, n * 3, true);
    let p = 44; for (let i = 0; i < n; i++) { let x = Math.round(clamp(ch[i], -1, 1) * 8388607); if (x < 0) x += 16777216; v.setUint8(p++, x & 255); v.setUint8(p++, (x >> 8) & 255); v.setUint8(p++, (x >> 16) & 255); }
    return new Blob([ab], { type: 'audio/wav' });
  }
  async function saveTake() {
    if (!R.take) return;
    try { const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'); await window.deliverBlob(wav24(R.take), 'vocal-take-' + stamp + '.wav', say); }
    catch (e) { say('ذخیره‌ی ضبط انجام نشد: ' + e.message); }
  }

  // ---------- اتصال به صفحه ----------
  $('recordStart').addEventListener('click', startRecording);
  $('recordStop').addEventListener('click', () => stopRecording('user'));
  $('recTest').addEventListener('click', toggleTest);
  $('recRefresh').addEventListener('click', () => listDevices(true));
  $('recSave').addEventListener('click', saveTake);
  $('recDevice').addEventListener('change', () => { store.set('device', $('recDevice').value); if (R.mode === 'test') { closeMic(); toggleTest().catch(() => { }); } });
  $('recBeatOn').addEventListener('change', () => { store.set('beat', $('recBeatOn').checked ? '1' : '0'); refresh(); });
  $('recCount').addEventListener('change', () => store.set('count', $('recCount').value));
  $('recLat').addEventListener('input', () => { $('recLatOut').textContent = $('recLat').value + ' ms'; store.set('lat', $('recLat').value); });
  document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => { const el = $('vocalOffset'); el.value = clamp(Number(el.value) + Number(b.dataset.nudge), Number(el.min), Number(el.max)).toFixed(3); el.dispatchEvent(new Event('input')); }));
  window.addEventListener('studio:update', refresh);
  window.addEventListener('pagehide', () => { if (R.mode === 'count' || R.mode === 'rec') stopRecording('hide'); closeMic(); });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => { if (R.mode === 'idle' || R.mode === 'test') listDevices(false); });

  $('recBeatOn').checked = store.get('beat', '1') !== '0'; $('recCount').value = store.get('count', '3'); $('recLat').value = store.get('lat', '0'); $('recLatOut').textContent = $('recLat').value + ' ms';
  listDevices(false); refresh();
  window.StudioRecorder = { micError, wav24, state: R };
})();
