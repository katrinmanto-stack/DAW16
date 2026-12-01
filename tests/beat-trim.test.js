const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadSlice } = require('./helpers');
const { createTrimmedBuffer } = loadSlice('js/beat-engine.js', 'function createTrimmedBuffer', '\n(() => {', ['createTrimmedBuffer']);

function mockBuffer(channels, sampleRate) {
  const data = channels.map((x) => Float32Array.from(x));
  return {
    numberOfChannels: data.length, sampleRate, length: data[0].length,
    duration: data[0].length / sampleRate,
    getChannelData: (i) => data[i],
  };
}
function mockContext() {
  return { createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate,
      copyToChannel: (src, ch) => data[ch].set(src), getChannelData: (ch) => data[ch] };
  }};
}

test('trim creates a sample-accurate crop and preserves all channels', () => {
  const src = mockBuffer([[0,1,2,3,4,5,6,7,8,9], [10,11,12,13,14,15,16,17,18,19]], 100);
  const out = createTrimmedBuffer(src, 0.02, 0.08, mockContext());
  assert.equal(out.length, 6);
  assert.deepEqual(Array.from(out.getChannelData(0)), [2,3,4,5,6,7]);
  assert.deepEqual(Array.from(out.getChannelData(1)), [12,13,14,15,16,17]);
});

test('trim rejects invalid ranges and clips shorter than 50 ms', () => {
  const src = mockBuffer([new Array(100).fill(0)], 1000);
  assert.throws(() => createTrimmedBuffer(src, -0.1, 0.2, mockContext()), /محدوده/);
  assert.throws(() => createTrimmedBuffer(src, 0.2, 0.1, mockContext()), /محدوده/);
  assert.throws(() => createTrimmedBuffer(src, 0, 0.04, mockContext()), /۵۰/);
  assert.throws(() => createTrimmedBuffer(src, 0, 0.2, null), /منبع/);
});

test('studio UI exposes independent beat and vocal trim controls', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of ['beatTrimStart','beatTrimEnd','beatTrimApply','beatTrimReset','vocalTrimStart','vocalTrimEnd','vocalTrimApply','vocalTrimReset']) assert.match(html, new RegExp('id="' + id + '"'));
  const engine = fs.readFileSync(path.join(__dirname, '..', 'js/beat-engine.js'), 'utf8');
  assert.match(engine, /function applyTrim\(kind\)/);
  assert.match(engine, /function resetTrim\(kind\)/);
});

test('mix playback waits for both tracks instead of stopping when the shorter one ends', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'js/beat-engine.js'), 'utf8');
  assert.match(engine, /bs\.onended=\(\)=>ended\(bs\); vs\.onended=\(\)=>ended\(vs\)/);
  assert.match(engine, /state\.sources\.length === 0/);
});
