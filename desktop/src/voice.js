'use strict';
// Voice to text for the composer. Hermes's API server has no speech-to-text, so the app does it itself:
// the page records the microphone and sends 16 kHz mono samples here, and a Whisper model runs on this
// computer (nothing is uploaded). The model is downloaded once, on first use, into the app's own folder.
// Main-process only; the page never loads the model library.

const MODEL = 'onnx-community/whisper-base.en';
const SAMPLE_RATE = 16000;
const MAX_SECONDS = 300;            // a dictation, not a recording session
const MIN_SAMPLES = SAMPLE_RATE / 4; // anything shorter than a quarter second is a mis-click
const SILENCE_PEAK = 0.01;          // below this the mic heard nothing; Whisper would invent words

// IPC delivers an ArrayBuffer or a typed array; accept either and return Float32 samples, or throw a plain message.
function toSamples(data) {
  let bytes;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  else throw new Error('No audio was received.');
  if (bytes.byteLength % 4 !== 0) throw new Error('The audio was not in the expected format.');
  const samples = new Float32Array(bytes.byteLength / 4);
  new Uint8Array(samples.buffer).set(bytes); // a copy, so alignment of the incoming buffer never matters
  if (samples.length > SAMPLE_RATE * MAX_SECONDS) throw new Error(`That is longer than ${MAX_SECONDS / 60} minutes. Dictate in shorter pieces.`);
  return samples;
}

function peak(samples) {
  let p = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (!(v <= 1e6)) throw new Error('The audio was not in the expected format.'); // NaN or runaway values
    if (v > p) p = v;
  }
  return p;
}

// Whisper marks non-speech like "[BLANK_AUDIO]", "(silence)" or "*music*"; none of it belongs in a message.
function cleanText(text) {
  return String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

class Voice {
  // loadLib is injectable so tests never load the real model library.
  constructor({ cacheDir, loadLib = () => require('@huggingface/transformers'), threads = 0, onProgress = () => {} }) {
    this.cacheDir = cacheDir;
    this.loadLib = loadLib;
    this.threads = threads;
    this.onProgress = onProgress;
    this.pipe = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (!this.pipe) {
      this.pipe = (async () => {
        const lib = await this.loadLib();
        lib.env.cacheDir = this.cacheDir;
        lib.env.allowLocalModels = false;
        const files = new Map();
        const options = {
          dtype: 'q8',
          progress_callback: (p) => {
            if (p?.status !== 'progress' || !p.file || !(p.total > 0)) return;
            files.set(p.file, { loaded: p.loaded || 0, total: p.total });
            let loaded = 0; let total = 0;
            for (const f of files.values()) { loaded += f.loaded; total += f.total; }
            this.onProgress({ phase: 'download', percent: Math.min(100, Math.round((loaded / total) * 100)) });
          },
        };
        if (this.threads > 0) options.session_options = { intraOpNumThreads: this.threads, interOpNumThreads: 1 };
        return lib.pipeline('automatic-speech-recognition', MODEL, options);
      })();
      this.pipe.catch(() => { this.pipe = null; }); // a failed download is retried on the next try
    }
    return this.pipe;
  }

  // One transcription at a time: the model is not re-entrant and two dictations should not race.
  transcribe(data) {
    const run = async () => {
      const samples = toSamples(data);
      if (samples.length < MIN_SAMPLES) return { text: '', reason: 'short' };
      if (peak(samples) < SILENCE_PEAK) return { text: '', reason: 'silent' };
      const pipe = await this.load();
      this.onProgress({ phase: 'transcribing' });
      const out = await pipe(samples);
      const text = cleanText(Array.isArray(out) ? out.map((o) => o.text).join(' ') : out?.text);
      return text ? { text } : { text: '', reason: 'nothing' };
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }
}

module.exports = { Voice, toSamples, cleanText, peak, MODEL, SAMPLE_RATE, MAX_SECONDS };
