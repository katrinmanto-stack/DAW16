/* مجوزهای لازم برای ضبط میکروفون را به AndroidManifest.xml پروژه‌ی Capacitor اضافه می‌کند (چندبار اجرا شود مشکلی نیست).
   بدون RECORD_AUDIO در Manifest، ضبط وکال داخل اپ اندروید کار نمی‌کند. */
const fs = require('fs');
const path = require('path');

const PERMS = ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'];
const FEATURE = 'android.hardware.microphone';

function patchManifest(xml) {
  if (!/<\/manifest>/.test(xml)) throw new Error('AndroidManifest.xml معتبر نیست (تگ manifest پیدا نشد).');
  let out = xml; const added = [];
  for (const p of PERMS) {
    if (out.includes(`android:name="${p}"`)) continue;
    out = out.replace(/<\/manifest>/, `    <uses-permission android:name="${p}" />\n</manifest>`); added.push(p);
  }
  if (!out.includes(`android:name="${FEATURE}"`)) { // دستگاه بدون میکروفون هم بتواند اپ را نصب کند
    out = out.replace(/<\/manifest>/, `    <uses-feature android:name="${FEATURE}" android:required="false" />\n</manifest>`); added.push(FEATURE);
  }
  return { xml: out, added };
}

function patchProject(root) {
  const file = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!fs.existsSync(file)) throw new Error('AndroidManifest.xml پیدا نشد: ' + file + ' (اول npx cap add android را اجرا کن).');
  const r = patchManifest(fs.readFileSync(file, 'utf8'));
  if (r.added.length) fs.writeFileSync(file, r.xml, 'utf8');
  console.log(r.added.length ? 'Manifest patched: ' + r.added.join(', ') : 'Manifest already has microphone permissions.');
  return r;
}

module.exports = { patchManifest, patchProject };
if (require.main === module) { try { patchProject(path.resolve(process.argv[2] || process.cwd())); } catch (e) { console.error(e.message); process.exit(1); } }
