// Minimal MP4 (ISO BMFF) muxer: one H.264 video track + one AAC/Opus audio track.
// Samples are given as encoded chunk bytes with timestamps in microseconds.
// Works both in memory (clips) and streaming to a file (full session).
'use strict';

const MP4 = (() => {
  const enc = new TextEncoder();

  function u32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
  function u16(n) { return [(n >>> 8) & 255, n & 255]; }
  function u64(n) { const hi = Math.floor(n / 4294967296), lo = n >>> 0; return [...u32(hi), ...u32(lo)]; }
  function str(s) { return Array.from(enc.encode(s)); }

  // box(type, ...parts) where parts are arrays of bytes or Uint8Arrays
  function box(type, ...parts) {
    let len = 8;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    out.set(u32(len), 0); out.set(str(type), 4);
    let o = 8;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function fullbox(type, version, flags, ...parts) {
    return box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
  }
  const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

  function ftyp() {
    return box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
  }

  // track: {kind:'video'|'audio', timescale, samples:[{offset,size,duration(ticks),key}], width,height, avcC | (codec,'mp4a'|'opus', sampleRate, channels, description), startOffsetTicks}
  function trak(track, id, movieTimescale) {
    const s = track.samples;
    let mediaDur = 0;
    for (const x of s) mediaDur += x.duration;
    const startMovie = Math.round((track.startOffset || 0) * movieTimescale / track.timescale);
    const tkDurMovie = Math.round(mediaDur * movieTimescale / track.timescale) + startMovie;
    const isV = track.kind === 'video';

    const tkhd = fullbox('tkhd', 1, 3, u64(0), u64(0), u32(id), u32(0), u64(tkDurMovie), u32(0), u32(0),
      u16(0), u16(0), u16(isV ? 0 : 0x0100), u16(0), MATRIX,
      u32(isV ? track.width * 65536 : 0), u32(isV ? track.height * 65536 : 0));

    let edts = null;
    if (startMovie > 0) {
      edts = box('edts', fullbox('elst', 0, 0, u32(2),
        u32(startMovie), u32(0xFFFFFFFF), u16(1), u16(0),
        u32(Math.round(mediaDur * movieTimescale / track.timescale)), u32(0), u16(1), u16(0)));
    }

    const mdhd = fullbox('mdhd', 1, 0, u64(0), u64(0), u32(track.timescale), u64(mediaDur), u16(0x55c4), u16(0));
    const hdlr = fullbox('hdlr', 0, 0, u32(0), str(isV ? 'vide' : 'soun'), u32(0), u32(0), u32(0),
      str(isV ? 'VideoHandler' : 'SoundHandler'), [0]);
    const mhd = isV ? fullbox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)) : fullbox('smhd', 0, 0, u16(0), u16(0));
    const dinf = box('dinf', fullbox('dref', 0, 0, u32(1), fullbox('url ', 0, 1)));

    let entry;
    if (isV) {
      entry = box('avc1', [0, 0, 0, 0, 0, 0], u16(1), new Array(16).fill(0),
        u16(track.width), u16(track.height), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
        new Array(32).fill(0), u16(0x18), u16(0xffff), box('avcC', track.description));
    } else if (track.codec === 'opus') {
      // dOps from OpusHead (description) if present, else synthesized
      let dops;
      const d = track.description;
      if (d && d.length >= 19) {
        // OpusHead little-endian -> dOps big-endian
        const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
        dops = [0, d[9], ...u16(dv.getUint16(10, true)), ...u32(dv.getUint32(12, true)), ...u16(dv.getInt16(16, true) & 0xffff), d[18]];
      } else {
        dops = [0, track.channels, ...u16(312), ...u32(track.sampleRate), 0, 0, 0];
      }
      entry = box('Opus', [0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0), u16(track.channels), u16(16), u16(0), u16(0),
        u32(track.sampleRate * 65536 >>> 0), box('dOps', dops));
    } else {
      const asc = Array.from(track.description || makeASC(track.sampleRate, track.channels));
      const dsi = [0x05, asc.length, ...asc];
      const dcd = [0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, ...u32(0), ...u32(0), ...dsi];
      const esd = [0x03, 3 + dcd.length + 3, ...u16(1), 0, ...dcd, 0x06, 1, 0x02];
      entry = box('mp4a', [0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0), u16(track.channels), u16(16), u16(0), u16(0),
        u32(Math.min(track.sampleRate, 65535) * 65536 >>> 0), fullbox('esds', 0, 0, esd));
    }
    const stsd = fullbox('stsd', 0, 0, u32(1), entry);

    // stts (run-length)
    const runs = [];
    for (const x of s) {
      const last = runs[runs.length - 1];
      if (last && last[1] === x.duration) last[0]++; else runs.push([1, x.duration]);
    }
    const stts = fullbox('stts', 0, 0, u32(runs.length), ...runs.map(r => [...u32(r[0]), ...u32(r[1])]));
    const stsc = fullbox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
    const szs = new Uint8Array(s.length * 4);
    s.forEach((x, i) => szs.set(u32(x.size), i * 4));
    const stsz = fullbox('stsz', 0, 0, u32(0), u32(s.length), szs);
    const offs = new Uint8Array(s.length * 8);
    s.forEach((x, i) => offs.set(u64(x.offset), i * 8));
    const co64 = fullbox('co64', 0, 0, u32(s.length), offs);
    const parts = [stsd, stts, stsc, stsz, co64];
    if (isV) {
      const keys = [];
      s.forEach((x, i) => { if (x.key) keys.push(i + 1); });
      if (keys.length !== s.length) {
        const ks = new Uint8Array(keys.length * 4);
        keys.forEach((k, i) => ks.set(u32(k), i * 4));
        parts.push(fullbox('stss', 0, 0, u32(keys.length), ks));
      }
    }
    const stbl = box('stbl', ...parts);
    const minf = box('minf', mhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return edts ? box('trak', tkhd, edts, mdia) : box('trak', tkhd, mdia);
  }

  function makeASC(sampleRate, channels) {
    const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    const idx = Math.max(0, rates.indexOf(sampleRate));
    return new Uint8Array([(2 << 3) | (idx >> 1), ((idx & 1) << 7) | (channels << 3)]);
  }

  function moov(tracks) {
    const movieTs = 1000;
    let dur = 0;
    for (const t of tracks) {
      let d = 0; for (const x of t.samples) d += x.duration;
      d = (d + (t.startOffset || 0)) * movieTs / t.timescale;
      dur = Math.max(dur, Math.round(d));
    }
    const mvhd = fullbox('mvhd', 1, 0, u64(0), u64(0), u32(movieTs), u64(dur), u32(0x10000), u16(0x100), u16(0),
      u32(0), u32(0), MATRIX, new Array(24).fill(0), u32(tracks.length + 1));
    return box('moov', mvhd, ...tracks.map((t, i) => trak(t, i + 1, movieTs)));
  }

  // Convert raw encoded samples (µs timestamps) into track sample tables.
  // samples: [{data:Uint8Array, ts(µs), key}] sorted; baseUs: time that becomes 0.
  function buildSamples(samples, timescale, baseUs, endUs, defaultDurUs) {
    const out = [];
    for (let i = 0; i < samples.length; i++) {
      const cur = samples[i], next = samples[i + 1];
      let durUs = next ? next.ts - cur.ts : (cur.dur || defaultDurUs);
      if (!next && endUs != null) durUs = Math.max(1, Math.min(durUs, endUs - cur.ts) || durUs);
      out.push({ data: cur.data, size: cur.data.byteLength, key: !!cur.key, durUs, ts: cur.ts });
    }
    // convert to ticks with error accumulation so totals stay exact
    let accUs = out.length ? out[0].ts - baseUs : 0, lastTick = Math.round(accUs * timescale / 1e6);
    const startTicks = Math.max(0, lastTick);
    for (const x of out) {
      accUs += x.durUs;
      const t = Math.round(accUs * timescale / 1e6);
      x.duration = Math.max(1, t - lastTick);
      lastTick = t;
    }
    return { samples: out, startOffset: startTicks };
  }

  // In-memory mux. video: {samples, width, height, description}, audio: {samples, codec, sampleRate, channels, description} | null
  function muxToBlob(video, audio, baseUs, endUs) {
    const tracks = [];
    const vb = buildSamples(video.samples, 90000, baseUs, endUs, 33333);
    tracks.push({ kind: 'video', timescale: 90000, samples: vb.samples, startOffset: 0, width: video.width, height: video.height, description: video.description });
    if (audio && audio.samples.length) {
      const ab = buildSamples(audio.samples, audio.sampleRate, baseUs, endUs, 1024 / audio.sampleRate * 1e6);
      tracks.push({ kind: 'audio', timescale: audio.sampleRate, samples: ab.samples, startOffset: ab.startOffset, codec: audio.codec, sampleRate: audio.sampleRate, channels: audio.channels, description: audio.description });
    }
    const head = ftyp();
    let total = 0;
    for (const t of tracks) for (const x of t.samples) total += x.size;
    // mdat with 64-bit size
    const mdatHeader = new Uint8Array([...u32(1), ...str('mdat'), ...u64(total + 16)]);
    let off = head.length + 16;
    // interleave by time for nicer playback
    const all = [];
    for (const t of tracks) for (const x of t.samples) all.push(x);
    all.sort((a, b) => a.ts - b.ts);
    for (const x of all) { x.offset = off; off += x.size; }
    const m = moov(tracks);
    return new Blob([head, mdatHeader, ...all.map(x => x.data), m], { type: 'video/mp4' });
  }

  // Streaming writer (File System Access writable). Keeps only tables in memory.
  class StreamWriter {
    constructor(writable) {
      this.w = writable; this.pos = 0; this.queue = Promise.resolve();
      this.v = []; this.a = []; this.video = null; this.audio = null; this.failed = null;
      const head = ftyp();
      this.mdatPos = head.length;
      this._write(head);
      this._write(new Uint8Array([...u32(1), ...str('mdat'), ...u64(0)]));
    }
    _write(bytes, at) {
      const p = at;
      this.queue = this.queue.then(() => at != null ? this.w.write({ type: 'write', position: p, data: bytes }) : this.w.write(bytes))
        .catch(e => { this.failed = e; });
      if (at == null) this.pos += bytes.byteLength;
    }
    addVideo(data, ts, key) { this.v.push({ offset: this.pos, size: data.byteLength, ts, key }); this._write(data); }
    addAudio(data, ts) { this.a.push({ offset: this.pos, size: data.byteLength, ts }); this._write(data); }
    get bytes() { return this.pos; }
    async finish(endUs) {
      const tracks = [];
      const base = this.v.length ? this.v[0].ts : 0;
      const conv = (arr, ts, defDur) => {
        const fake = arr.map(x => ({ data: { byteLength: x.size }, ts: x.ts, key: x.key }));
        const b = buildSamples(fake, ts, base, endUs, defDur);
        b.samples.forEach((x, i) => x.offset = arr[i].offset);
        return b;
      };
      if (this.video && this.v.length) {
        const vb = conv(this.v, 90000, 33333);
        tracks.push({ kind: 'video', timescale: 90000, samples: vb.samples, startOffset: 0, ...this.video });
      }
      if (this.audio && this.a.length) {
        const ab = conv(this.a.filter(x => x.ts >= base), this.audio.sampleRate, 21333);
        tracks.push({ kind: 'audio', timescale: this.audio.sampleRate, samples: ab.samples, startOffset: ab.startOffset, ...this.audio });
      }
      const mdatSize = this.pos - this.mdatPos;
      this._write(new Uint8Array(u64(mdatSize)), this.mdatPos + 8);
      this._write(moov(tracks));
      await this.queue;
      await this.w.close();
      if (this.failed) throw this.failed;
    }
  }

  return { muxToBlob, StreamWriter };
})();
