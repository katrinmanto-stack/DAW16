// Static checks on index.html + the browser scripts (no browser needed): ids, sub-tabs, shipped files.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const idSet = new Set(ids);
const jsFiles = [...fs.readdirSync(path.join(ROOT, 'js', 'modules')).filter((f) => f.endsWith('.js')).map((f) => 'js/modules/' + f),
  ...fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js') && f !== 'app.js').map((f) => 'js/' + f)];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('index.html: no duplicate element ids', () => {
  const seen = new Set(), dup = [];
  for (const id of ids) { if (seen.has(id)) dup.push(id); seen.add(id); }
  assert.deepEqual(dup, []);
});

test('every id the scripts look up with $(…) / getElementById exists in index.html (or is created at runtime)', () => {
  const dynamic = new Set(); // ids created by scripts: collect them from `id = '…'` / `id="…"` assignments inside the JS
  for (const f of jsFiles) for (const m of read(f).matchAll(/(?:\.id\s*=\s*|\bid\s*:\s*|\sid=\\?["'])['"]?([A-Za-z][\w-]*)/g)) dynamic.add(m[1]);
  const missing = [];
  for (const f of jsFiles) {
    for (const m of read(f).matchAll(/(?:\$|getElementById)\(\s*'([A-Za-z][\w-]*)'\s*\)/g)) {
      if (!idSet.has(m[1]) && !dynamic.has(m[1])) missing.push(f + ': #' + m[1]);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('every sub-tab button points to at least one pane group in its own screen', () => {
  const screens = html.split(/<(?:div|section) class="view" id="view(?!Home)/).slice(1);
  assert.ok(screens.length >= 4, 'expected the four work screens');
  for (const sc of screens) {
    const bar = sc.match(/<div class="subtabs"[^>]*>([\s\S]*?)<\/div>/);
    if (!bar) continue;
    const panes = [...bar[1].matchAll(/data-pane="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(panes.length >= 4, 'sub-tab bar should list its panes');
    const rest = sc.slice(bar.index + bar[0].length);
    for (const p of panes) assert.ok(new RegExp('data-pane="' + p + '"').test(rest), 'no content for sub-tab "' + p + '"');
  }
});

test('bottom dock + home tiles only target views that exist', () => {
  const views = new Set([...html.matchAll(/id="view([A-Z][A-Za-z]*)"/g)].map((m) => m[1].toLowerCase()));
  for (const v of ['home', 'master', 'tune', 'vocal', 'studio']) assert.ok(views.has(v), 'missing view ' + v);
  const shell = read('js/shell.js'), dialogs = { projects: 'projectDialog', settings: 'settingsDialog' };
  for (const m of html.matchAll(/data-go="([a-z]+)"/g)) {
    if (dialogs[m[1]]) { assert.ok(idSet.has(dialogs[m[1]]), 'missing dialog #' + dialogs[m[1]]); assert.ok(shell.includes(m[1]), 'shell.js does not handle "' + m[1] + '"'); }
    else assert.ok(views.has(m[1]), 'data-go="' + m[1] + '" has no screen');
  }
});

test('index.html ships only files that exist (scripts, styles, no stale v15–v17 files)', () => {
  for (const m of html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g)) {
    if (m[1] === 'css/fonts.css' || m[1] === 'js/app.js') continue; // build outputs
    assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1] + ' is referenced but missing');
  }
  for (const stale of ['css/v15.css', 'css/v16.css', 'css/v17.css', 'js/v16-workspace.js']) assert.ok(!html.includes(stale) && !fs.existsSync(path.join(ROOT, stale)), stale + ' should be gone');
});

test('easy mode only hides the three optional master groups (essentials stay visible)', () => {
  const pro = [...html.matchAll(/data-level="pro"/g)].length;
  const groups = [...html.matchAll(/<div class="group"[^>]*data-level="pro"/g)].length;
  assert.ok(groups >= 1);
  assert.ok(!/id="syncSuggest"[^>]*data-level/.test(html) && !/<[^>]*data-level="pro"[^>]*id="(?:studioExport|smartBuild|beatFile|vocalFile)"/.test(html));
  assert.ok(pro < 12, 'too many controls are hidden in easy mode: ' + pro);
});
