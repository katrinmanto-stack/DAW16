/* MAS STUDIO V16 workspace: local projects, autosave, undo/redo and Easy/Pro UI. */
(() => {
  'use strict';
  const DB_NAME = 'mas-studio-v16', STORE = 'projects', AUTO_ID = '__autosave__';
  const FILE_IDS = ['fileIn', 'refIn', 'beatFile', 'vocalFile'];
  const SKIP = new Set(['projectImportFile']);
  const $ = (id) => document.getElementById(id);
  const state = { db: null, projectId: AUTO_ID, projectName: 'پروژه بدون نام', undo: [], redo: [], lastSnapshot: '', restoring: false, timer: 0, fileCache: {} };

  function openDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('حافظه پروژه در این مرورگر پشتیبانی نمی‌شود.'));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); };
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error || new Error('خطا در باز کردن حافظه پروژه'));
    });
  }
  function transact(mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE, mode), store = tx.objectStore(STORE);
      let result; try { result = fn(store); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('عملیات ذخیره لغو شد'));
    });
  }
  function get(id) { return new Promise((resolve, reject) => { const tx = state.db.transaction(STORE), req = tx.objectStore(STORE).get(id); req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error); }); }
  function all() { return new Promise((resolve, reject) => { const tx = state.db.transaction(STORE), req = tx.objectStore(STORE).getAll(); req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error); }); }
  function snapshot() {
    const controls = [...document.querySelectorAll('input,select,textarea')].filter(el => el.id && !SKIP.has(el.id) && el.type !== 'file').map(el => ({ id: el.id, type: el.type, value: el.value, checked: 'checked' in el ? el.checked : undefined }));
    const files = { ...state.fileCache };
    for (const id of FILE_IDS) { const el = $(id); if (el && el.files && el.files[0]) files[id] = el.files[0]; }
    return { controls, files };
  }
  function signature(s) { return JSON.stringify(s.controls); }
  function setStatus(msg, bad = false) { const el = $('projectSaveState'); if (el) { el.textContent = msg; el.classList.toggle('status-error', bad); } }
  function updateHistoryButtons() { $('undoAction').disabled = state.undo.length < 2; $('redoAction').disabled = !state.redo.length; }
  function pushHistory() {
    if (state.restoring) return;
    const snap = snapshot(), sig = signature(snap);
    if (sig === state.lastSnapshot) return;
    state.undo.push(snap); if (state.undo.length > 60) state.undo.shift(); state.lastSnapshot = sig; state.redo.length = 0; updateHistoryButtons(); scheduleAutosave();
  }
  function restoreControls(snap) {
    if (!snap) return;
    state.restoring = true;
    try {
      for (const item of snap.controls || []) {
        const el = $(item.id); if (!el) continue;
        if (item.type === 'radio' || item.type === 'checkbox') el.checked = !!item.checked; else el.value = item.value;
        el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      for (const id of FILE_IDS) {
        const file = snap.files && snap.files[id], input = $(id); if (!file || !input) continue;
        try { const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) { console.warn('Could not restore file input', id, e); }
      }
    } finally { state.restoring = false; }
    state.lastSnapshot = signature(snapshot());
  }
  function undo() {
    if (state.undo.length < 2) return;
    const current = state.undo.pop(); state.redo.push(current); restoreControls(state.undo[state.undo.length - 1]); updateHistoryButtons(); scheduleAutosave();
  }
  function redo() {
    if (!state.redo.length) return;
    const next = state.redo.pop(); state.undo.push(next); restoreControls(next); updateHistoryButtons(); scheduleAutosave();
  }
  async function saveProject(id = state.projectId, name = state.projectName) {
    const snap = snapshot(), previous = await get(id);
    const record = { id, name, updatedAt: Date.now(), controls: snap.controls, files: snap.files, version: 16 };
    await transact('readwrite', store => store.put(record)); state.projectId = id; state.projectName = name;
    $('activeProjectName').textContent = name; setStatus('ذخیره شد · ' + new Date(record.updatedAt).toLocaleTimeString('fa-IR'));
    if (id !== AUTO_ID) await renderProjects();
    return record;
  }
  function scheduleAutosave() {
    if (!state.db || state.restoring) return;
    clearTimeout(state.timer); setStatus('تغییرات ذخیره‌نشده…');
    state.timer = setTimeout(() => saveProject(AUTO_ID, 'ذخیره خودکار').catch(e => setStatus('ذخیره خودکار ناموفق بود: ' + e.message, true)), 900);
  }
  async function loadProject(id) {
    const record = await get(id); if (!record) return;
    restoreControls({ controls: record.controls, files: record.files });
    state.projectId = id; state.projectName = record.name || 'پروژه بدون نام'; $('activeProjectName').textContent = state.projectName;
    state.undo = [snapshot()]; state.redo = []; state.lastSnapshot = signature(state.undo[0]); updateHistoryButtons(); setStatus('پروژه بارگذاری شد');
    $('projectDialog').close();
  }
  async function renderProjects() {
    const list = $('projectList'); if (!list || !state.db) return;
    const records = (await all()).filter(p => p.id !== AUTO_ID).sort((a,b) => b.updatedAt-a.updatedAt);
    list.replaceChildren();
    if (!records.length) { const p = document.createElement('p'); p.className = 'small muted'; p.textContent = 'هنوز پروژه‌ای ذخیره نشده است. از «ذخیره پروژه» استفاده کن.'; list.append(p); return; }
    for (const p of records) {
      const row = document.createElement('div'); row.className = 'project-row';
      const info = document.createElement('div'), title = document.createElement('strong'), meta = document.createElement('span');
      title.textContent = p.name; meta.className = 'small muted'; meta.textContent = new Date(p.updatedAt).toLocaleString('fa-IR'); info.append(title, meta);
      const actions = document.createElement('div'); actions.className = 'row';
      const load = document.createElement('button'); load.className = 'small primary'; load.textContent = 'باز کردن'; load.addEventListener('click', () => loadProject(p.id));
      const del = document.createElement('button'); del.className = 'small'; del.textContent = 'حذف'; del.addEventListener('click', async () => { if (!confirm('این پروژه حذف شود؟')) return; await transact('readwrite', s => s.delete(p.id)); renderProjects(); });
      actions.append(load, del); row.append(info, actions); list.append(row);
    }
  }
  async function createProject() {
    const name = $('newProjectName').value.trim() || 'پروژه جدید';
    const id = 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,7);
    await saveProject(id, name); $('newProjectName').value = ''; state.undo = [snapshot()]; state.redo = []; updateHistoryButtons(); $('projectDialog').close();
  }
  function downloadJSON(data, name) { const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500); }
  function blobToDataURL(blob) { return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); }); }
  function dataURLToFile(data, name, type, lastModified) { const [meta, body] = data.split(','); const mime = type || (meta.match(/data:([^;]+)/) || [,'application/octet-stream'])[1]; const bytes = atob(body || ''); const arr = new Uint8Array(bytes.length); for (let i=0;i<bytes.length;i++) arr[i] = bytes.charCodeAt(i); return new File([arr], name || 'audio-file', { type: mime, lastModified: lastModified || Date.now() }); }
  async function exportBackup() {
    const records = await all();
    for (const record of records) { const packed = {}; for (const [id, file] of Object.entries(record.files || {})) packed[id] = { name: file.name, type: file.type, lastModified: file.lastModified, data: await blobToDataURL(file) }; record.files = packed; }
    downloadJSON({ app: 'MAS STUDIO', version: 16, exportedAt: new Date().toISOString(), projects: records }, 'mas-studio-v16-backup.json');
  }
  async function importBackup(file) {
    const data = JSON.parse(await file.text()); if (data.app !== 'MAS STUDIO' || !Array.isArray(data.projects)) throw new Error('فایل پشتیبان معتبر نیست.');
    for (const record of data.projects) { if (!record || !record.id || !Array.isArray(record.controls)) continue; const restored = {}; for (const [id, f] of Object.entries(record.files || {})) { if (f && f.data) restored[id] = dataURLToFile(f.data, f.name, f.type, f.lastModified); } record.files = restored; }
    await transact('readwrite', store => data.projects.forEach(p => { if (p && p.id && Array.isArray(p.controls)) store.put(p); })); await renderProjects(); setStatus('پشتیبان بازیابی شد');
  }
  function setMode(mode) {
    const pro = mode === 'pro'; document.body.classList.toggle('pro-mode', pro); document.body.classList.toggle('easy-mode', !pro);
    $('easyMode').setAttribute('aria-pressed', String(!pro)); $('proMode').setAttribute('aria-pressed', String(pro));
    $('easyMode').classList.toggle('mode-active', !pro); $('proMode').classList.toggle('mode-active', pro);
    localStorage.setItem('mas-studio-mode', mode);
  }
  function enhanceHelp() {
    document.querySelectorAll('.ctl label[for]').forEach(label => {
      const input = $(label.htmlFor); if (!input || label.title) return;
      const name = label.textContent.trim(); label.title = `راهنما: ${name}. مقدار را کم‌کم تغییر بده و نتیجه را با پخش صدا بررسی کن.`;
    });
    document.querySelectorAll('.group h2').forEach(h => {
      const text = h.textContent.trim();
      if (/EQ|تعادل تُن|ترمیم صدا|دینامیک|استریو|تنظیمات پیشرفته|جبران تأخیر|هماهنگ‌سازی/.test(text)) h.closest('.group')?.classList.add('pro-only');
    });
  }
  function wire() {
    document.addEventListener('input', e => { if (e.target.matches('input:not([type=file]),select,textarea')) pushHistory(); }, true);
    document.addEventListener('change', e => { if (e.target.matches('input:not([type=file]),select,textarea')) pushHistory(); }, true);
    // Capture File objects before the original application clears the input value.
    document.addEventListener('change', e => { if (FILE_IDS.includes(e.target.id)) { const f = e.target.files && e.target.files[0]; if (f) state.fileCache[e.target.id] = f; scheduleAutosave(); } }, true);
    $('undoAction').addEventListener('click', undo); $('redoAction').addEventListener('click', redo);
    $('easyMode').addEventListener('click', () => setMode('easy')); $('proMode').addEventListener('click', () => setMode('pro'));
    $('projectManagerOpen').addEventListener('click', () => { renderProjects(); $('projectDialog').showModal(); });
    $('projectDialogClose').addEventListener('click', () => $('projectDialog').close());
    $('projectSaveNow').addEventListener('click', async () => { const name = prompt('نام پروژه را وارد کن:', state.projectName) || state.projectName; await saveProject(state.projectId === AUTO_ID ? 'p_' + Date.now().toString(36) : state.projectId, name); });
    $('projectCreate').addEventListener('click', () => createProject().catch(e => setStatus(e.message, true)));
    $('projectExport').addEventListener('click', () => exportBackup().catch(e => setStatus(e.message, true)));
    $('projectImportFile').addEventListener('change', e => { const f=e.target.files[0]; if(f) importBackup(f).catch(err => setStatus('بازیابی ناموفق: '+err.message,true)); e.target.value=''; });
    window.addEventListener('beforeunload', () => { if (state.db) saveProject(AUTO_ID, 'ذخیره خودکار'); });
  }
  async function init() {
    enhanceHelp(); wire(); setMode(localStorage.getItem('mas-studio-mode') || 'easy');
    try { state.db = await openDB(); const auto = await get(AUTO_ID); if (auto) { restoreControls(auto); setStatus('آخرین وضعیت محلی آماده است'); } }
    catch (e) { setStatus('ذخیره پروژه در دسترس نیست: ' + e.message, true); }
    const initial = snapshot(); state.undo = [initial]; state.lastSnapshot = signature(initial); updateHistoryButtons();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init().catch(e => setStatus(e.message,true)), { once: true });
  else init().catch(e => setStatus(e.message,true));
})();
