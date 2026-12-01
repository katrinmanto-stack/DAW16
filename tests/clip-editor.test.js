const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const lanes = fs.readFileSync('js/studio-lanes.js', 'utf8');
const engine = fs.readFileSync('js/beat-engine.js', 'utf8');

test('clip editor exposes waveform selection and editing actions for both tracks', () => {
  for (const id of ['stLanes','editSplit','editDelete','editFadeIn','editFadeOut','editMove','editUndo','editRedo','editMoveSeconds']) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }
  assert.match(lanes, /pointerdown/);
  assert.match(lanes, /pointermove/);
  assert.match(lanes, /selection\.kind/);
  assert.match(engine, /action === 'delete'/);
  assert.match(engine, /action === 'fadeIn'/);
  assert.match(engine, /action === 'fadeOut'/);
  assert.match(engine, /action === 'move'/);
});

test('clip editor keeps bounded undo/redo history and records split markers', () => {
  assert.match(engine, /state\.undo\.length > 30/);
  assert.match(engine, /historyStep\(state\.undo,state\.redo\)/);
  assert.match(engine, /state\.splitPoints\[kind\]\.push\(a \/ rate, b \/ rate\)/);
  assert.match(lanes, /getSplitPoints/);
});

test('clip editor supports beat-grid snapping controls', () => {
  assert.match(html, /id=["']editSnap["']/);
  assert.match(html, /id=["']editGridBpm["']/);
  assert.match(lanes, /const grid = 60 \/ bpm \/ 4/);
});
