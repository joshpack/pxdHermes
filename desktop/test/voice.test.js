'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Voice, toSamples, cleanText, peak, SAMPLE_RATE, MAX_SECONDS } = require('../src/voice');

const tone = (seconds, amp = 0.3) => Float32Array.from({ length: Math.round(SAMPLE_RATE * seconds) }, (_, i) => amp * Math.sin(i / 20));
const fakeLib = (calls, answer = { text: ' Hello there. ' }) => async () => ({
  env: {},
  pipeline: async (task, model, options) => {
    calls.push({ task, model, options });
    options.progress_callback?.({ status: 'progress', file: 'a.onnx', loaded: 50, total: 100 });
    options.progress_callback?.({ status: 'progress', file: 'b.onnx', loaded: 100, total: 100 });
    return async (samples) => { calls.push({ samples: samples.length }); return typeof answer === 'function' ? answer(samples) : answer; };
  },
});

test('samples are accepted from an ArrayBuffer or a view and copied', () => {
  const src = tone(1);
  const fromBuffer = toSamples(src.buffer.slice(0));
  const fromView = toSamples(new Uint8Array(src.buffer));
  assert.equal(fromBuffer.length, SAMPLE_RATE);
  assert.deepEqual(Array.from(fromView.slice(0, 5)), Array.from(src.slice(0, 5)));
  // a view into the middle of a larger buffer (unaligned offset) still reads correctly
  const big = new Uint8Array(src.byteLength + 3); big.set(new Uint8Array(src.buffer), 3);
  assert.deepEqual(Array.from(toSamples(big.subarray(3)).slice(0, 5)), Array.from(src.slice(0, 5)));
});

test('bad audio is refused with a plain message', () => {
  assert.throws(() => toSamples(null), /No audio/);
  assert.throws(() => toSamples('text'), /No audio/);
  assert.throws(() => toSamples(new Uint8Array(7)), /expected format/);
  assert.throws(() => toSamples(new ArrayBuffer(SAMPLE_RATE * MAX_SECONDS * 4 + 4)), /longer than 5 minutes/);
  assert.throws(() => peak(Float32Array.of(0.1, NaN)), /expected format/);
});

test('non-speech tags and spacing are removed from the text', () => {
  assert.equal(cleanText(' [BLANK_AUDIO] '), '');
  assert.equal(cleanText('  Run   the tests (silence) now. *music* '), 'Run the tests now.');
  assert.equal(cleanText(undefined), '');
});

test('speech is transcribed once the model is loaded, and the model loads once', async () => {
  const calls = []; const progress = [];
  const v = new Voice({ cacheDir: '/tmp/x', loadLib: fakeLib(calls), onProgress: (p) => progress.push(p) });
  const a = await v.transcribe(tone(1).buffer);
  const b = await v.transcribe(tone(2).buffer);
  assert.deepEqual(a, { text: 'Hello there.' });
  assert.deepEqual(b, { text: 'Hello there.' });
  assert.equal(calls.filter((c) => c.task).length, 1);
  assert.equal(calls.find((c) => c.task).task, 'automatic-speech-recognition');
  assert.match(calls.find((c) => c.task).model, /whisper-base\.en$/);
  assert.deepEqual(progress.filter((p) => p.phase === 'download').map((p) => p.percent), [50, 75, 50, 75].slice(0, 2));
  assert.equal(progress.filter((p) => p.phase === 'transcribing').length, 2);
});

test('silence and clicks never reach the model', async () => {
  const calls = [];
  const v = new Voice({ cacheDir: '/tmp/x', loadLib: fakeLib(calls) });
  assert.deepEqual(await v.transcribe(new Float32Array(SAMPLE_RATE * 2).buffer), { text: '', reason: 'silent' });
  assert.deepEqual(await v.transcribe(tone(0.1).buffer), { text: '', reason: 'short' });
  assert.equal(calls.length, 0);
});

test('a model that hears no words gives an empty result, not a message', async () => {
  const v = new Voice({ cacheDir: '/tmp/x', loadLib: fakeLib([], { text: ' [BLANK_AUDIO] ' }) });
  assert.deepEqual(await v.transcribe(tone(1).buffer), { text: '', reason: 'nothing' });
});

test('a failed model load is reported and retried next time', async () => {
  let attempts = 0;
  const loadLib = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('offline');
    return fakeLib([])();
  };
  const v = new Voice({ cacheDir: '/tmp/x', loadLib });
  await assert.rejects(v.transcribe(tone(1).buffer), /offline/);
  assert.deepEqual(await v.transcribe(tone(1).buffer), { text: 'Hello there.' });
  assert.equal(attempts, 2);
});

test('dictations run one at a time, in order', async () => {
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const loadLib = async () => ({
    env: {},
    pipeline: async () => async (s) => { order.push(`start ${s.length}`); await gate; order.push(`end ${s.length}`); return { text: 'x' }; },
  });
  const v = new Voice({ cacheDir: '/tmp/x', loadLib });
  const first = v.transcribe(tone(1).buffer); const second = v.transcribe(tone(2).buffer);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(order, [`start ${SAMPLE_RATE}`]);
  release(); await Promise.all([first, second]);
  assert.deepEqual(order, [`start ${SAMPLE_RATE}`, `end ${SAMPLE_RATE}`, `start ${SAMPLE_RATE * 2}`, `end ${SAMPLE_RATE * 2}`]);
});

test('a bad request does not block the next one', async () => {
  const v = new Voice({ cacheDir: '/tmp/x', loadLib: fakeLib([]) });
  await assert.rejects(v.transcribe(new Uint8Array(3)), /expected format/);
  assert.deepEqual(await v.transcribe(tone(1).buffer), { text: 'Hello there.' });
});
