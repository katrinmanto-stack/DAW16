const VIEWS = ['home', 'master', 'tune', 'vocal', 'studio'], VIEW_ID = { home: 'Home', master: 'Master', tune: 'Tune', vocal: 'Vocal', studio: 'Studio' };
const TITLES = { home: 'خانه', master: 'مسترینگ', tune: 'اتوتیون', vocal: 'هارمونی وکال', studio: 'استودیو' };
const TAGLINES = {
  home: 'مسترینگ هوشمند · اتوتیون · هارمونی وکال · استودیوی ضبط و میکس',
  master: 'اندازه‌گیری استاندارد BS.1770 · لیمیتر با True Peak · مقایسه با لودنس برابر',
  tune: 'اتوتیون با چند مدل · طبیعی، مدرن، رباتی، ایرانی · تغییر رنگ صدا',
  vocal: 'هم‌صداهای وکال از روی خود صدای تو · هماهنگ با گام آهنگ',
  studio: 'ضبط وکال روی بیت · تحلیل وکال · تطبیق اولیهٔ تمپو و گام'
};
let curView = 'home';
function setView(v, opts) {
  opts = opts || {};
  for (const k of VIEWS) { const on = k === v; $('view' + VIEW_ID[k]).hidden = !on; $('tab' + VIEW_ID[k]).setAttribute('aria-selected', String(on)); }
  document.body.dataset.view = v; $('screenTitle').textContent = TITLES[v];
  $('fileLine').hidden = v !== 'master';
  $('tagline').textContent = TAGLINES[v];
  vPause(); if (v !== 'master') pausePlay();
  if (v === 'tune' && V.which === 'B') vSetWhich(V.tL ? 'T' : 'A');
  vUpdateButtons();
  if (v !== curView && !opts.keepScroll) window.scrollTo(0, 0);
  // دکمه‌ی برگشت اندروید: هر صفحه یک گام تاریخچه دارد تا «برگشت» اول به صفحه‌ی قبلی ببرد، نه از برنامه بیرون
  if (!opts.fromPop) { try { if (v !== curView || opts.init) history[opts.init ? 'replaceState' : 'pushState']({ v: v }, '', '#' + v); } catch (e) { /* file:// */ } }
  curView = v;
  requestAnimationFrame(() => { drawWave(); drawSpec(); drawLT(); drawVocal(); window.dispatchEvent(new Event('mas:view')); });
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
  window.addEventListener('popstate', (e) => { const v = e.state && VIEWS.includes(e.state.v) ? e.state.v : 'home'; setView(v, { fromPop: true }); });
  setView('home', { init: true });
}

/* ---------- وضعیت استودیو هارمونی ---------- */
