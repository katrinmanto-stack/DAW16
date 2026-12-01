/* MAS STUDIO shell: home tiles, quick-start sheet, dialogs and the in-screen sub-tabs (EQ / دینامیک / …). */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const VIEW_OF = { master: 'viewMaster', tune: 'viewTune', vocal: 'viewVocal', studio: 'viewStudio' };
  const open = (id) => window.MASDialog && window.MASDialog.open(id);
  const close = (id) => window.MASDialog && window.MASDialog.close(id);

  /* ---------- sub-tabs ---------- */
  const active = {};   // view -> pane
  const bars = () => [...document.querySelectorAll('.subtabs[data-view]')];
  const proHidden = (btn) => btn.dataset.level === 'pro' && document.body.classList.contains('easy-mode');
  function select(view, pane) {
    const root = $(VIEW_OF[view]); if (!root) return;
    active[view] = pane;
    root.querySelectorAll('[data-pane]').forEach((el) => { if (!el.matches('.subtabs button')) el.classList.toggle('pane-on', el.dataset.pane === pane); });
    root.querySelectorAll('.card.controls').forEach((card) => {
      const paned = card.querySelectorAll('.group[data-pane]').length, alwaysOn = card.querySelectorAll('.group:not([data-pane])').length;
      card.classList.toggle('pane-empty', paned > 0 && !alwaysOn && !card.querySelector('.pane-on'));
    });
    const bar = root.querySelector('.subtabs');
    bar.querySelectorAll('button').forEach((b) => { const on = b.dataset.pane === pane; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; b.classList.toggle('on', on); });
    const on = bar.querySelector('button[aria-selected="true"]'); if (on && on.scrollIntoView) { try { on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* قدیمی */ } }
    window.dispatchEvent(new Event('mas:pane'));
  }
  function ensurePane() {
    bars().forEach((bar) => {
      const view = bar.dataset.view, btns = [...bar.querySelectorAll('button')], cur = btns.find((b) => b.dataset.pane === active[view]);
      if (!cur || proHidden(cur)) { const first = btns.find((b) => !proHidden(b)); if (first) select(view, first.dataset.pane); }
    });
  }
  function initSubtabs() {
    bars().forEach((bar) => {
      const view = bar.dataset.view, btns = [...bar.querySelectorAll('button')];
      btns.forEach((b, i) => {
        b.addEventListener('click', () => select(view, b.dataset.pane));
        b.addEventListener('keydown', (e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const vis = btns.filter((x) => !proHidden(x)), k = vis.indexOf(b), to = vis[(k + (e.key === 'ArrowLeft' ? 1 : vis.length - 1)) % vis.length];
          to.focus(); select(view, to.dataset.pane); e.preventDefault();
        });
      });
      select(view, btns[0].dataset.pane);
    });
    ensurePane();
  }
  window.MASNav = { select, ensurePane };

  /* ---------- رفتن به یک بخش ---------- */
  const go = (v) => { if (typeof setView === 'function') setView(v); };
  function quick(kind) {
    close('quickDialog');
    if (kind === 'master') { go('master'); select('master', 'base'); const f = $('fileIn'); if (f) f.click(); }
    else if (kind === 'tune') { go('tune'); select('tune', 'model'); const f = $('tIn'); if (f) f.click(); }
    else if (kind === 'record') { go('studio'); select('studio', 'rec'); setTimeout(() => { const p = $('recPanel'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'start' }); }, 60); }
    else if (kind === 'projects') $('projectManagerOpen').click();
  }

  function init() {
    initSubtabs();
    document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.go;
      if (VIEW_OF[t]) go(t); else if (t === 'projects') $('projectManagerOpen').click(); else if (t === 'settings') open('settingsDialog');
    }));
    document.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => quick(b.dataset.quick)));
    $('homeNew').addEventListener('click', () => open('quickDialog'));
    $('quickAdd').addEventListener('click', () => open('quickDialog'));
    $('quickClose').addEventListener('click', () => close('quickDialog'));
    $('settingsOpen').addEventListener('click', () => open('settingsDialog'));
    $('homeSettings').addEventListener('click', () => open('settingsDialog'));
    $('settingsClose').addEventListener('click', () => close('settingsDialog'));
    $('appHome').addEventListener('click', () => go('home'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
