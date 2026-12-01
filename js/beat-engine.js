/* Beat/Vocal playback, recording and mix export. Independent from legacy mastering DSP. */
function createTrimmedBuffer(source, startSeconds, endSeconds, audioContext) {
  if (!source || !audioContext || !Number.isFinite(source.sampleRate) || source.sampleRate <= 0) throw new Error('منبع صوتی معتبر نیست.');
  const duration = source.duration;
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds > duration || endSeconds <= startSeconds) throw new Error('محدوده برش معتبر نیست.');
  const start = Math.max(0, Math.min(source.length, Math.round(startSeconds * source.sampleRate)));
  const end = Math.max(0, Math.min(source.length, Math.round(endSeconds * source.sampleRate)));
  if (end - start < Math.max(1, Math.round(source.sampleRate * 0.05))) throw new Error('طول بخش انتخابی باید حداقل ۵۰ میلی‌ثانیه باشد.');
  const out = audioContext.createBuffer(source.numberOfChannels, end - start, source.sampleRate);
  for (let c = 0; c < source.numberOfChannels; c++) out.copyToChannel(source.getChannelData(c).subarray(start, end), c);
  return out;
}
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { ctx:null, beat:null, vocal:null, original:{beat:null,vocal:null}, trimStart:{beat:0,vocal:0}, beatName:'', vocalName:'', sources:[], playing:false, startedAt:0, offset:0, kind:'mix', undo:[], redo:[], splitPoints:{beat:[],vocal:[]} };
  const context = () => (typeof window.getSharedAudioContext === 'function' && window.getSharedAudioContext()) || state.ctx || (state.ctx = new (window.AudioContext || window.webkitAudioContext)());
  const fmt = n => `${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`;
  const status = t => { $('studioStatus').textContent = t; };
  async function decode(file) {
    if(typeof window.decodeToBuffer==='function')return window.decodeToBuffer(file); // با نرخ واقعی فایل
    const c=context(); const data=await file.arrayBuffer();
    return c.decodeAudioData(data.slice(0));
  }
  function meta(id,b,name){ $(id).textContent = `\u2068${name}\u2069 · ${b.numberOfChannels} کانال · \u2066${b.sampleRate} Hz\u2069 · \u2066${fmt(b.duration)}\u2069`; } // نام فایل و عددها جدا (ایزوله) تا ترتیب جمله در متن راست‌به‌چپ به‌هم نخورد
  function syncTrimInputs(kind, buffer) {
    const prefix = kind === 'beat' ? 'beat' : 'vocal', start = $(prefix + 'TrimStart'), end = $(prefix + 'TrimEnd');
    if (!start || !end) return;
    start.min = '0'; start.max = String(buffer ? buffer.duration : 0); start.step = '0.01'; start.value = '0';
    end.min = '0'; end.max = String(buffer ? buffer.duration : 0); end.step = '0.01'; end.value = buffer ? buffer.duration.toFixed(2) : '0';
    $(prefix + 'TrimApply').disabled = !buffer; $(prefix + 'TrimReset').disabled = !buffer;
  }
  async function load(kind,file) {
    if(!file)return;
    try {
      status('در حال بارگذاری و دیکد فایل…'); const b=await decode(file);
      state[kind]=b; state.original[kind]=b; state.trimStart[kind]=0; state[kind+'Name']=file.name;
      meta(kind==='beat'?'beatMeta':'vocalMeta',b,file.name); syncTrimInputs(kind,b);
      update(); status('فایل با موفقیت بارگذاری شد.');
    } catch(e) { status('خواندن فایل ناموفق بود؛ فرمت صوتی دیگری را امتحان کن.'); }
  }
  function shiftOffsetForTrim(kind, delta) {
    if (!delta) return;
    const input = $('vocalOffset'), next = Number(input.value) + (kind === 'beat' ? -delta : delta);
    input.value = String(Math.max(Number(input.min), Math.min(Number(input.max), next)));
    input.dispatchEvent(new Event('input', { bubbles:true }));
  }
  function applyTrim(kind) {
    const prefix = kind === 'beat' ? 'beat' : 'vocal', source = state.original[kind];
    if (!source) return;
    try {
      const start = Number($(prefix + 'TrimStart').value), end = Number($(prefix + 'TrimEnd').value);
      const out = createTrimmedBuffer(source, start, end, context());
      shiftOffsetForTrim(kind, start - state.trimStart[kind]); state.trimStart[kind] = start; state[kind] = out;
      meta(kind === 'beat' ? 'beatMeta' : 'vocalMeta', out, state[kind + 'Name'] + ' · برش‌شده');
      update(); status((kind === 'beat' ? 'بیت' : 'وکال') + ' از ' + start.toFixed(2) + ' تا ' + end.toFixed(2) + ' ثانیه برش خورد.');
    } catch (e) { status('برش انجام نشد: ' + e.message); }
  }
  function resetTrim(kind) {
    const source = state.original[kind]; if (!source) return;
    shiftOffsetForTrim(kind, -state.trimStart[kind]); state.trimStart[kind] = 0; state[kind] = source;
    const prefix = kind === 'beat' ? 'beat' : 'vocal';
    $(prefix + 'TrimStart').value = '0'; $(prefix + 'TrimEnd').value = source.duration.toFixed(2);
    meta(kind === 'beat' ? 'beatMeta' : 'vocalMeta', source, state[kind + 'Name']);
    update(); status('نسخه اصلی ' + (kind === 'beat' ? 'بیت' : 'وکال') + ' بازیابی شد.');
  }
  function pushEdit(kind) {
    state.undo.push({ kind, beat: state.beat, vocal: state.vocal, splitPoints: { beat: [...state.splitPoints.beat], vocal: [...state.splitPoints.vocal] } });
    if (state.undo.length > 30) state.undo.shift();
    state.redo.length = 0; refreshEditButtons();
  }
  function refreshEditButtons() {
    $('editUndo').disabled = !state.undo.length; $('editRedo').disabled = !state.redo.length;
    const sel = window.StudioEditor && window.StudioEditor.getSelection();
    const valid = !!(sel && state[sel.kind] && sel.end - sel.start >= 0.02);
    ['editSplit','editDelete','editFadeIn','editFadeOut','editMove'].forEach(id => { if ($(id)) $(id).disabled = !valid; });
  }
  function makeBufferFromParts(source, parts, crossfadeSeconds = 0) {
    const rate = source.sampleRate, ch = source.numberOfChannels;
    const totalFrames = parts.reduce((n, p) => n + p.length, 0) - Math.max(0, parts.length - 1) * Math.round(crossfadeSeconds * rate);
    if (totalFrames < 1) throw new Error('خروجی ویرایش خالی است.');
    const out = context().createBuffer(ch, totalFrames, rate); let cursor = 0;
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi], fade = pi && crossfadeSeconds ? Math.min(Math.round(crossfadeSeconds * rate), part.length, cursor) : 0;
      for (let c = 0; c < ch; c++) {
        const dst = out.getChannelData(c), src = part[c];
        if (fade) {
          const prevStart = cursor - fade;
          for (let i = 0; i < fade; i++) { const a = i / Math.max(1, fade - 1); dst[prevStart + i] = dst[prevStart + i] * (1 - a) + src[i] * a; }
          dst.set(src.subarray(fade), cursor); cursor += part.length - fade;
        } else { dst.set(src, cursor); cursor += part.length; }
      }
      // cursor is shared across channels; restore after first channel
      if (ch > 1) cursor -= (ch - 1) * (part.length - fade);
    }
    return out;
  }
  function sliceChannels(source, start, end) { const a = Math.max(0, Math.floor(start * source.sampleRate)), b = Math.min(source.length, Math.ceil(end * source.sampleRate)); return Array.from({length:source.numberOfChannels}, (_,c) => source.getChannelData(c).subarray(a,b)); }
  function applyEdit(action) {
    const sel = window.StudioEditor && window.StudioEditor.getSelection(); if (!sel || !state[sel.kind]) return;
    const kind = sel.kind, source = state[kind], rate = source.sampleRate;
    const a = Math.max(0, Math.floor(sel.start * rate)), b = Math.min(source.length, Math.ceil(sel.end * rate));
    if (b - a < Math.round(rate * 0.02)) { status('بازه انتخابی باید حداقل ۲۰ میلی‌ثانیه باشد.'); return; }
    try {
      pushEdit(kind); stop();
      if (action === 'split') {
        state.splitPoints[kind].push(a / rate, b / rate);
        state.splitPoints[kind] = [...new Set(state.splitPoints[kind].map(x => Number(x.toFixed(6))))].sort((x,y)=>x-y);
        status('دو مرز تقسیم در ' + (a/rate).toFixed(3) + ' و ' + (b/rate).toFixed(3) + ' ثانیه ثبت شد.');
      } else if (action === 'delete') {
        const parts = [sliceChannels(source,0,a/rate), sliceChannels(source,b/rate,source.duration)];
        const cross = Math.min(0.008, (b-a)/rate / 4);
        // حذف با اتصال کوتاه crossfade برای جلوگیری از کلیک
        const left = parts[0], right = parts[1], n = Math.min(Math.round(cross*rate), left[0].length, right[0].length);
        const out = context().createBuffer(source.numberOfChannels, Math.max(1,left[0].length + right[0].length - n), rate);
        for(let c=0;c<source.numberOfChannels;c++){
          const d=out.getChannelData(c), l=left[c], r=right[c];
          d.set(l.subarray(0,l.length-n),0);
          const pos=l.length-n;
          for(let i=0;i<n;i++){const t=(i+1)/(n+1);d[pos+i]=l[l.length-n+i]*(1-t)+r[i]*t;}
          d.set(r.subarray(n),pos+n);
        }
        state[kind]=out; meta(kind==='beat'?'beatMeta':'vocalMeta',out,state[kind+'Name']+' · ویرایش‌شده'); update(); status((kind==='beat'?'بیت':'وکال')+' از '+(a/rate).toFixed(2)+' تا '+(b/rate).toFixed(2)+' ثانیه حذف شد.');
      } else if (action === 'fadeIn' || action === 'fadeOut') {
        const out = context().createBuffer(source.numberOfChannels,source.length,rate);
        for(let c=0;c<source.numberOfChannels;c++){
          const src=source.getChannelData(c),dst=out.getChannelData(c);dst.set(src);
          for(let i=a;i<b;i++){const t=(i-a)/Math.max(1,b-a-1);dst[i]*=action==='fadeIn'?t:1-t;}
        }
        state[kind]=out; meta(kind==='beat'?'beatMeta':'vocalMeta',out,state[kind+'Name']+' · ویرایش‌شده'); update(); status((action==='fadeIn'?'Fade In':'Fade Out')+' روی بازه انتخابی اعمال شد.');
      } else if (action === 'move') {
        const delta=Number($('editMoveSeconds').value), dest=Math.round((sel.start+delta)*rate), len=b-a;
        if(!Number.isFinite(delta)||dest<0||dest+len>source.length||!(dest+len<=a||dest>=b)) throw new Error('مقصد باید داخل طول ترک و خارج از بازه فعلی باشد.');
        const out=context().createBuffer(source.numberOfChannels,source.length,rate);
        for(let c=0;c<source.numberOfChannels;c++){
          const src=source.getChannelData(c),dst=out.getChannelData(c);dst.set(src);dst.fill(0,a,b);dst.set(src.subarray(a,b),dest);
          const fade=Math.min(Math.round(rate*.005),len);
          for(let i=0;i<fade;i++){const t=i/Math.max(1,fade-1);dst[a+i]*=1-t;dst[b-fade+i]*=t;dst[dest+i]*=t;dst[dest+len-fade+i]*=1-t;}
        }
        state[kind]=out; meta(kind==='beat'?'beatMeta':'vocalMeta',out,state[kind+'Name']+' · ویرایش‌شده'); update(); status('بازه صوتی به '+(dest/rate).toFixed(2)+' ثانیه منتقل شد؛ محتوای مقصد جایگزین شد.');
      }
      if (action !== 'split' && window.StudioEditor) window.StudioEditor.clearSelection();
      if (action === 'split') refreshEditButtons();
      window.dispatchEvent(new Event('studio:update'));
    } catch(e) { if(state.undo.length) state.undo.pop(); refreshEditButtons(); status('ویرایش انجام نشد: '+e.message); }
  }
  function historyStep(from,to) {
    if(!from.length)return; const current={kind:'both',beat:state.beat,vocal:state.vocal,splitPoints:{beat:[...state.splitPoints.beat],vocal:[...state.splitPoints.vocal]}}; to.push(current);
    const prev=from.pop(); stop(); state.beat=prev.beat;state.vocal=prev.vocal;state.splitPoints=prev.splitPoints; if(state.beat)meta('beatMeta',state.beat,state.beatName); if(state.vocal)meta('vocalMeta',state.vocal,state.vocalName); update(); refreshEditButtons();
    status('آخرین ویرایش بازگردانی شد.');
  }
  function update(){
    $('studioPlay').disabled=!(state.beat&&state.vocal); $('studioExport').disabled=!(state.beat&&state.vocal);
    window.dispatchEvent(new Event('studio:update')); $('analyzeVocal').disabled=!state.vocal; $('analyzeBeat').disabled=!state.beat; $('detectInstruments').disabled=!state.beat; $('matchTracks').disabled=!(state.beat&&state.vocal); if($('smartBuild'))$('smartBuild').disabled=!(state.beat&&state.vocal); if($('syncSuggest')){$('syncSuggest').disabled=!(state.beat&&state.vocal);$('syncApply').disabled=!state.beat;}
  }
  function setBeat(b,name){stop();state.beat=b;state.original.beat=b;state.trimStart.beat=0;state.beatName=name;meta('beatMeta',b,name);syncTrimInputs('beat',b);update();window.dispatchEvent(new Event('studio:beat-changed'));}
  function stop(){ state.sources.forEach(s=>{try{s.stop()}catch(_){}}); state.sources=[]; state.playing=false; $('studioStop').disabled=true; $('studioPlay').disabled=!(state.beat&&state.vocal); }
  function startPlayback(){
    if(!state.beat||!state.vocal)return;
    stop(); const c=context(); if(c.state==='suspended') c.resume();
    const now=c.currentTime+0.08, off=Number($('vocalOffset').value), bg=c.createGain(),vg=c.createGain();
    bg.gain.value=Number($('beatGain').value); vg.gain.value=Number($('vocalGain').value);
    bg.connect(c.destination); vg.connect(c.destination);
    const bs=c.createBufferSource(),vs=c.createBufferSource(); bs.buffer=state.beat;vs.buffer=state.vocal;bs.connect(bg);vs.connect(vg);
    bs.start(now+Math.max(0,-off)); vs.start(now+Math.max(0,off));
    state.sources=[bs,vs];state.playing=true;state.startedAt=now;state.offset=off;state.kind='mix';
    $('studioStop').disabled=false; $('studioPlay').disabled=true;
    const ended = (src) => { state.sources = state.sources.filter((x) => x !== src); if (state.playing && state.sources.length === 0) { state.playing=false; $('studioStop').disabled=true; $('studioPlay').disabled=!(state.beat&&state.vocal); } };
    bs.onended=()=>ended(bs); vs.onended=()=>ended(vs);
  }
  function wavBlob(buffer,gain){ // ۱۶ بیت با دیدر TPDF؛ کانال‌ها یک‌بار گرفته می‌شوند (نه در هر نمونه)
    const channels=buffer.numberOfChannels, frames=buffer.length, bytes=44+frames*channels*2, ab=new ArrayBuffer(bytes),v=new DataView(ab);
    const write=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i))};
    write(0,'RIFF');v.setUint32(4,bytes-8,true);write(8,'WAVE');write(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,channels,true);v.setUint32(24,buffer.sampleRate,true);v.setUint32(28,buffer.sampleRate*channels*2,true);v.setUint16(32,channels*2,true);v.setUint16(34,16,true);write(36,'data');v.setUint32(40,bytes-44,true);
    const data=[];for(let c=0;c<channels;c++)data.push(buffer.getChannelData(c));
    let seed=123456789;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};
    let o=44;for(let i=0;i<frames;i++)for(let c=0;c<channels;c++){let s=data[c][i]*gain*32767+(rnd()-rnd());s=Math.round(s);if(s>32767)s=32767;else if(s<-32768)s=-32768;v.setInt16(o,s,true);o+=2;}
    return new Blob([ab],{type:'audio/wav'});
  }
  function peakOf(buffer){let p=0;for(let c=0;c<buffer.numberOfChannels;c++){const d=buffer.getChannelData(c);for(let i=0;i<d.length;i++){const a=d[i]<0?-d[i]:d[i];if(a>p)p=a}}return p}
  async function deliver(blob,name){ // اپ اندروید: Filesystem+Share؛ وب: دانلود
    if(typeof window.deliverBlob==='function')return window.deliverBlob(blob,name,status);
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function exportMix(){
    if(!state.beat||!state.vocal)return;
    try{
      status('در حال رندر میکس WAV…'); const off=Number($('vocalOffset').value), rate=state.beat.sampleRate;
      const beatStart=off<0?Math.abs(off):0, vocalStart=off>0?off:0;
      const duration=Math.max(beatStart+state.beat.duration,vocalStart+state.vocal.duration);
      const O=window.OfflineAudioContext||window.webkitOfflineAudioContext;const ctx=new O(2,Math.ceil(duration*rate),rate);
      const b=ctx.createBufferSource(),v=ctx.createBufferSource(),bg=ctx.createGain(),vg=ctx.createGain();
      b.buffer=state.beat;v.buffer=state.vocal;bg.gain.value=Number($('beatGain').value);vg.gain.value=Number($('vocalGain').value);
      b.connect(bg).connect(ctx.destination);v.connect(vg).connect(ctx.destination);b.start(beatStart);v.start(vocalStart);
      const rendered=await ctx.startRendering(),pk=peakOf(rendered),ceil=0.891,g=pk>ceil?ceil/pk:1,blob=wavBlob(rendered,g);await deliver(blob,'beat-vocal-mix.wav');status(g<1?'میکس WAV آماده شد. برای جلوگیری از کلیپ، سطح کل '+(20*Math.log10(g)).toFixed(1)+' dB کم شد.':'میکس WAV آماده شد.');
    }catch(e){status('رندر خروجی انجام نشد: '+e.message)}
  }
  // --- API برای ضبط (js/recorder.js) ---
  function playBeat(when){ // بیت را در لحظه‌ی `when` (ساعت AudioContext) از ابتدا پخش می‌کند؛ با ولوم فعلی بیت
    const c=context(); stop(); const bs=c.createBufferSource(), g=c.createGain();
    bs.buffer=state.beat; g.gain.value=Number($('beatGain').value); bs.connect(g).connect(c.destination); bs.start(when);
    state.sources=[bs]; state.playing=true; state.startedAt=when; state.kind='beat'; $('studioStop').disabled=false; return bs;
  }
  function setVocal(b,name){ stop(); state.vocal=b; state.original.vocal=b; state.trimStart.vocal=0; state.vocalName=name; meta('vocalMeta',b,name); syncTrimInputs('vocal',b); update(); window.dispatchEvent(new Event('studio:vocal-changed')); }
  $('beatFile').addEventListener('change',e=>load('beat',e.target.files[0]));
  $('vocalFile').addEventListener('change',e=>load('vocal',e.target.files[0]));
  $('beatTrimApply').addEventListener('click',()=>applyTrim('beat')); $('beatTrimReset').addEventListener('click',()=>resetTrim('beat'));
  $('vocalTrimApply').addEventListener('click',()=>applyTrim('vocal')); $('vocalTrimReset').addEventListener('click',()=>resetTrim('vocal'));
  $('studioPlay').addEventListener('click',startPlayback);$('studioStop').addEventListener('click',stop);$('studioExport').addEventListener('click',exportMix);
  [['beatGain','beatGainOut','%'],['vocalGain','vocalGainOut','%']].forEach(([id,out])=>$(id).addEventListener('input',()=>$(out).textContent=Math.round(Number($(id).value)*100)+'%'));
  $('vocalOffset').addEventListener('input',()=>{$('vocalOffsetOut').textContent=Number($('vocalOffset').value).toFixed(3)+' s'});
  $('editSplit').addEventListener('click',()=>applyEdit('split'));
  $('editDelete').addEventListener('click',()=>applyEdit('delete'));
  $('editFadeIn').addEventListener('click',()=>applyEdit('fadeIn'));
  $('editFadeOut').addEventListener('click',()=>applyEdit('fadeOut'));
  $('editMove').addEventListener('click',()=>applyEdit('move'));
  $('editUndo').addEventListener('click',()=>historyStep(state.undo,state.redo));
  $('editRedo').addEventListener('click',()=>historyStep(state.redo,state.undo));
  window.addEventListener('studio:selection',refreshEditButtons);
  window.addEventListener('pagehide',stop);
  update();
  window.BeatStudio={getSplitPoints:()=>({beat:[...state.splitPoints.beat],vocal:[...state.splitPoints.vocal]}),getPlay:()=>({playing:state.playing,startedAt:state.startedAt,kind:state.kind}),getBuffers:()=>({beat:state.beat,vocal:state.vocal}),getNames:()=>({beat:state.beatName,vocal:state.vocalName}),load,wavBlob,setBeat,setVocal,playBeat,stop,context,applyTrim,resetTrim,edit:applyEdit,undo:()=>historyStep(state.undo,state.redo),redo:()=>historyStep(state.redo,state.undo)};
})();
