/* MAS STUDIO workspace: local projects, autosave, undo/redo and Easy/Pro mode.
   All data stays on this device (IndexedDB). Nothing is uploaded anywhere. */
(() => {
  'use strict';
  const DB_NAME = 'mas-studio-v16', STORE = 'projects', AUTO_ID = '__autosave__', ACTIVE_KEY = 'mas-studio-active', MODE_KEY = 'mas-studio-mode';
  const FILE_IDS = ['fileIn', 'refIn', 'beatFile', 'vocalFile'];
  /* کنترل‌هایی که نباید ذخیره شوند: یا موقتی‌اند یا به داده‌ی لحظه‌ای برنامه وابسته‌اند (نسخه‌ی اصلاح‌شده‌ی وکال، میکروفون انتخابی…) */
  const SKIP_IDS = new Set(['projectImportFile', 'newProjectName', 'presetName', 'recDevice', 'vUseTuned', 'quickFile']);
  const SKIP_NAMES = new Set(['ab', 'vab', 'tvab']);
  const $ = (id) => document.getElementById(id);
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* حالت خصوصی یا بسته */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* */ } }
  };
  const state = { db: null, projectId: AUTO_ID, projectName: 'پروژه بدون نام', undo: [], redo: [], lastSig: '', restoring: false, saveTimer: 0, histTimer: 0, fileCache: {}, pending: null };

  /* ---------- IndexedDB ---------- */
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('حافظه پروژه در این مرورگر پشتیبانی نمی‌شود.'));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('خطا در باز کردن حافظه پروژه'));
    });
  }
  function transact(mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE, mode), store = tx.objectStore(STORE);
      let result; try { result = fn(store); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('عملیات ذخیره لغو شد'));
    });
  }
  const get = (id) => new Promise((resolve, reject) => { const req = state.db.transaction(STORE).objectStore(STORE).get(id); req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error); });
  const all = () => new Promise((resolve, reject) => { const req = state.db.transaction(STORE).objectStore(STORE).getAll(); req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error); });

  /* ---------- وضعیت کنترل‌ها ---------- */
  const persistable = (el) => el.id && !SKIP_IDS.has(el.id) && !SKIP_NAMES.has(el.name) && el.type !== 'file' && el.type !== 'button';
  function snapshot() {
    const controls = [];
    document.querySelectorAll('input,select,textarea').forEach((el) => {
      if (!persistable(el)) return;
      controls.push({ id: el.id, type: el.type, value: el.value, checked: (el.type === 'checkbox' || el.type === 'radio') ? el.checked : undefined });
    });
    const files = { ...state.fileCache };
    for (const id of FILE_IDS) { const el = $(id); if (el && el.files && el.files[0]) files[id] = el.files[0]; }
    return { controls, files };
  }
  const signature = (s) => s.controls.map((c) => c.id + '=' + (c.checked === undefined ? c.value : (c.checked ? 1 : 0))).join('|');
  const filesSig = (files) => Object.keys(files || {}).sort().map((k) => k + ':' + files[k].name + ':' + files[k].size + ':' + files[k].lastModified).join('|');
  function fire(el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }

  /* فقط کنترل‌هایی که واقعاً فرق دارند عوض می‌شوند؛ این‌طور واگرد سریع است و اپ صدها رویداد بی‌خود نمی‌گیرد */
  function applyControls(controls) {
    state.restoring = true;
    try {
      for (const item of controls || []) {
        const el = $(item.id); if (!el || !persistable(el)) continue;
        if (item.type === 'radio' || item.type === 'checkbox') {
          const want = !!item.checked; if (el.checked === want) continue;
          if (item.type === 'radio' && !want) continue; // رادیوی دیگر گروه روشن می‌شود و این را خاموش می‌کند
          if (el.disabled) continue;
          el.checked = want; el.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (el.value !== item.value) {
          if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === item.value)) continue;
          el.value = item.value; fire(el);
        }
      }
    } finally { state.restoring = false; }
    state.lastSig = signature(snapshot());
  }
  function setFile(id, file) {
    const input = $(id); if (!input || !file) return false;
    const cur = input.files && input.files[0];
    if (cur && cur.name === file.name && cur.size === file.size && cur.lastModified === file.lastModified) return false;
    try { const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; state.fileCache[id] = file; input.dispatchEvent(new Event('change', { bubbles: true })); return true; }
    catch (e) { console.warn('Could not restore file input', id, e); return false; }
  }

  /* ---------- آهنگ اصلی: تنظیمات بعد از اتمام بارگذاری اعمال می‌شود ----------
     afterLoad() بعد از هر بارگذاری پریست و «تنظیم خودکار» را اجرا می‌کند و مقدارهای ذخیره‌شده را پاک می‌کرد. */
  function applyPendingNow() {
    const p = state.pending; if (!p) return; state.pending = null; clearTimeout(p.timer);
    applyControls(p.controls); resetHistory();
    setStatus(p.message || 'پروژه بارگذاری شد');
  }
  window.MAS_onTrackReady = function () {
    const p = state.pending; if (!p) return;
    const isExample = typeof S !== 'undefined' && S && S.isExample;
    if (p.waitFile ? (!isExample && S.name === p.fileName) : isExample) applyPendingNow();
  };
  function restoreRecord(record, message) {
    const files = record.files || {};
    state.pending = { controls: record.controls || [], waitFile: !!files.fileIn, fileName: files.fileIn ? files.fileIn.name : '', message, timer: 0 };
    state.pending.timer = setTimeout(applyPendingNow, 25000);
    // فایل‌های استودیو و مرجع از مسیر خودشان لود می‌شوند و به ترتیب تنظیمات وابسته نیستند
    for (const id of ['beatFile', 'vocalFile', 'refIn']) setFile(id, files[id]);
    if (files.fileIn) setFile('fileIn', files.fileIn);
    else if (typeof S !== 'undefined' && S && S.an) applyPendingNow();
    else if (typeof S === 'undefined') applyPendingNow();
  }

  /* ---------- واگرد / از نو ---------- */
  function setStatus(msg, bad = false) { const el = $('projectSaveState'); if (el) { el.textContent = msg; el.classList.toggle('status-error', bad); } }
  function updateHistoryButtons() { const u = $('undoAction'), r = $('redoAction'); if (u) u.disabled = state.undo.length < 2; if (r) r.disabled = !state.redo.length; }
  function resetHistory() { const s = snapshot(); state.undo = [s]; state.redo = []; state.lastSig = signature(s); updateHistoryButtons(); }
  function pushHistory() {
    if (state.restoring) return;
    const snap = snapshot(), sig = signature(snap);
    if (sig === state.lastSig) return;
    state.undo.push(snap); if (state.undo.length > 60) state.undo.shift();
    state.lastSig = sig; state.redo.length = 0; updateHistoryButtons(); scheduleAutosave();
  }
  const queueHistory = () => { clearTimeout(state.histTimer); state.histTimer = setTimeout(pushHistory, 450); };   // یک کشیدن اسلایدر = یک مرحله
  const flushHistory = () => { clearTimeout(state.histTimer); pushHistory(); };
  function undo() { flushHistory(); if (state.undo.length < 2) return; state.redo.push(state.undo.pop()); applyControls(state.undo[state.undo.length - 1].controls); updateHistoryButtons(); scheduleAutosave(); }
  function redo() { flushHistory(); if (!state.redo.length) return; const next = state.redo.pop(); state.undo.push(next); applyControls(next.controls); updateHistoryButtons(); scheduleAutosave(); }

  /* ---------- ذخیره ---------- */
  async function saveProject(id, name) {
    const snap = snapshot(), previous = await get(id), sig = filesSig(snap.files);
    // فایل‌های صوتی بزرگ‌اند؛ اگر تغییر نکرده‌اند دوباره نوشته نمی‌شوند
    const files = previous && previous.filesSig === sig ? previous.files : snap.files;
    const record = { id, name, updatedAt: Date.now(), controls: snap.controls, files, filesSig: sig, version: 18 };
    await transact('readwrite', (store) => store.put(record));
    return record;
  }
  function showActive() { const el = $('activeProjectName'); if (el) el.textContent = state.projectId === AUTO_ID ? 'پروژه بدون نام' : state.projectName; }
  function setActive(id, name) { state.projectId = id; state.projectName = name; ls.set(ACTIVE_KEY, id); showActive(); }
  function scheduleAutosave() {
    if (!state.db || state.restoring) return;
    clearTimeout(state.saveTimer); setStatus('تغییرات ذخیره‌نشده…');
    state.saveTimer = setTimeout(autosaveNow, 900);
  }
  async function autosaveNow() {
    clearTimeout(state.saveTimer); if (!state.db) return;
    try { const r = await saveProject(state.projectId, state.projectId === AUTO_ID ? 'ذخیره خودکار' : state.projectName); setStatus('ذخیره شد · ' + new Date(r.updatedAt).toLocaleTimeString('fa-IR')); }
    catch (e) { setStatus('ذخیره خودکار ناموفق بود: ' + e.message, true); }
  }
  async function saveNow() {
    flushHistory();
    if (state.projectId === AUTO_ID) {
      const name = prompt('نام پروژه را وارد کن:', 'پروژه جدید');
      if (name === null) return;                       // انصراف = هیچ ذخیره‌ای انجام نشود
      const id = 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
      await saveProject(id, name.trim() || 'پروژه جدید'); setActive(id, name.trim() || 'پروژه جدید');
    } else await saveProject(state.projectId, state.projectName);
    setStatus('پروژه ذخیره شد · ' + new Date().toLocaleTimeString('fa-IR')); await renderProjects();
  }
  async function createProject() {
    flushHistory();
    const name = $('newProjectName').value.trim() || 'پروژه جدید';
    const id = 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    await saveProject(id, name); setActive(id, name); $('newProjectName').value = '';
    setStatus('پروژه «' + name + '» ساخته شد'); closeDialog('projectDialog');
  }
  async function loadProject(id) {
    const record = await get(id); if (!record) return;
    flushHistory(); setActive(id, record.name || 'پروژه بدون نام');
    restoreRecord(record, 'پروژه بارگذاری شد'); closeDialog('projectDialog');
  }
  async function deleteProject(id) {
    await transact('readwrite', (s) => s.delete(id));
    if (id === state.projectId) { setActive(AUTO_ID, 'پروژه بدون نام'); }
    await renderProjects();
  }
  async function renderProjects() {
    const list = $('projectList'); if (!list || !state.db) return;
    const records = (await all()).filter((p) => p.id !== AUTO_ID).sort((a, b) => b.updatedAt - a.updatedAt);
    list.replaceChildren();
    if (!records.length) { const p = document.createElement('p'); p.className = 'small muted'; p.textContent = 'هنوز پروژه‌ای ذخیره نشده است. از «ذخیره پروژه» استفاده کن.'; list.append(p); return; }
    for (const p of records) {
      const row = document.createElement('div'); row.className = 'project-row' + (p.id === state.projectId ? ' active' : '');
      const info = document.createElement('div'), title = document.createElement('strong'), meta = document.createElement('span');
      title.textContent = p.name; meta.className = 'small muted'; meta.textContent = new Date(p.updatedAt).toLocaleString('fa-IR'); info.append(title, meta);
      const actions = document.createElement('div'); actions.className = 'row';
      const load = document.createElement('button'); load.type = 'button'; load.className = 'small primary'; load.textContent = 'باز کردن'; load.addEventListener('click', () => loadProject(p.id).catch((e) => setStatus(e.message, true)));
      const del = document.createElement('button'); del.type = 'button'; del.className = 'small'; del.textContent = 'حذف';
      del.addEventListener('click', () => { if (confirm('این پروژه حذف شود؟')) deleteProject(p.id).catch((e) => setStatus(e.message, true)); });
      actions.append(load, del); row.append(info, actions); list.append(row);
    }
  }

  /* ---------- پشتیبان JSON ---------- */
  function downloadJSON(data, name) { const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500); }
  const blobToDataURL = (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
  function dataURLToFile(data, name, type, lastModified) {
    const [meta, body] = data.split(','); const mime = type || (meta.match(/data:([^;]+)/) || [, 'application/octet-stream'])[1];
    const bytes = atob(body || ''), arr = new Uint8Array(bytes.length); for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    return new File([arr], name || 'audio-file', { type: mime, lastModified: lastModified || Date.now() });
  }
  async function exportBackup() {
    const records = (await all()).filter((r) => r.id !== AUTO_ID);
    for (const record of records) { const packed = {}; for (const [id, file] of Object.entries(record.files || {})) packed[id] = { name: file.name, type: file.type, lastModified: file.lastModified, data: await blobToDataURL(file) }; record.files = packed; }
    downloadJSON({ app: 'MAS STUDIO', version: 18, exportedAt: new Date().toISOString(), projects: records }, 'mas-studio-backup.json');
  }
  async function importBackup(file) {
    const data = JSON.parse(await file.text()); if (data.app !== 'MAS STUDIO' || !Array.isArray(data.projects)) throw new Error('فایل پشتیبان معتبر نیست.');
    const ok = [];
    for (const record of data.projects) {
      if (!record || !record.id || record.id === AUTO_ID || !Array.isArray(record.controls)) continue;
      const restored = {}; for (const [id, f] of Object.entries(record.files || {})) if (f && f.data) restored[id] = dataURLToFile(f.data, f.name, f.type, f.lastModified);
      record.files = restored; record.filesSig = filesSig(restored); ok.push(record);
    }
    await transact('readwrite', (store) => ok.forEach((p) => store.put(p))); await renderProjects(); setStatus(ok.length + ' پروژه بازیابی شد');
  }

  /* ---------- حالت ساده / حرفه‌ای ---------- */
  function setMode(mode) {
    const pro = mode !== 'easy'; document.body.classList.toggle('pro-mode', pro); document.body.classList.toggle('easy-mode', !pro);
    for (const [id, on] of [['easyMode', !pro], ['proMode', pro]]) { const b = $(id); if (!b) continue; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('mode-active', on); }
    ls.set(MODE_KEY, pro ? 'pro' : 'easy');
    if (window.MASNav && window.MASNav.ensurePane) window.MASNav.ensurePane();
  }

  /* ---------- دیالوگ‌ها ---------- */
  function openDialog(id) { const d = $(id); if (!d) return; if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else d.setAttribute('open', ''); }
  function closeDialog(id) { const d = $(id); if (!d) return; if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }
  window.MASDialog = { open: openDialog, close: closeDialog };

  function wire() {
    const isField = (t) => t && t.matches && t.matches('input:not([type=file]),select,textarea');
    document.addEventListener('input', (e) => { if (isField(e.target)) queueHistory(); }, true);
    document.addEventListener('change', (e) => {
      if (isField(e.target)) flushHistory();
      if (FILE_IDS.includes(e.target.id)) { const f = e.target.files && e.target.files[0]; if (f) { state.fileCache[e.target.id] = f; scheduleAutosave(); } }
    }, true);
    $('undoAction').addEventListener('click', undo); $('redoAction').addEventListener('click', redo);
    $('easyMode').addEventListener('click', () => setMode('easy')); $('proMode').addEventListener('click', () => setMode('pro'));
    $('projectManagerOpen').addEventListener('click', () => { renderProjects().catch(() => {}); openDialog('projectDialog'); });
    $('projectDialogClose').addEventListener('click', () => closeDialog('projectDialog'));
    $('projectSaveNow').addEventListener('click', () => saveNow().catch((e) => setStatus('ذخیره ناموفق بود: ' + e.message, true)));
    $('projectCreate').addEventListener('click', () => createProject().catch((e) => setStatus(e.message, true)));
    $('projectExport').addEventListener('click', () => exportBackup().catch((e) => setStatus(e.message, true)));
    $('projectImportFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) importBackup(f).catch((err) => setStatus('بازیابی ناموفق: ' + err.message, true)); e.target.value = ''; });
    $('settingsClearAuto').addEventListener('click', async () => {
      if (!state.db || !confirm('ذخیره‌ی خودکار این دستگاه پاک شود؟ پروژه‌های نام‌دار می‌مانند.')) return;
      try { await transact('readwrite', (s) => s.delete(AUTO_ID)); setStatus('ذخیره‌ی خودکار پاک شد'); } catch (e) { setStatus(e.message, true); }
    });
    // کلیک روی پس‌زمینه‌ی دیالوگ آن را می‌بندد
    document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) closeDialog(d.id); }));
    // اندروید همیشه pagehide نمی‌فرستد؛ وقتی برنامه به پس‌زمینه می‌رود فوراً ذخیره می‌کنیم
    const flushSave = () => { if (state.db && state.saveTimer) autosaveNow(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
    window.addEventListener('pagehide', flushSave);
  }

  async function init() {
    wire(); setMode(ls.get(MODE_KEY) || 'pro');
    const initial = snapshot(); state.undo = [initial]; state.lastSig = signature(initial); updateHistoryButtons();
    try {
      state.db = await openDB();
      let id = ls.get(ACTIVE_KEY) || AUTO_ID, record = await get(id);
      if (!record && id !== AUTO_ID) { id = AUTO_ID; record = await get(id); }
      if (record) { setActive(id, id === AUTO_ID ? 'پروژه بدون نام' : (record.name || 'پروژه بدون نام')); restoreRecord(record, 'آخرین وضعیت این دستگاه بازیابی شد'); }
      else { setActive(AUTO_ID, 'پروژه بدون نام'); setStatus('ذخیره‌سازی خودکار آماده است'); }
    } catch (e) { setStatus('ذخیره پروژه در دسترس نیست: ' + e.message, true); }
  }
  const boot = () => init().catch((e) => setStatus(e.message, true));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
})();
