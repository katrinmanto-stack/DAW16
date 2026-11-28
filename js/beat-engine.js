/* Beat/Vocal playback, recording and mix export. Independent from legacy mastering DSP. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { ctx:null, beat:null, vocal:null, beatName:'', vocalName:'', sources:[], playing:false, startedAt:0, offset:0 };
  const context = () => (typeof window.getSharedAudioContext === 'function' && window.getSharedAudioContext()) || state.ctx || (state.ctx = new (window.AudioContext || window.webkitAudioContext)());
  const fmt = n => `${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`;
  const status = t => { $('studioStatus').textContent = t; };
  async function decode(file) {
    if(typeof window.decodeToBuffer==='function')return window.decodeToBuffer(file); // با نرخ واقعی فایل
    const c=context(); const data=await file.arrayBuffer();
    return c.decodeAudioData(data.slice(0));
  }
  function meta(id,b,name){ $(id).textContent = `\u2068${name}\u2069 · ${b.numberOfChannels} کانال · \u2066${b.sampleRate} Hz\u2069 · \u2066${fmt(b.duration)}\u2069`; } // نام فایل و عددها جدا (ایزوله) تا ترتیب جمله در متن راست‌به‌چپ به‌هم نخورد
  async function load(kind,file) {
    if(!file)return;
    try {
      status('در حال بارگذاری و دیکد فایل…'); const b=await decode(file);
      state[kind]=b; state[kind+'Name']=file.name; meta(kind==='beat'?'beatMeta':'vocalMeta',b,file.name);
      update(); status('فایل با موفقیت بارگذاری شد.');
    } catch(e) { status('خواندن فایل ناموفق بود؛ فرمت صوتی دیگری را امتحان کن.'); }
  }
  function update(){
    $('studioPlay').disabled=!(state.beat&&state.vocal); $('studioExport').disabled=!(state.beat&&state.vocal);
    window.dispatchEvent(new Event('studio:update')); $('analyzeVocal').disabled=!state.vocal; $('analyzeBeat').disabled=!state.beat; $('detectInstruments').disabled=!state.beat; $('matchTracks').disabled=!(state.beat&&state.vocal); if($('smartBuild'))$('smartBuild').disabled=!(state.beat&&state.vocal); if($('syncSuggest')){$('syncSuggest').disabled=!(state.beat&&state.vocal);$('syncApply').disabled=!state.beat;}
  }
  function setBeat(b,name){stop();state.beat=b;state.beatName=name;meta('beatMeta',b,name);update();window.dispatchEvent(new Event('studio:beat-changed'));}
  function stop(){ state.sources.forEach(s=>{try{s.stop()}catch(_){}}); state.sources=[]; state.playing=false; $('studioStop').disabled=true; $('studioPlay').disabled=!(state.beat&&state.vocal); }
  function startPlayback(){
    if(!state.beat||!state.vocal)return;
    stop(); const c=context(); if(c.state==='suspended') c.resume();
    const now=c.currentTime+0.08, off=Number($('vocalOffset').value), bg=c.createGain(),vg=c.createGain();
    bg.gain.value=Number($('beatGain').value); vg.gain.value=Number($('vocalGain').value);
    bg.connect(c.destination); vg.connect(c.destination);
    const bs=c.createBufferSource(),vs=c.createBufferSource(); bs.buffer=state.beat;vs.buffer=state.vocal;bs.connect(bg);vs.connect(vg);
    bs.start(now+Math.max(0,-off)); vs.start(now+Math.max(0,off));
    state.sources=[bs,vs];state.playing=true;state.startedAt=now;state.offset=off;
    $('studioStop').disabled=false; $('studioPlay').disabled=true;
    bs.onended=()=>{if(state.playing)stop()};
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
    state.sources=[bs]; state.playing=true; $('studioStop').disabled=false; return bs;
  }
  function setVocal(b,name){ stop(); state.vocal=b; state.vocalName=name; meta('vocalMeta',b,name); update(); window.dispatchEvent(new Event('studio:vocal-changed')); }
  $('beatFile').addEventListener('change',e=>load('beat',e.target.files[0]));
  $('vocalFile').addEventListener('change',e=>load('vocal',e.target.files[0]));
  $('studioPlay').addEventListener('click',startPlayback);$('studioStop').addEventListener('click',stop);$('studioExport').addEventListener('click',exportMix);
  [['beatGain','beatGainOut','%'],['vocalGain','vocalGainOut','%']].forEach(([id,out])=>$(id).addEventListener('input',()=>$(out).textContent=Math.round(Number($(id).value)*100)+'%'));
  $('vocalOffset').addEventListener('input',()=>{$('vocalOffsetOut').textContent=Number($('vocalOffset').value).toFixed(3)+' s'});
  window.addEventListener('pagehide',stop);
  update();
  window.BeatStudio={getBuffers:()=>({beat:state.beat,vocal:state.vocal}),getNames:()=>({beat:state.beatName,vocal:state.vocalName}),load,wavBlob,setBeat,setVocal,playBeat,stop,context};
})();
