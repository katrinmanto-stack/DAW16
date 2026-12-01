/* ساخت پروژه: js/app.js از ماژول‌ها، css/fonts.css از فونت‌های محلی، و (با --web) پوشه‌ی www برای Capacitor */
const fs = require('fs');
const path = require('path');

const ORDER = [
  'core.js', 'mastering.js', 'report.js', 'navigation.js', 'vocal-core.js',
  'autotune.js', 'note-editor.js', 'harmony.js', 'playback.js',
  'android-bridge.js', 'export-actions.js', 'bootstrap.js'
];

/* فونت‌ها از بسته‌های @fontsource (devDependencies) می‌آیند و داخل اپ بسته‌بندی می‌شوند؛
   دیگر به Google Fonts وصل نمی‌شویم تا اپ بدون اینترنت هم درست نمایش داده شود */
const FONTS = [
  { family: 'Vazirmatn', id: 'vazirmatn', pkg: '@fontsource/vazirmatn', weights: [400, 500, 700], subsets: ['arabic', 'latin'] },
  { family: 'IBM Plex Mono', id: 'ibm-plex-mono', pkg: '@fontsource/ibm-plex-mono', weights: [400, 500], subsets: ['latin'] }
];
const RANGES = {
  arabic: 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0898-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC',
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
};

function buildBundle(root) {
  const chunks = ORDER.map((name) => {
    const file = path.join(root, 'js', 'modules', name);
    if (!fs.existsSync(file)) throw new Error(`Missing source module: ${file}`);
    return `\n/* ===== ${name} ===== */\n` + fs.readFileSync(file, 'utf8');
  });
  const output = path.join(root, 'js', 'app.js');
  fs.writeFileSync(output, chunks.join('\n'), 'utf8');
  console.log(`Built ${path.relative(root, output)} from ${ORDER.length} source modules.`);
}

function buildFonts(root) {
  const outDir = path.join(root, 'css', 'fonts');
  fs.rmSync(outDir, { recursive: true, force: true });
  let css = '/* تولید خودکار توسط scripts/build.js؛ ویرایش نکن. */\n', found = 0;
  const missing = [];
  for (const f of FONTS) {
    const dir = path.join(root, 'node_modules', ...f.pkg.split('/'), 'files');
    let any = false;
    for (const w of f.weights) for (const sub of f.subsets) {
      const file = `${f.id}-${sub}-${w}-normal.woff2`;
      if (!fs.existsSync(path.join(dir, file))) continue;
      fs.mkdirSync(outDir, { recursive: true });
      fs.copyFileSync(path.join(dir, file), path.join(outDir, file));
      css += `@font-face{font-family:'${f.family}';font-style:normal;font-display:swap;font-weight:${w};src:url('./fonts/${file}') format('woff2');unicode-range:${RANGES[sub]};}\n`;
      found++; any = true;
    }
    if (!any) missing.push(f.pkg);
  }
  fs.writeFileSync(path.join(root, 'css', 'fonts.css'), css, 'utf8');
  if (missing.length) console.warn(`هشدار: فونت محلی پیدا نشد (${missing.join(', ')}). npm install را اجرا کن؛ تا آن موقع فونت سیستم استفاده می‌شود.`);
  else console.log(`Wrote css/fonts.css (${found} font files).`);
  return { found, missing };
}

function buildMp3Lib(root) {
  // MP3: کتابخانه‌ی lamejs از node_modules به js/vendor کپی می‌شود (بعد از npm install).
  const lame = path.join(root, 'node_modules', 'lamejs', 'lame.min.js');
  if (fs.existsSync(lame)) { fs.mkdirSync(path.join(root, 'js', 'vendor'), { recursive: true }); fs.copyFileSync(lame, path.join(root, 'js', 'vendor', 'lame.min.js')); console.log('Copied lamejs to js/vendor/.'); }
  else console.warn('هشدار: lamejs نصب نیست؛ خروجی MP3 تا اجرای npm install کار نمی‌کند.');
}

// --web: فقط فایل‌های اجرایی به www/ (webDir در Capacitor) می‌روند؛ node_modules و android/ هرگز کپی نمی‌شوند.
function buildWww(root) {
  const www = path.join(root, 'www');
  fs.rmSync(www, { recursive: true, force: true });
  const copy = (rel) => {
    const src = path.join(root, rel), dst = path.join(www, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  };
  ['index.html', 'css/style.css', 'css/responsive.css', 'css/theme.css', 'css/fonts.css', 'js/app.js', 'js/workspace.js', 'js/shell.js', 'js/knobs.js', 'js/studio-lanes.js', 'js/beat-engine.js', 'js/recorder.js', 'js/vocal-analyzer.js', 'js/beat-sync.js', 'js/smart-mix.js',
   'workers/sync-worker.js', 'workers/audio-worker.js', 'workers/studio-worker.js'].forEach(copy);
  const fd = path.join(root, 'css', 'fonts');
  if (fs.existsSync(fd)) fs.readdirSync(fd).forEach((n) => copy('css/fonts/' + n));
  if (fs.existsSync(path.join(root, 'js', 'vendor', 'lame.min.js'))) copy('js/vendor/lame.min.js');
  console.log('Copied web runtime to www/.');
}

function main(root, web) {
  buildBundle(root);
  buildFonts(root);
  buildMp3Lib(root);
  if (web) buildWww(root);
}

module.exports = { ORDER, FONTS, buildBundle, buildFonts, buildWww };
if (require.main === module) main(path.resolve(__dirname, '..'), process.argv.includes('--web'));
