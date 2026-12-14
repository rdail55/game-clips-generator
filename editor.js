// Clip editor: trim, title/caption overlays, re-encode, then post (download / share / open upload pages).
'use strict';

const Editor = (() => {
  let clip = null, ed = null;
  const m = id => document.getElementById(id);
  const video = () => m('edVideo');
  const ov = () => m('edOverlay');

  const SUB_DEFAULTS = { subsOn: true, subsSize: 84, subsY: 0.66, subsUpper: true, subsColor: '#ffe14d' };
  // t = seconds from the clip start (for subtitles)
  function drawOverlays(c, e, accent, t, subs) {
    drawCaption(c, e.title, e.titleY * H, e.titleSize, e.style, accent);
    drawCaption(c, e.caption, e.capY * H, e.capSize, e.style, accent);
    if (e.subsOn && subs && subs.length) Subs.draw(c, subs, t, { size: e.subsSize, y: e.subsY, upper: e.subsUpper, color: e.subsColor });
  }
  let loop = 0;
  function frameLoop() {
    if (!clip) return;
    const c = ov().getContext('2d');
    c.clearRect(0, 0, W, H);
    drawOverlays(c, ed, S.accent, video().currentTime, clip.subs);
    loop = requestAnimationFrame(frameLoop);
  }
  function redraw() {
    m('edRange').textContent = `${ed.trimStart.toFixed(1)} s → ${ed.trimEnd.toFixed(1)} s  (${(ed.trimEnd - ed.trimStart).toFixed(1)} s)`;
    const d = clip.duration;
    m('edSel').style.left = (ed.trimStart / d * 100) + '%';
    m('edSel').style.width = ((ed.trimEnd - ed.trimStart) / d * 100) + '%';
  }

  function open(c) {
    clip = c; ed = { ...SUB_DEFAULTS, ...c.edits };
    m('editor').classList.add('open');
    const v = video(); v.src = c.url; v.currentTime = ed.trimStart;
    for (const el of m('editor').querySelectorAll('[data-ed]')) {
      const k = el.dataset.ed;
      if (el.type === 'checkbox') el.checked = !!ed[k]; else el.value = ed[k];
      if (el.type === 'range' && (k === 'trimStart' || k === 'trimEnd')) { el.max = c.duration; el.step = 0.1; }
    }
    m('edPost').value = c.postText || defaultPostText(c);
    m('edStatus').textContent = c.editedBlob ? 'Edited version ready.' : '';
    m('edProgress').style.width = '0';
    m('edWhy').textContent = c.reasons.join(' + ') + ' · ' + c.created.toLocaleString();
    updatePostButtons();
    redraw();
    renderSubs();
    cancelAnimationFrame(loop); loop = requestAnimationFrame(frameLoop);
  }

  // ---- subtitles panel
  function renderSubs() {
    if (!clip) return;
    const st = m('edSubStatus'), list = m('edSubList'), btn = m('edSubGen');
    btn.disabled = !!clip.subsBusy;
    btn.textContent = clip.subs ? 'Redo subtitles' : 'Generate subtitles';
    if (clip.subsBusy) st.textContent = clip.subsBusy;
    else if (clip.subsError) st.textContent = 'Subtitles failed: ' + clip.subsError;
    else if (!clip.audio) st.textContent = 'This clip has no audio.';
    else if (!clip.subs) st.textContent = 'No subtitles yet.';
    else st.textContent = clip.subs.length ? `${clip.subs.length} lines. Fix any word below.` : 'No speech found in this clip.';
    list.innerHTML = '';
    for (const ph of clip.subs || []) {
      const row = document.createElement('div'); row.className = 'subrow';
      row.innerHTML = `<button title="Jump here">${ph.start.toFixed(1)}s</button><input type="text">`;
      const inp = row.querySelector('input'); inp.value = ph.words.map(w => w.text).join(' ');
      inp.addEventListener('input', () => { Subs.setPhraseText(ph, inp.value); markDirty(); });
      row.querySelector('button').onclick = () => { video().currentTime = Math.max(0, ph.start - 0.2); };
      list.appendChild(row);
    }
  }
  function generateSubs(c) {
    if (c.subsBusy) return;
    c.subsBusy = 'Preparing audio…'; c.subsError = null; renderSubs(); renderClips();
    Subs.transcribe(c, p => {
      c.subsBusy = p.stage === 'download' ? `Downloading speech model (one time)… ${Math.round(p.progress || 0)}%`
        : p.stage === 'transcribe' ? 'Listening…' : 'Preparing audio…';
      if (clip === c) renderSubs();
    }).then(ph => { c.subs = ph; }).catch(e => { c.subsError = e.message; })
      .finally(() => { c.subsBusy = null; if (clip === c) { renderSubs(); markDirty(); } renderClips(); });
  }
  function defaultPostText(c) {
    const r = c.reasons.join(' ');
    const tags = ['#gaming', '#gamingclips', '#fyp', '#reels'];
    if (/reaction/i.test(r)) tags.push('#reaction');
    if (/loud|fast/i.test(r)) tags.push('#clutch');
    return '\n\n' + tags.join(' ');
  }
  function close() {
    if (rendering) return;
    video().pause();
    if (clip) { clip.edits = { ...ed }; clip.postText = m('edPost').value; }
    cancelAnimationFrame(loop);
    m('editor').classList.remove('open'); clip = null;
    renderClips();
  }
  function bind() {
    for (const el of m('editor').querySelectorAll('[data-ed]')) {
      el.addEventListener('input', () => {
        const k = el.dataset.ed;
        ed[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? parseFloat(el.value) : el.value;
        if (k === 'trimStart') { ed.trimStart = Math.min(ed.trimStart, ed.trimEnd - 1); el.value = ed.trimStart; video().currentTime = ed.trimStart; }
        if (k === 'trimEnd') { ed.trimEnd = Math.max(ed.trimEnd, ed.trimStart + 1); el.value = ed.trimEnd; video().currentTime = Math.max(ed.trimStart, ed.trimEnd - 1.5); }
        markDirty(); redraw();
      });
    }
    m('edSetIn').onclick = () => { ed.trimStart = Math.min(video().currentTime, ed.trimEnd - 1); syncInputs(); markDirty(); redraw(); };
    m('edSetOut').onclick = () => { ed.trimEnd = Math.max(video().currentTime, ed.trimStart + 1); syncInputs(); markDirty(); redraw(); };
    m('edPlay').onclick = () => { const v = video(); if (v.currentTime < ed.trimStart || v.currentTime >= ed.trimEnd - 0.05) v.currentTime = ed.trimStart; v.play(); };
    video().addEventListener('timeupdate', () => {
      const v = video(); if (!clip) return;
      if (!v.paused && v.currentTime >= ed.trimEnd) { v.pause(); v.currentTime = ed.trimStart; }
      m('edHead').style.left = (v.currentTime / clip.duration * 100) + '%';
    });
    m('edClose').onclick = close;
    m('editor').addEventListener('click', e => { if (e.target.id === 'editor') close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) close(); });
    m('edExport').onclick = exportClip;
    m('edSubGen').onclick = () => clip && generateSubs(clip);
    m('edDownload').onclick = () => { const b = clip.editedBlob || clip.blob; download(b, fileName()); };
    m('edShare').onclick = share;
    m('edCopy').onclick = () => copyText(true);
    m('edTikTok').onclick = () => { copyText(false); window.open('https://www.tiktok.com/tiktokstudio/upload', '_blank', 'noopener'); };
    m('edInsta').onclick = () => { copyText(false); window.open('https://www.instagram.com/', '_blank', 'noopener'); };
  }
  function syncInputs() { for (const el of m('editor').querySelectorAll('[data-ed]')) el.value = ed[el.dataset.ed]; }
  function markDirty() { if (clip && clip.editedBlob) m('edStatus').textContent = 'Changed since last export — export again before posting.'; clip.dirty = true; updatePostButtons(); }
  function fileName() { return (clip.editedBlob ? clip.name + '_edit' : clip.name) + '.mp4'; }
  function updatePostButtons() {
    const f = new File([new Uint8Array(1)], 'x.mp4', { type: 'video/mp4' });
    m('edShare').style.display = navigator.canShare && navigator.canShare({ files: [f] }) ? '' : 'none';
  }
  async function copyText(say) {
    clip.postText = m('edPost').value;
    try { await navigator.clipboard.writeText(clip.postText.trim()); if (say) toast('Description copied'); else toast('Description copied — paste it into the post. Upload ' + fileName()); }
    catch (_) { toast('Could not copy — select the text and copy it manually'); }
  }
  async function share() {
    const b = clip.editedBlob || clip.blob;
    try { await navigator.share({ files: [new File([b], fileName(), { type: 'video/mp4' })], text: m('edPost').value.trim() }); }
    catch (e) { if (e.name !== 'AbortError') toast('Share failed: ' + e.message); }
  }

  let rendering = false;
  async function exportClip() {
    if (rendering) return;
    rendering = true; m('edExport').disabled = true;
    m('edStatus').textContent = 'Rendering…';
    try {
      const blob = await render(clip, ed, p => { m('edProgress').style.width = (p * 100).toFixed(1) + '%'; });
      clip.edits = { ...ed }; clip.postText = m('edPost').value;
      if (clip.editedUrl) URL.revokeObjectURL(clip.editedUrl);
      clip.editedBlob = blob; clip.editedUrl = URL.createObjectURL(blob); clip.dirty = false;
      const saved = await saveFile(clip.name + '_edit.mp4', blob);
      m('edStatus').innerHTML = `Exported ${(blob.size / 1e6).toFixed(1)} MB${saved ? ' · saved as ' + esc(clip.name) + '_edit.mp4' : ''}. <a href="${clip.editedUrl}" target="_blank">Watch export</a> · ready to post ↓`;
    } catch (e) {
      console.error(e); m('edStatus').textContent = 'Export failed: ' + e.message;
    }
    rendering = false; m('edExport').disabled = false;
  }

  // Re-encode the trimmed range with overlays burned in. Audio is copied as-is.
  async function render(c, e, progress) {
    const v = c.video, t0 = c.baseUs + e.trimStart * 1e6, t1 = c.baseUs + e.trimEnd * 1e6;
    let i = 0;
    for (let k = 0; k < v.samples.length; k++) { if (v.samples[k].ts > t0) break; if (v.samples[k].key) i = k; }
    const list = v.samples.slice(i).filter(s => s.ts < t1);
    e = { ...SUB_DEFAULTS, ...e };
    const hasText = (e.title && e.title.trim()) || (e.caption && e.caption.trim()) || (e.subsOn && c.subs && c.subs.length);
    const audioFor = start => c.audio ? { ...c.audio, samples: c.audio.samples.filter(s => s.ts >= start && s.ts < t1).map(s => ({ ...s, ts: s.ts - start })) } : null;

    if (!hasText) { // lossless: cut at the keyframe before the trim start
      const start = list[0].ts;
      progress(1);
      return MP4.muxToBlob({ ...v, samples: list.map(s => ({ ...s, ts: s.ts - start })) }, audioFor(start), 0, t1 - start);
    }

    const oc = new OffscreenCanvas(W, H), cx = oc.getContext('2d');
    const out = []; let desc = null, codecOut = v.codec, lastKey = -1e9, err = null;
    const enc = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !desc) { desc = toU8(meta.decoderConfig.description); codecOut = meta.decoderConfig.codec || codecOut; }
        const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
        out.push({ data: d, ts: chunk.timestamp, key: chunk.type === 'key' });
      },
      error: x => { err = x; },
    });
    enc.configure({ codec: v.codec, width: W, height: H, bitrate: 10e6, framerate: S.fps, latencyMode: 'quality', avc: { format: 'avc' } });
    let done = 0;
    const dec = new VideoDecoder({
      output: frame => {
        const ts = frame.timestamp;
        if (ts >= t0 && ts < t1 && !err) {
          cx.drawImage(frame, 0, 0, W, H);
          drawOverlays(cx, e, S.accent, (ts - c.baseUs) / 1e6, c.subs);
          const rel = ts - t0;
          const nf = new VideoFrame(oc, { timestamp: rel, alpha: 'discard' });
          const key = rel - lastKey >= 1e6; if (key) lastKey = rel;
          enc.encode(nf, { keyFrame: key }); nf.close();
        }
        frame.close();
        done++; progress(done / list.length);
      },
      error: x => { err = x; },
    });
    dec.configure({ codec: v.codec, description: v.description, codedWidth: W, codedHeight: H });
    for (const s of list) {
      if (err) break;
      dec.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.ts, data: s.data }));
      while ((dec.decodeQueueSize > 6 || enc.encodeQueueSize > 6) && !err) await new Promise(r => setTimeout(r, 4));
    }
    await dec.flush(); await enc.flush();
    dec.close(); enc.close();
    if (err) throw err;
    if (!out.length) throw new Error('nothing was encoded');
    return MP4.muxToBlob({ samples: out, width: W, height: H, description: desc, codec: codecOut }, audioFor(t0), 0, t1 - t0);
  }

  const isOpen = () => m('editor').classList.contains('open');
  document.addEventListener('DOMContentLoaded', bind);
  if (document.readyState !== 'loading') bind();
  return { open, isOpen, render, generateSubs };
})();
