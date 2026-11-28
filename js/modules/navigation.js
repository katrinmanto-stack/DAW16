const VIEWS = ['master', 'tune', 'vocal', 'studio'], VIEW_ID = { master: 'Master', tune: 'Tune', vocal: 'Vocal', studio: 'Studio' };
const TAGLINES = {
  master: 'اندازه‌گیری استاندارد BS.1770 · لیمیتر با True Peak · مقایسه با لودنس برابر',
  tune: 'اتوتیون با چند مدل · طبیعی، مدرن، رباتی، ایرانی · تغییر رنگ صدا',
  vocal: 'هم‌صداهای وکال از روی خود صدای تو · هماهنگ با گام آهنگ',
  studio: 'ضبط وکال روی بیت · تحلیل وکال · تطبیق اولیهٔ تمپو و گام'
};
function setView(v) {
  for (const k of VIEWS) { const on = k === v; $('view' + VIEW_ID[k]).hidden = !on; $('tab' + VIEW_ID[k]).setAttribute('aria-selected', String(on)); }
  $('fileLine').hidden = v !== 'master';
  $('tagline').textContent = TAGLINES[v];
  vPause(); if (v !== 'master') pausePlay();
  if (v === 'tune' && V.which === 'B') vSetWhich(V.tL ? 'T' : 'A');
  vUpdateButtons();
  requestAnimationFrame(() => { drawWave(); drawSpec(); drawLT(); drawVocal(); });
}
function initTabs() {
  VIEWS.forEach((k, i) => {
    const id = 'tab' + VIEW_ID[k];
    $(id).addEventListener('click', () => setView(k));
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const to = VIEWS[(i + (e.key === 'ArrowLeft' ? 1 : VIEWS.length - 1)) % VIEWS.length];
      $('tab' + VIEW_ID[to]).focus(); setView(to); e.preventDefault();
    });
  });
}

/* ---------- وضعیت استودیو هارمونی ---------- */
