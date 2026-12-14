// Auto-subtitles: Whisper (base.en, word timestamps) running in a background worker via transformers.js,
// plus the word-by-word caption renderer used by the editor preview and the export.
'use strict';

const Subs = (() => {
  const WORKER_SRC = `
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5';
env.allowLocalModels = false;
let asr = null;
self.onmessage = async e => {
  const { id, pcm } = e.data;
  try {
    if (!asr) asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en_timestamped', {
      device: 'wasm', dtype: 'q8',
      progress_callback: p => { if (p.status === 'progress' && p.total > 1e6) self.postMessage({ id, stage: 'download', progress: p.progress }); },
    });
    self.postMessage({ id, stage: 'transcribe' });
    const r = await asr(pcm, { return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
    self.postMessage({ id, words: (r.chunks || []).map(c => ({ text: c.text.trim(), start: c.timestamp[0], end: c.timestamp[1] })) });
  } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); }
};`;
  let worker = null, seq = 0, queue = Promise.resolve();
  const pending = new Map();

  function getWorker() {
    if (worker) return worker;
    worker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' })), { type: 'module' });
    worker.onmessage = e => {
      const d = e.data, p = pending.get(d.id); if (!p) return;
      if (d.words) { pending.delete(d.id); p.resolve(d.words); }
      else if (d.error) { pending.delete(d.id); p.reject(new Error(d.error)); }
      else p.progress(d);
    };
    worker.onerror = e => { for (const [id, p] of pending) { p.reject(new Error(e.message || 'subtitle worker failed')); pending.delete(id); } worker = null; };
    return worker;
  }

  // Clip audio as 16 kHz mono for Whisper.
  async function pcm16k(blob) {
    const ctx = new OfflineAudioContext(1, 1, 16000);
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / buf.numberOfChannels; }
    return out;
  }

  // Words → short phrases (max 3 words, broken at pauses and sentence ends), the usual clip caption rhythm.
  function toPhrases(words) {
    const clean = words
      .map(w => {
        const end = w.end == null ? w.start + 0.3 : w.end;
        // Whisper often stretches the first word after silence/noise back to the start: no word lasts > 0.7 s
        return { text: w.text.replace(/\s+/g, ' ').trim(), start: Math.max(w.start, end - 0.7), end };
      })
      .filter(w => w.text && !/^[\[(*♪].*[\])*♪]?$/.test(w.text) && w.start != null);
    const phrases = []; let cur = null;
    for (const w of clean) {
      const brk = !cur || cur.words.length >= 3 || w.start - cur.end > 0.6 || /[.!?]$/.test(cur.words[cur.words.length - 1].text);
      if (brk) { cur = { words: [], start: w.start, end: w.end }; phrases.push(cur); }
      cur.words.push(w); cur.end = w.end;
    }
    return phrases;
  }

  function transcribe(clip, onProgress = () => {}) {
    const run = async () => {
      onProgress({ stage: 'audio' });
      if (!clip.audio) return [];
      const pcm = await pcm16k(clip.blob);
      const id = ++seq;
      const words = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, progress: onProgress });
        getWorker().postMessage({ id, pcm }, [pcm.buffer]);
      });
      return toPhrases(words);
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  // Replace a phrase's words with new text, spreading the phrase's time evenly.
  function setPhraseText(ph, text) {
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) { ph.words = []; return; }
    const step = (ph.end - ph.start) / parts.length;
    ph.words = parts.map((t, i) => ({ text: t, start: ph.start + i * step, end: ph.start + (i + 1) * step }));
  }

  // Draw the phrase active at time t (seconds from the clip start).
  function draw(c, phrases, t, o) {
    if (!phrases || !phrases.length) return;
    let ph = null;
    for (let i = 0; i < phrases.length; i++) {
      const p = phrases[i], next = phrases[i + 1];
      const until = Math.min(p.end + 0.35, next ? next.start : p.end + 0.35);
      if (t >= p.start - 0.05 && t < until) { ph = p; break; }
    }
    if (!ph || !ph.words.length) return;
    const words = ph.words.map(w => o.upper ? w.text.toUpperCase() : w.text);
    let size = o.size;
    c.save();
    const font = s => `900 ${s}px "Arial Black", "Segoe UI Black", "Segoe UI", sans-serif`;
    c.font = font(size);
    const gap = size * 0.28;
    let total = words.reduce((a, w) => a + c.measureText(w).width, 0) + gap * (words.length - 1);
    const maxW = W - 120;
    if (total > maxW) { size = Math.floor(size * maxW / total); c.font = font(size); total = words.reduce((a, w) => a + c.measureText(w).width, 0) + size * 0.28 * (words.length - 1); }
    const g2 = size * 0.28;
    let x = W / 2 - total / 2;
    const y = o.y * H;
    c.textBaseline = 'middle'; c.lineJoin = 'round';
    words.forEach((w, i) => {
      const wd = c.measureText(w).width;
      const word = ph.words[i];
      const active = t >= word.start && t < (ph.words[i + 1] ? ph.words[i + 1].start : ph.end + 0.35);
      const pop = active ? 1 + 0.12 * Math.max(0, 1 - (t - word.start) / 0.12) : 1;
      c.save();
      c.translate(x + wd / 2, y); c.scale(pop, pop);
      c.textAlign = 'center';
      c.strokeStyle = '#000'; c.lineWidth = size * 0.22; c.strokeText(w, 0, 0);
      c.fillStyle = active ? o.color : '#fff'; c.fillText(w, 0, 0);
      c.restore();
      x += wd + g2;
    });
    c.restore();
  }

  return { transcribe, toPhrases, setPhraseText, draw };
})();
