// Browser-side helpers (core.js / android-bridge.js) run in a vm sandbox without a browser.
const test = require('node:test'), assert = require('node:assert/strict');
const { loadWorker, loadSlice, music } = require('./helpers');
const { sniffRate } = loadSlice('js/modules/core.js', 'function sniffRate(', 'async function decodeToBuffer', ['sniffRate']);
const B = loadSlice('js/modules/android-bridge.js', 'function toB64(', 'const errMsg', ['toB64', 'wavHeader', 'pcmBlock', 'wavChunks']);
const W = loadWorker(['encodeWav']);
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

test('sniffRate: WAV (also with an extra LIST chunk before fmt)', () => {
  for (const rate of [8000, 22050, 44100, 48000, 96000]) {
    const b = Buffer.alloc(44 + 8); b.write('RIFF', 0); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt32LE(rate, 24); b.write('data', 36);
    assert.equal(sniffRate(ab(b)), rate);
  }
  const b = Buffer.alloc(12 + 8 + 5 + 1 + 24); b.write('RIFF', 0); b.write('WAVE', 8); b.write('LIST', 12); b.writeUInt32LE(5, 16); b.write('fmt ', 26); b.writeUInt32LE(16, 30); b.writeUInt32LE(32000, 38);
  assert.equal(sniffRate(ab(b)), 32000, 'odd-sized chunk must be padded to even length');
});
test('sniffRate: FLAC STREAMINFO (20-bit rate field)', () => {
  for (const rate of [44100, 48000, 96000]) {
    const b = Buffer.alloc(64); b.write('fLaC', 0); b[4] = 0; b[7] = 34; // STREAMINFO block header
    b[18] = (rate >> 12) & 255; b[19] = (rate >> 4) & 255; b[20] = (rate & 15) << 4;
    assert.equal(sniffRate(ab(b)), rate);
  }
});
test('sniffRate: OGG Vorbis reads the rate, Opus is always 48000', () => {
  const v = Buffer.alloc(80); v.write('OggS', 0); v[28] = 1; v.write("vorbis", 29); v.writeUInt32LE(0, 35); v[39] = 2; v.writeUInt32LE(44100, 40);
  assert.equal(sniffRate(ab(v)), 44100);
  const o = Buffer.alloc(80); o.write('OggS', 0); o.write('OpusHead', 28);
  assert.equal(sniffRate(ab(o)), 48000);
});
test('sniffRate: MP3 (MPEG-1/2/2.5), with and without an ID3v2 tag', () => {
  const frame = (ver, idx) => Buffer.from([0xFF, 0xE0 | (ver << 3) | (1 << 1) | 1, 0x90 | (idx << 2), 0x00]); // layer III، بیت‌ریت معتبر
  for (const [ver, idx, rate] of [[3, 0, 44100], [3, 1, 48000], [3, 2, 32000], [2, 0, 22050], [2, 1, 24000], [0, 0, 11025]]) {
    assert.equal(sniffRate(ab(Buffer.concat([frame(ver, idx), Buffer.alloc(40)]))), rate);
    const id3 = Buffer.alloc(10 + 300); id3.write('ID3', 0); id3[3] = 4; id3[8] = 0x02; id3[9] = 0x2C; // اندازه‌ی syncsafe = 300
    id3[10 + 5] = 0xFF; id3[10 + 6] = 0xFB; // بایت‌های شبه‌همگام‌سازی داخل برچسب نباید گول بزنند
    assert.equal(sniffRate(ab(Buffer.concat([id3, frame(ver, idx), Buffer.alloc(40)]))), rate);
  }
});
test('sniffRate: garbage / unknown formats give 0, never throw', () => {
  assert.equal(sniffRate(new ArrayBuffer(0)), 0);
  assert.equal(sniffRate(ab(Buffer.from('not audio at all'))), 0);
  assert.equal(sniffRate(ab(Buffer.alloc(100, 0xFF))), 0);
});

test('native WAV chunks: byte-identical to the worker encodeWav, every non-final chunk is a multiple of 3 bytes', () => {
  for (const [bits, dither, sec] of [[16, true, 1.3], [24, false, 1.3], [24, true, 0.2], [16, false, 0.0006]]) {
    const [l, r] = music(44100, Math.max(sec, 0.01), 3, 0.3, 1.4); // نمونه‌های بیش از ۱ هم باید درست بریده شوند
    const L = l.subarray(0, Math.max(1, Math.round(44100 * sec))), R = r.subarray(0, L.length);
    const chunks = [...B.wavChunks(L, R, 44100, bits, dither)];
    chunks.slice(0, -1).forEach((c, i) => assert.equal(c.length % 3, 0, 'chunk ' + i));
    const joined = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    assert.ok(joined.equals(Buffer.from(W.encodeWav(L, R, 44100, bits, dither))), `bits ${bits} dither ${dither}`);
    const b64 = chunks.slice(0, -1).map((c) => B.toB64(c)); // هر تکه‌ی غیرآخر بدون = تا appendFile پشت‌هم درست بچسباند
    b64.forEach((s) => assert.ok(!s.includes('=')));
    assert.ok(Buffer.from(chunks.map((c) => B.toB64(c)).join(''), 'base64').equals(joined));
  }
});
