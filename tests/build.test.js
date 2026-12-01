const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const { ROOT } = require('./helpers');
const build = require('../scripts/build.js'), patch = require('../scripts/patch-android.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ms-test-'));
const quiet = (fn) => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { return fn(); } finally { console.log = l; console.warn = w; } };

test('build: js/app.js is generated from all modules and parses', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'js', 'modules'), { recursive: true });
  for (const n of build.ORDER) fs.copyFileSync(path.join(ROOT, 'js', 'modules', n), path.join(root, 'js', 'modules', n));
  quiet(() => build.buildBundle(root));
  const out = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  for (const n of build.ORDER) assert.ok(out.includes('/* ===== ' + n + ' ====='), n);
  assert.doesNotThrow(() => new vm.Script(out));
  assert.ok(!/reportText/.test(out), 'dead code removed');
});
test('every js/modules file is part of the build order (no forgotten module)', () => {
  const files = fs.readdirSync(path.join(ROOT, 'js', 'modules')).filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(files, [...build.ORDER].sort());
});
test('index.html loads local fonts only (no Google Fonts / external requests)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(html));
  assert.ok(/href="\.\/css\/fonts\.css"/.test(html));
  assert.ok(!/<(script|link)[^>]+(src|href)="https?:/.test(html), 'no external scripts/styles');
});
test('fonts: @fontsource files are copied and fonts.css gets @font-face rules with unicode-range', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'css'));
  for (const f of build.FONTS) {
    const dir = path.join(root, 'node_modules', ...f.pkg.split('/'), 'files'); fs.mkdirSync(dir, { recursive: true });
    for (const w of f.weights) for (const s of f.subsets) fs.writeFileSync(path.join(dir, `${f.id}-${s}-${w}-normal.woff2`), 'x');
  }
  const r = quiet(() => build.buildFonts(root));
  assert.equal(r.found, 3 * 2 + 2 * 1); assert.deepEqual(r.missing, []);
  const css = fs.readFileSync(path.join(root, 'css', 'fonts.css'), 'utf8');
  assert.equal((css.match(/@font-face/g) || []).length, 8);
  assert.ok(/font-family:'Vazirmatn'[^}]*font-weight:700[^}]*vazirmatn-arabic-700-normal\.woff2[^}]*unicode-range:U\+0600-06FF/.test(css));
  assert.ok(fs.existsSync(path.join(root, 'css', 'fonts', 'ibm-plex-mono-latin-500-normal.woff2')));
});
test('fonts: without node_modules the build still succeeds with a harmless empty fonts.css', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'css'));
  const r = quiet(() => build.buildFonts(root));
  assert.equal(r.found, 0); assert.equal(r.missing.length, 2);
  assert.ok(!/@font-face/.test(fs.readFileSync(path.join(root, 'css', 'fonts.css'), 'utf8')));
});
test('www: runtime files (incl. fonts) are copied; node_modules and android are not', () => {
  const root = tmp();
  for (const f of ['index.html', 'css/style.css', 'css/responsive.css', 'css/theme.css', 'css/fonts.css', 'js/app.js', 'js/workspace.js', 'js/shell.js', 'js/knobs.js', 'js/studio-lanes.js', 'js/beat-engine.js', 'js/recorder.js', 'js/vocal-analyzer.js', 'js/beat-sync.js', 'js/smart-mix.js', 'workers/sync-worker.js', 'workers/audio-worker.js', 'workers/studio-worker.js', 'css/fonts/a.woff2']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), 'x');
  }
  fs.mkdirSync(path.join(root, 'node_modules', 'foo'), { recursive: true }); fs.mkdirSync(path.join(root, 'android'), { recursive: true });
  quiet(() => build.buildWww(root));
  assert.ok(fs.existsSync(path.join(root, 'www', 'css', 'fonts', 'a.woff2')) && fs.existsSync(path.join(root, 'www', 'workers', 'audio-worker.js')));
  assert.ok(!fs.existsSync(path.join(root, 'www', 'node_modules')) && !fs.existsSync(path.join(root, 'www', 'android')));
});
test('every script/stylesheet referenced by index.html is shipped to www', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), src = fs.readFileSync(path.join(ROOT, 'scripts', 'build.js'), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g)) assert.ok(src.includes("'" + m[1] + "'"), m[1] + ' missing from build.js www list');
});
test('every worker file referenced from the code exists and is shipped', () => {
  const code = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'core.js'), 'utf8') + fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js') && f !== 'app.js').map((f) => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')).join('\n');
  const names = new Set([...code.matchAll(/workers\/([a-z-]+\.js)/g)].map((m) => m[1]));
  assert.ok(names.size >= 2);
  for (const n of names) assert.ok(fs.existsSync(path.join(ROOT, 'workers', n)), n);
});

test('patch-android: adds microphone permissions once (idempotent) and keeps everything else', () => {
  const xml = '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="x"></application>\n    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>\n';
  const a = patch.patchManifest(xml);
  assert.deepEqual(a.added, ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS', 'android.hardware.microphone']);
  assert.ok(a.xml.includes('android.permission.INTERNET') && a.xml.includes('<application android:label="x">'));
  const b = patch.patchManifest(a.xml);
  assert.deepEqual(b.added, []); assert.equal(b.xml, a.xml);
  assert.throws(() => patch.patchManifest('<nothing/>'));
});
test('patch-android: patches the file inside a Capacitor project folder and complains when it is missing', () => {
  const root = tmp(), dir = path.join(root, 'android', 'app', 'src', 'main'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'AndroidManifest.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android"></manifest>');
  quiet(() => patch.patchProject(root));
  assert.ok(/RECORD_AUDIO/.test(fs.readFileSync(path.join(dir, 'AndroidManifest.xml'), 'utf8')));
  assert.throws(() => quiet(() => patch.patchProject(tmp())), /AndroidManifest/);
});
test('workflow file: Java 21, Node 22, tests run before the APK build, APK uploaded', (t) => {
  // اگر مخزن با workflow دیگری (با نام فایل دیگر) ساخته می‌شود، این بررسی رد می‌شود و ساخت را نمی‌شکند
  const file = path.join(ROOT, '.github', 'workflows', 'android-apk.yml');
  if (!fs.existsSync(file)) return t.skip('android-apk.yml is not part of this checkout');
  const y = fs.readFileSync(file, 'utf8');
  assert.ok(/java-version: 21/.test(y) && /node-version: 22/.test(y));
  assert.ok(y.indexOf('npm test') < y.indexOf('assembleDebug') && y.indexOf('build:web') < y.indexOf('cap sync'));
  assert.ok(/upload-artifact/.test(y) && /patch-android\.js/.test(y));
});
