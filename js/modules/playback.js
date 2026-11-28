function currentPos() {
  if (!S.an) return 0;
  if (!S.playing || !S.ctx) return S.offset;
  return clamp(S.ctx.currentTime - S.startAt, 0, S.an.duration);
}
function activeLufs() { return S.which === 'B' && S.man ? S.man.lufs : S.an.lufs; }
function matchGainLin() {
  if (!S.an || !S.man || !$('match').checked) return 1;
  return dbLin(Math.min(S.an.lufs, S.man.lufs) - activeLufs());
}
function updateMatchNote() {
  const el = $('matchNote'); if (!S.an) return;
  if (!S.man) { el.textContent = ''; return; }
  const ref = Math.min(S.an.lufs, S.man.lufs);
  el.textContent = $('match').checked ? 'هر دو نسخه روی ' + ltr(ref.toFixed(1).replace('-', '−') + ' LUFS') + ' پخش می‌شوند تا فقط تُن و دینامیک را مقایسه کنی.' : 'نسخه بلندتر معمولاً بهتر به گوش می‌آید، حتی اگر بهتر نباشد.';
  if (S.gain) S.gain.gain.value = matchGainLin();
  rpUpdateNoise();
}
function startPlay() {
  const ctx = getCtx(); if (!ctx || !S.bufA) return;
  if (ctx.state === 'suspended') ctx.resume();
  killSrc();
  const buf = S.which === 'B' && S.bufB ? S.bufB : S.bufA;
  if (S.gain) { try { S.gain.disconnect(); } catch (e) {} }
  S.gain = ctx.createGain(); S.gain.gain.value = matchGainLin(); applyMono(); routeSystem(true);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(S.gain);
  const off = clamp(S.offset, 0, buf.duration - 0.05);
  S.startAt = ctx.currentTime - off; src.start(0, off); S.src = src; S.playing = true;
  src.onended = () => { if (S.src === src && S.playing && currentPos() >= S.an.duration - 0.1) { S.offset = 0; S.playing = false; S.src = null; setPlayLabel(); drawWave(); } };
  setPlayLabel(); cancelAnimationFrame(S.raf); tick();
}
/* شنیدن مونو: گره گین با کانال صریح ۱ ورودی را به مونو می‌ریزد (میانگین L و R) و خروجی روی هر دو بلندگو پخش می‌شود */
function applyMono() {
  if (!S.gain) return;
  try { S.gain.channelCountMode = 'explicit'; S.gain.channelInterpretation = 'speakers'; S.gain.channelCount = $('mono').checked ? 1 : 2; } catch (e) {}
}
function killSrc() { rpStopNoise(); if (S.src) { S.src.onended = null; try { S.src.stop(); } catch (e) {} try { S.src.disconnect(); } catch (e) {} S.src = null; } }
function pausePlay() { if (!S.playing) return; S.offset = currentPos(); S.playing = false; killSrc(); setPlayLabel(); drawWave(); }
function stopPlay() { if (S.playing) { S.playing = false; killSrc(); } S.offset = 0; setPlayLabel(); }
function setPlayLabel() { $('playBtn').textContent = S.playing ? 'توقف' : 'پخش'; }
function tick() {
  if (!S.playing) return;
  const p = currentPos(); $('timeLbl').textContent = fmtT(p) + ' / ' + fmtT(S.an.duration); drawWave(); drawLT();
  S.raf = requestAnimationFrame(tick);
}
function seekTo(frac) {
  if (!S.an) return; S.offset = clamp(frac, 0, 1) * S.an.duration;
  $('timeLbl').textContent = fmtT(S.offset) + ' / ' + fmtT(S.an.duration);
  if (S.playing) startPlay(); else drawWave();
}
function switchTo(w) {
  S.which = w; const pos = currentPos();
  if (S.playing) { S.offset = pos; startPlay(); } else updateMatchNote();
  updateMatchNote();
}
