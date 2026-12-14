// Game Clips Generator — capture, 9:16 compositor, encoder ring buffer, highlight detection.
'use strict';

const W = 1080, H = 1920;
const MAX_CLIP_S = 60;
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  layout: 'stack', gameZoom: 1, gamePanX: 0.5, gamePanY: 0.5, camZoom: 1.2, camPanX: 0.5, camPanY: 0.4,
  mirror: true, camSize: 0.36, handle: '', accent: '#ff2d55', gameVol: 1, micVol: 1, discordVol: 1, useDiscord: false, discordApp: 'Discord.exe', discordOn: false, gameApp: '', autoMix: true, duck: 8, autoSubs: true, micNR: 'strong', gate: 5, micAgc: false,
  fps: 30, bitrate: 8, pre: 20, post: 6, sensitivity: 6,
  useGame: true, useMic: true, useMotion: true, voice: false, saveSession: false, safeZone: true,
};
const S = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('gcg.settings') || '{}'));
function saveSettings() { localStorage.setItem('gcg.settings', JSON.stringify(S)); }

function bindSettings() {
  for (const el of $$('[data-key]')) {
    const k = el.dataset.key;
    if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k];
    const out = $(`output[data-for="${k}"]`);
    const show = () => { if (out) out.textContent = fmtSetting(k, S[k]); };
    show();
    el.addEventListener('input', () => {
      S[k] = el.type === 'checkbox' ? el.checked : (el.type === 'range' || el.type === 'number' || el.tagName === 'SELECT' && /^\d/.test(el.value)) ? parseFloat(el.value) : el.value;
      show(); saveSettings(); onSettingChanged(k);
    });
  }
  for (const b of $$('[data-layout]')) {
    b.classList.toggle('on', b.dataset.layout === S.layout);
    b.addEventListener('click', () => {
      S.layout = b.dataset.layout; saveSettings();
      $$('[data-layout]').forEach(x => x.classList.toggle('on', x === b));
      updateLayoutControls();
    });
  }
  updateLayoutControls();
}
function fmtSetting(k, v) {
  if (k === 'pre' || k === 'post') return v + ' s';
  if (k === 'duck') return v ? '−' + v + ' dB' : 'off';
  if (k === 'gate') return v ? v + '/10' : 'off';
  if (k === 'bitrate') return v + ' Mbps';
  if (/Vol$/.test(k)) return Math.round(v * 100) + '%';
  if (k === 'camSize') return Math.round(v * 100) + '%';
  if (/Zoom$/.test(k)) return v.toFixed(2) + '×';
  return v;
}
function updateLayoutControls() {
  $('#camSizeRow').style.display = S.layout === 'stack' ? '' : 'none';
}
function onSettingChanged(k) {
  if (k === 'gameVol' && gameGain) gameGain.gain.value = S.gameVol;
  if (k === 'micVol' && micGain) micGain.gain.value = S.micVol;
  if (k === 'discordVol' && discordGain) discordGain.gain.value = S.discordVol;
  if (k === 'gate') rebuildMicChain();
  if (k === 'micNR' || k === 'micAgc') { rebuildMicChain(); if ($('#micSel').value) setMic($('#micSel').value); }
  if (k === 'voice') setVoice(S.voice);
  if (k === 'safeZone') $('#safe').style.display = S.safeZone ? '' : 'none';
  if (k === 'fps') { if (!rec) startTicker(); }
}

// ---------------------------------------------------------------- sources
const src = { game: null, cam: null, gameStream: null, camStream: null, micStream: null, discordStream: null, gameReader: null, camReader: null, test: null };

async function pumpFrames(track, slot) {
  const proc = new MediaStreamTrackProcessor({ track });
  const reader = proc.readable.getReader();
  src[slot + 'Reader'] = reader;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (src[slot + 'Reader'] !== reader) { value.close(); break; }
      const old = src[slot]; src[slot] = value; if (old) old.close();
    }
  } catch (e) { /* track ended */ }
  if (src[slot + 'Reader'] === reader) { if (src[slot]) src[slot].close(); src[slot] = null; src[slot + 'Reader'] = null; }
}
function stopSlot(slot) {
  const r = src[slot + 'Reader']; src[slot + 'Reader'] = null;
  if (r) r.cancel().catch(() => {});
  if (src[slot]) { src[slot].close(); src[slot] = null; }
}

async function shareGame() {
  ensureAudio(); actx.resume();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60 }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'include',
    });
  } catch (e) { if (e.name !== 'NotAllowedError') toast('Screen share failed: ' + e.message); return; }
  setGameStream(stream, 'shared');
}
function useTestPattern() { ensureAudio(); actx.resume(); stopGame(); setGameStream(makeTestSource(), 'test'); }

function setGameStream(stream, kind) {
  if (kind !== 'test') stopGame();
  src.gameStream = stream;
  const vt = stream.getVideoTracks()[0];
  vt.addEventListener('ended', () => { if (src.gameStream === stream) { stopGame(); toast('Game capture ended'); } });
  pumpFrames(vt, 'game');
  const fromApp = S.gameApp && gameAppAudio && gameAppAudio.want;
  if (!fromApp) attachAudio('game', stream);
  const hasAudio = stream.getAudioTracks().length > 0;
  $('#gameStatus').textContent = kind === 'test' ? 'Test pattern (fake game with explosions every ~12 s)'
    : (vt.label || 'Shared') + (fromApp ? ' · audio from ' + S.gameApp : hasAudio ? ' · with audio' : ' · NO AUDIO (tick "Share system audio", or pick the game under Game audio)');
  $('#gameStatus').className = 'status ' + (hasAudio || fromApp || kind === 'test' ? 'ok' : 'warn');
  det.warmUntil = performance.now() + 6000;
}
function stopGame() {
  stopSlot('game');
  if (src.gameStream) src.gameStream.getTracks().forEach(t => t.stop());
  if (src.test) { src.test.stop(); src.test = null; }
  src.gameStream = null;
  if (!(gameAppAudio && gameAppAudio.want)) attachAudio('game', null);
  $('#gameStatus').textContent = 'No game source'; $('#gameStatus').className = 'status';
}

async function setCamera(deviceId) {
  stopSlot('cam');
  if (src.camStream) src.camStream.getTracks().forEach(t => t.stop());
  src.camStream = null;
  if (!deviceId) return;
  try {
    src.camStream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: deviceId === 'default' ? undefined : { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    pumpFrames(src.camStream.getVideoTracks()[0], 'cam');
  } catch (e) { toast('Camera failed: ' + e.message); }
}
async function setMic(deviceId) {
  if (src.micStream) src.micStream.getTracks().forEach(t => t.stop());
  src.micStream = null; ensureAudio(); attachAudio('mic', null);
  if (!deviceId) return;
  try {
    src.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId === 'default' ? undefined : { exact: deviceId }, echoCancellation: true,
        noiseSuppression: S.micNR === 'browser', autoGainControl: !!S.micAgc },
    });
    actx.resume();
    attachAudio('mic', src.micStream);
    loadMicCleanup();
    voiceStatus();
  } catch (e) { toast('Microphone failed: ' + e.message); }
}
// App audio via the AppAudioBridge helper (helper/AppAudioBridge.exe): Windows per-app capture streamed over a
// local WebSocket. Used for Discord, and optionally for the game's own sound.
const BRIDGE = '127.0.0.1:8791';
const PCM_WORKLET = `
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super(); this.len = 48000 * 2 * 2; this.buf = new Float32Array(this.len); this.w = 0; this.r = 0; this.n = 0; this.on = false;
    this.port.onmessage = e => {
      const a = new Int16Array(e.data), L = this.len;
      for (let i = 0; i < a.length; i++) { this.buf[this.w] = a[i] / 32768; this.w = (this.w + 1) % L; }
      this.n = Math.min(L, this.n + a.length);
      const max = 48000 * 2 * 0.3, keep = 48000 * 2 * 0.08;
      if (this.n > max) { const drop = (this.n - keep) & ~1; this.r = (this.r + drop) % L; this.n -= drop; } // stay near real time
    };
  }
  process(_, outs) {
    const L = outs[0][0], R = outs[0][1] || outs[0][0], len = this.len;
    if (!this.on) { if (this.n < 48000 * 2 * 0.04) { L.fill(0); R.fill(0); return true; } this.on = true; }
    for (let i = 0; i < L.length; i++) {
      if (this.n >= 2) { L[i] = this.buf[this.r]; R[i] = this.buf[(this.r + 1) % len]; this.r = (this.r + 2) % len; this.n -= 2; }
      else { L[i] = 0; R[i] = 0; this.on = false; }
    }
    return true;
  }
}
registerProcessor('pcm-player', PcmPlayer);`;
let workletReady = null;
function loadWorklet() {
  if (!workletReady) workletReady = actx.audioWorklet.addModule(URL.createObjectURL(new Blob([PCM_WORKLET], { type: 'text/javascript' })));
  return workletReady;
}
async function bridgeApps() {
  const r = await fetch(`http://${BRIDGE}/apps`, { cache: 'no-store' });
  return r.json();
}

class AppAudio {
  constructor(slot, statusEl, onState) { this.slot = slot; this.statusEl = statusEl; this.onState = onState || (() => {}); this.ws = null; this.node = null; this.exe = ''; this.want = false; this.retry = 0; }
  status(t, cls) { this.statusEl.textContent = t; this.statusEl.className = 'status ' + (cls || ''); }
  async connect(exe) {
    this.disconnect(true);
    this.exe = exe; this.want = true;
    ensureAudio();
    try { await loadWorklet(); } catch (e) { this.status('Audio worklet failed: ' + e.message, 'warn'); return; }
    this.open();
  }
  open() {
    if (!this.want) return;
    clearTimeout(this.retry);
    this.status('Connecting to ' + this.exe + '…');
    let ws;
    try { ws = new WebSocket(`ws://${BRIDGE}/capture?exe=${encodeURIComponent(this.exe)}`); }
    catch (e) { this.fail('Can’t reach AppAudioBridge'); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let got = false;
    ws.onmessage = e => {
      if (typeof e.data === 'string') {
        const m = JSON.parse(e.data);
        if (m.error) { this.status(m.error + ' — retrying', 'warn'); return; }
        got = true;
        this.node = new AudioWorkletNode(actx, 'pcm-player', { numberOfInputs: 0, outputChannelCount: [2] });
        attachAudio(this.slot, this.node);
        actx.resume();
        this.status('🎧 Capturing ' + m.exe, 'ok');
        this.onState(true);
        return;
      }
      if (this.node) this.node.port.postMessage(e.data, [e.data]);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.node) { attachAudio(this.slot, null); this.node.disconnect(); this.node = null; this.onState(false); }
      if (this.want) this.fail(got ? this.exe + ' stopped — reconnecting…' : 'AppAudioBridge isn’t running (or ' + this.exe + ' isn’t open)');
    };
  }
  fail(msg) { this.status(msg, 'warn'); clearTimeout(this.retry); this.retry = setTimeout(() => this.open(), 3000); }
  disconnect(quiet) {
    this.want = false; clearTimeout(this.retry);
    const ws = this.ws; this.ws = null; if (ws) ws.close();
    if (this.node) { attachAudio(this.slot, null); this.node.disconnect(); this.node = null; this.onState(false); }
    if (!quiet) this.status('Off');
  }
  get live() { return !!this.node; }
}
let discordAudio, gameAppAudio;

async function refreshAppLists(say) {
  let apps = [];
  try { apps = await bridgeApps(); $('#bridgeState').textContent = ''; }
  catch (_) { if (say) toast('AppAudioBridge isn’t running — start AppAudioBridge.exe first'); $('#bridgeState').textContent = 'Helper not running'; }
  const names = [...new Set(apps.map(a => a.exe).filter(n => !/^AppAudioBridge\.exe$/i.test(n)))].sort((a, b) => a.localeCompare(b));
  const fill = (sel, first, keep) => {
    sel.innerHTML = first;
    const all = new Set(names); if (keep) all.add(keep);
    for (const n of [...all].sort((a, b) => a.localeCompare(b))) { const o = document.createElement('option'); o.value = n; o.textContent = n.replace(/\.exe$/i, ''); sel.appendChild(o); }
    if (keep) sel.value = keep;
  };
  fill($('#discordApp'), '', S.discordApp || 'Discord.exe');
  fill($('#gameAudioSel'), '<option value="">From screen share</option>', S.gameApp);
  if (!S.gameApp) $('#gameAudioSel').value = '';
}
function setGameAudioSource(exe) {
  S.gameApp = exe; saveSettings();
  if (exe) gameAppAudio.connect(exe);
  else { gameAppAudio.disconnect(true); $('#gameAudioStatus').textContent = ''; if (src.gameStream) attachAudio('game', src.gameStream); }
}

async function fillDevices(ask) {
  if (ask) {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); s.getTracks().forEach(t => t.stop()); }
    catch (e) { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); } catch (_) {} }
  }
  const devs = await navigator.mediaDevices.enumerateDevices();
  for (const [sel, kind, store, none] of [[$('#micSel'), 'audioinput', 'gcg.mic', 'None'], [$('#camSel'), 'videoinput', 'gcg.cam', 'None']]) {
    const cur = sel.value || localStorage.getItem(store) || '';
    sel.innerHTML = `<option value="">${none}</option>`;
    for (const d of devs.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'communications')) {
      const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || ({ audioinput: 'Microphone', videoinput: 'Camera', audiooutput: 'Speaker' }[kind]); sel.appendChild(o);
    }
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
  }
  $('#devHint').style.display = devs.some(d => d.label) ? 'none' : '';
}

// Test pattern: a fake "game" with periodic explosions so detection and clipping can be tried without a game.
function makeTestSource() {
  const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
  const g = c.getContext('2d');
  const dest = actx.createMediaStreamDestination();
  const hum = actx.createOscillator(); hum.frequency.value = 110; const humG = actx.createGain(); humG.gain.value = 0.03;
  hum.connect(humG).connect(dest); hum.start();
  const nb = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate); const nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const noise = actx.createBufferSource(); noise.buffer = nb; noise.loop = true;
  const noiseG = actx.createGain(); noiseG.gain.value = 0.004; noise.connect(noiseG).connect(dest); noise.start();
  let next = performance.now() + 9000, burst = 0, x = 0;
  const parts = [];
  const draw = () => {
    const t = performance.now();
    if (t > next) {
      burst = t; next = t + 10000 + Math.random() * 5000;
      noiseG.gain.setValueAtTime(0.8, actx.currentTime); noiseG.gain.exponentialRampToValueAtTime(0.004, actx.currentTime + 1.4);
      for (let i = 0; i < 60; i++) parts.push({ x: 960, y: 540, vx: (Math.random() - .5) * 60, vy: (Math.random() - .5) * 60, l: 1 });
    }
    const b = Math.max(0, 1 - (t - burst) / 900);
    const shake = b * 40;
    g.setTransform(1, 0, 0, 1, (Math.random() - .5) * shake, (Math.random() - .5) * shake);
    g.fillStyle = `rgb(${20 + b * 235},${30 + b * 160},${50 + b * 40})`; g.fillRect(-50, -50, 2020, 1180);
    x = (x + 6) % 1920;
    g.fillStyle = '#2a3a5a'; for (let i = 0; i < 12; i++) g.fillRect((i * 200 - x + 1920) % 1920, 700, 120, 380);
    g.fillStyle = '#ffcc00'; g.beginPath(); g.arc(960, 540 + Math.sin(t / 300) * 40, 50, 0, 7); g.fill();
    for (const p of parts) { p.x += p.vx; p.y += p.vy; p.l -= 0.03; g.fillStyle = `rgba(255,${120 + Math.random() * 120 | 0},0,${Math.max(0, p.l)})`; g.fillRect(p.x, p.y, 22, 22); }
    while (parts.length && parts[0].l <= 0) parts.shift();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#fff'; g.font = 'bold 48px sans-serif'; g.fillText('TEST PATTERN  ' + new Date().toLocaleTimeString(), 40, 80);
  };
  draw();
  const stream = c.captureStream(30);
  stream.addTrack(dest.stream.getAudioTracks()[0]);
  // driven by the worker ticker: main-thread timers get throttled in background tabs
  src.test = { draw, stop() { hum.stop(); noise.stop(); } };
  return stream;
}

// ---------------------------------------------------------------- audio graph
let actx = null, mixDest, gameGain, micGain, gameAn, micAn, gameNode = null, micNode = null;
let discordGain, discordAn, discordNode = null;
const anBuf = new Float32Array(2048);
function ensureAudio() {
  if (actx) return;
  actx = new AudioContext({ sampleRate: 48000 });
  mixDest = actx.createMediaStreamDestination(); mixDest.channelCount = 2;
  gameGain = actx.createGain(); gameGain.gain.value = S.gameVol;
  micGain = actx.createGain(); micGain.gain.value = S.micVol;
  micIn = actx.createGain(); micIn.connect(micGain); // mic → [RNNoise] → [gate] → mic volume
  gameAn = actx.createAnalyser(); gameAn.fftSize = 2048;
  micAn = actx.createAnalyser(); micAn.fftSize = 2048;
  discordGain = actx.createGain(); discordGain.gain.value = S.discordVol;
  discordAn = actx.createAnalyser(); discordAn.fftSize = 2048;
  // source gain → auto-mix gain → limiter → recording. Analysers sit before the auto gain so leveling can't feed back.
  limiter = actx.createDynamicsCompressor();
  limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.003; limiter.release.value = 0.25;
  limiter.connect(mixDest);
  for (const [k, g] of [['game', gameGain], ['mic', micGain], ['discord', discordGain]]) {
    autoG[k] = actx.createGain(); g.connect(autoG[k]).connect(limiter);
    postAn[k] = actx.createAnalyser(); postAn[k].fftSize = 2048; autoG[k].connect(postAn[k]); // what actually goes in the recording
  }
  postAn.master = actx.createAnalyser(); postAn.master.fftSize = 2048; limiter.connect(postAn.master);
  gameGain.connect(gameAn); micGain.connect(micAn); discordGain.connect(discordAn);
}

// ---------------------------------------------------------------- mic cleanup: RNNoise + noise gate
let micIn = null, rnnoiseNode = null, gateNode = null, micCleanupLoading = null;
const gateState = { open: false, floor: -90, db: -90 };
const NS_BASE = 'https://cdn.jsdelivr.net/npm/@sapphi-red/web-noise-suppressor@0.3.5/dist/';
const GATE_WORKLET = `
class AutoGate extends AudioWorkletProcessor {
  constructor() {
    super(); this.on = true; this.margin = 10; this.range = -25; this.floor = -70; this.g = 1; this.hold = 0; this.open = false; this.t = 0; this.db = -90;
    this.openFor = 0;
    this.port.onmessage = e => Object.assign(this, e.data);
  }
  process(ins, outs) {
    const i = ins[0], o = outs[0];
    if (!i || !i.length) return true;
    const n = i[0].length, dt = n / sampleRate;
    let s = 0; for (const ch of i) for (let k = 0; k < n; k++) s += ch[k] * ch[k];
    const db = 10 * Math.log10(s / (n * i.length) + 1e-12);
    this.db = db;
    // noise floor: drops quickly to quiet moments, creeps up slowly (only while the gate is closed)
    if (db < this.floor) this.floor += (db - this.floor) * Math.min(1, dt / 0.08);
    else if (!this.open) this.floor += Math.min(db - this.floor, 1.5 * dt);
    // never below -58 dBFS: noise-removal leaves faint tails that would otherwise hold the gate open
    const thr = Math.max(this.floor + this.margin, -58);
    if (db > thr) { this.open = true; this.hold = 0.25; } else if ((this.hold -= dt) <= 0) this.open = false;
    // open non-stop for 8 s means constant background (game bleeding into the mic), not talking: raise the floor
    this.openFor = this.open ? this.openFor + dt : 0;
    if (this.openFor > 8) this.floor += Math.min(db - this.floor, 3 * dt);
    const target = !this.on || this.open ? 1 : Math.pow(10, this.range / 20);
    const a = Math.exp(-1 / (sampleRate * (target > this.g ? 0.004 : 0.12)));
    for (let k = 0; k < n; k++) {
      this.g = target + (this.g - target) * a;
      for (let c = 0; c < o.length; c++) o[c][k] = (i[c] || i[0])[k] * this.g;
    }
    if ((this.t += dt) > 0.1) { this.t = 0; this.port.postMessage({ open: this.open, floor: this.floor, db: this.db }); }
    return true;
  }
}
registerProcessor('auto-gate', AutoGate);

// Voice-command tap on the RAW mic (before noise removal and the gate, so their settings can't affect it).
// Keeps the last 2.5 s and, while someone is talking, hands that window over every 0.5 s.
// Needs no silence around the command, so it works with game sound bleeding into the mic.
class VoiceTap extends AudioWorkletProcessor {
  constructor() {
    super(); this.listen = false; this.win = new Float32Array(Math.round(sampleRate * 2.5)); this.w = 0;
    this.floor = -60; this.act = 0; this.tick = 0;
    this.port.onmessage = e => Object.assign(this, e.data);
  }
  process(ins) {
    const i = ins[0];
    if (!this.listen || !i || !i.length) return true;
    const x = i[0], n = x.length, dt = n / sampleRate, L = this.win.length;
    let s = 0;
    for (let k = 0; k < n; k++) { s += x[k] * x[k]; this.win[this.w] = x[k]; this.w = (this.w + 1) % L; }
    const db = 10 * Math.log10(s / n + 1e-12);
    // background level: drops fast, rises slowly, so constant game bleed becomes "normal"
    this.floor += (db < this.floor ? Math.min(1, dt / 0.3) : Math.min(1, dt / 6)) * (db - this.floor);
    if (db > Math.max(this.floor + 6, -62)) this.act = 0.8; else this.act -= dt;
    if ((this.tick += dt) >= 0.5 && this.act > 0) {
      this.tick = 0;
      const out = new Float32Array(L);
      out.set(this.win.subarray(this.w)); out.set(this.win.subarray(0, this.w), L - this.w);
      this.port.postMessage({ snippet: out }, [out.buffer]);
    }
    return true;
  }
}
registerProcessor('voice-tap', VoiceTap);`;
let voiceTap = null;

function loadMicCleanup() {
  if (micCleanupLoading) return micCleanupLoading;
  micCleanupLoading = (async () => {
    try {
      await actx.audioWorklet.addModule(URL.createObjectURL(new Blob([GATE_WORKLET], { type: 'text/javascript' })));
      gateNode = new AudioWorkletNode(actx, 'auto-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      gateNode.port.onmessage = e => Object.assign(gateState, e.data);
      voiceTap = new AudioWorkletNode(actx, 'voice-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
      voiceTap.port.onmessage = e => onVoiceSnippet(e.data.snippet);
      voiceTap.port.postMessage({ listen: !!S.voice });
      micIn.connect(voiceTap); // raw mic, straight from the source
    } catch (e) { console.warn('gate', e); }
    try {
      const M = await import(NS_BASE + 'index.js');
      const wasm = await M.loadRnnoise({ url: NS_BASE + 'rnnoise.wasm', simdUrl: NS_BASE + 'rnnoise_simd.wasm' });
      await actx.audioWorklet.addModule(NS_BASE + 'rnnoise/workletProcessor.js');
      rnnoiseNode = new M.RnnoiseWorkletNode(actx, { wasmBinary: wasm, maxChannels: 1 });
    } catch (e) { console.warn('rnnoise', e); toast('Strong noise removal could not load (offline?). Using the browser’s instead.'); }
    rebuildMicChain();
  })();
  return micCleanupLoading;
}
function rebuildMicChain() {
  if (!micIn) return;
  for (const n of [micIn, rnnoiseNode, gateNode]) if (n) try { n.disconnect(); } catch (_) {}
  if (voiceTap) micIn.connect(voiceTap);
  const chain = [micIn];
  if (S.micNR === 'strong' && rnnoiseNode) chain.push(rnnoiseNode);
  if (gateNode) { chain.push(gateNode); gateNode.port.postMessage({ on: S.gate > 0, margin: 4 + S.gate * 1.4, range: -(8 + S.gate * 3.5) }); }
  chain.push(micGain);
  for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
}

// ---------------------------------------------------------------- auto mixer
// Levels each source toward a target loudness, ducks the game while anyone talks, and limits the master.
let limiter = null;
const autoG = {}, postAn = {};
const levelHold = {};
function peakDb(an) {
  an.getFloatTimeDomainData(anBuf);
  let p = 0; for (let i = 0; i < anBuf.length; i++) { const v = Math.abs(anBuf[i]); if (v > p) p = v; }
  return 20 * Math.log10(p + 1e-9);
}
const AUTOMIX = {
  game: { target: -24, db: 0, lvl: null }, mic: { target: -18, db: 0, lvl: null }, discord: { target: -21, db: 0, lvl: null },
  talking: false, talkHold: 0,
};
function autoMix(dt) {
  if (!limiter) return;
  const now = actx.currentTime;
  if (!S.autoMix) {
    for (const k in autoG) { autoG[k].gain.setTargetAtTime(1, now, 0.2); AUTOMIX[k].db = 0; }
    AUTOMIX.talking = false;
    return;
  }
  const live = { game: !!gameNode, mic: !!micNode, discord: !!discordNode };
  for (const k of ['game', 'mic', 'discord']) {
    const a = AUTOMIX[k], x = det[k].x;
    if (!live[k]) { a.lvl = null; continue; }
    // Only learn loudness while the source is really active. For voices that means clearly above their own
    // background level (and the gate open), so steady room/fan noise never gets boosted.
    const voiceOn = k === 'game' ? x > -55
      : x > -50 && x > (det[k].m ?? -60) + 8 && (k !== 'mic' || !gateNode || S.gate <= 0 || gateState.open);
    if (voiceOn) {
      a.lvl = a.lvl === null ? x : a.lvl + Math.min(1, dt / 3) * (x - a.lvl);
      const want = Math.max(-24, Math.min(12, a.target - a.lvl)); // can pull a very hot game down a long way
      const rate = (want < a.db ? 6 : 1.5) * dt; // drop fast, rise slowly
      a.db += Math.max(-rate, Math.min(rate, want - a.db));
    }
  }
  // someone is talking: mic or Discord clearly above its quiet level
  const talkNow = (live.mic && det.mic.x > -42 && det.mic.x > (det.mic.m ?? -60) + 6) ||
                  (live.discord && det.discord.x > -42 && det.discord.x > (det.discord.m ?? -60) + 6);
  if (talkNow) AUTOMIX.talkHold = 0.6; else AUTOMIX.talkHold -= dt;
  const talking = AUTOMIX.talkHold > 0;
  AUTOMIX.talking = talking;
  for (const k of ['game', 'mic', 'discord']) {
    let db = AUTOMIX[k].db;
    if (k === 'game' && talking) db -= S.duck;
    autoG[k].gain.setTargetAtTime(Math.pow(10, db / 20), now, k === 'game' ? (talking ? 0.05 : 0.35) : 0.15);
  }
}
function attachAudio(kind, stream) {
  if (!actx) return;
  if (kind === 'game') { if (gameNode) gameNode.disconnect(); gameNode = null; }
  else if (kind === 'mic') { if (micNode) micNode.disconnect(); micNode = null; }
  else { if (discordNode) discordNode.disconnect(); discordNode = null; }
  if (!stream) return;
  if (!(stream instanceof AudioNode) && !stream.getAudioTracks().length) return;
  const n = stream instanceof AudioNode ? stream : actx.createMediaStreamSource(stream);
  n.connect({ game: gameGain, mic: micIn, discord: discordGain }[kind]);
  if (kind === 'game') gameNode = n; else if (kind === 'mic') micNode = n; else discordNode = n;
}
function levelDb(an) {
  an.getFloatTimeDomainData(anBuf);
  let s = 0; for (let i = 0; i < anBuf.length; i++) s += anBuf[i] * anBuf[i];
  return 20 * Math.log10(Math.sqrt(s / anBuf.length) + 1e-9);
}

// ---------------------------------------------------------------- compositor
const canvas = $('#stage');
// (no `desynchronized`: low-latency front-buffer mode shows half-drawn frames, which made overlays like the @tag flicker)
const ctx = canvas.getContext('2d', { alpha: false });
const blurC = new OffscreenCanvas(54, 96), blurX = blurC.getContext('2d');
blurX.filter = 'blur(2px)';

function dims(f) { return f ? [f.displayWidth, f.displayHeight] : [16, 9]; }

// Draw `frame` cropped to fill rect (x,y,w,h); clip is 'rect' | 'round' | 'circle'.
function cover(c, frame, x, y, w, h, zoom, px, py, mirror, clip) {
  const [fw, fh] = dims(frame);
  const scale = Math.max(w / fw, h / fh) * zoom;
  const sw = Math.min(fw, w / scale), sh = Math.min(fh, h / scale);
  const sx = (fw - sw) * px, sy = (fh - sh) * py;
  c.save();
  c.beginPath();
  if (clip === 'circle') c.arc(x + w / 2, y + h / 2, w / 2, 0, Math.PI * 2);
  else if (clip === 'round') c.roundRect(x, y, w, h, 28);
  else c.rect(x, y, w, h);
  c.clip();
  if (!frame) {
    c.fillStyle = '#16161c'; c.fillRect(x, y, w, h);
  } else if (mirror) {
    c.translate(x + w, y); c.scale(-1, 1); c.drawImage(frame, sx, sy, sw, sh, 0, 0, w, h);
  } else c.drawImage(frame, sx, sy, sw, sh, x, y, w, h);
  c.restore();
}
function placeholder(c, label, x, y, w, h) {
  c.fillStyle = 'rgba(255,255,255,.35)'; c.font = '600 44px "Segoe UI", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(label, x + w / 2, y + h / 2); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
function blurredBackground(c, frame) {
  if (frame) {
    cover(blurX, frame, 0, 0, 54, 96, 1, .5, .5, false, 'rect');
    c.imageSmoothingQuality = 'high';
    c.drawImage(blurC, -20, -20, W + 40, H + 40);
    c.fillStyle = 'rgba(0,0,0,.45)'; c.fillRect(0, 0, W, H);
  } else { c.fillStyle = '#0d0d12'; c.fillRect(0, 0, W, H); }
}
function pill(c, text, cx, cy) {
  if (!text) return;
  c.font = '700 40px "Segoe UI", sans-serif';
  const tw = c.measureText(text).width, pw = tw + 56, ph = 68;
  c.fillStyle = S.accent; c.beginPath(); c.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, ph / 2); c.fill();
  c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, cx, cy + 2);
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}

function compose() {
  const g = src.game, cam = src.cam, L = S.layout;
  const [gw, gh] = dims(g);
  if (L === 'stack') {
    const ch = Math.round(H * S.camSize);
    cover(ctx, cam, 0, 0, W, ch, S.camZoom, S.camPanX, S.camPanY, S.mirror, 'rect');
    if (!cam) placeholder(ctx, 'No camera', 0, 0, W, ch);
    cover(ctx, g, 0, ch, W, H - ch, S.gameZoom, S.gamePanX, S.gamePanY, false, 'rect');
    if (!g) placeholder(ctx, 'No game source', 0, ch, W, H - ch);
    ctx.fillStyle = S.accent; ctx.fillRect(0, ch - 4, W, 8);
    pill(ctx, S.handle, W / 2, ch);
  } else if (L === 'split') {
    cover(ctx, g, 0, 0, W, H / 2, S.gameZoom, S.gamePanX, S.gamePanY, false, 'rect');
    if (!g) placeholder(ctx, 'No game source', 0, 0, W, H / 2);
    cover(ctx, cam, 0, H / 2, W, H / 2, S.camZoom, S.camPanX, S.camPanY, S.mirror, 'rect');
    if (!cam) placeholder(ctx, 'No camera', 0, H / 2, W, H / 2);
    ctx.fillStyle = S.accent; ctx.fillRect(0, H / 2 - 4, W, 8);
    pill(ctx, S.handle, W / 2, H / 2);
  } else { // 'bubble' and 'game'
    blurredBackground(ctx, g);
    const m = 24, aw = W - 2 * m, ah = Math.round(aw * gh / gw);
    const ay = Math.round(H * 0.5 - ah / 2 + (L === 'bubble' ? 90 : 0));
    cover(ctx, g, m, ay, aw, ah, S.gameZoom, S.gamePanX, S.gamePanY, false, 'round');
    if (!g) placeholder(ctx, 'No game source', m, ay, aw, ah);
    if (L === 'bubble') {
      const d = 400, cx = W / 2, cy = ay - d / 2 - 40;
      ctx.fillStyle = S.accent; ctx.beginPath(); ctx.arc(cx, cy, d / 2 + 10, 0, Math.PI * 2); ctx.fill();
      cover(ctx, cam, cx - d / 2, cy - d / 2, d, d, S.camZoom, S.camPanX, S.camPanY, S.mirror, 'circle');
      if (!cam) placeholder(ctx, 'No camera', cx - d / 2, cy - d / 2, d, d);
    }
    pill(ctx, S.handle, W / 2, ay + ah + 70);
  }
}

// Shared text renderer, used by the clip editor too.
function wrapLines(c, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const t = line ? line + ' ' + word : word;
      if (c.measureText(t).width > maxW && line) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}
function drawCaption(c, text, cy, size, style, accent) {
  if (!text || !text.trim()) return;
  c.save();
  c.font = `900 ${size}px "Arial Black", "Segoe UI Black", "Segoe UI", sans-serif`;
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
  const lines = wrapLines(c, text, W - 160), lh = size * 1.18;
  let y = cy - (lines.length - 1) * lh / 2;
  for (const ln of lines) {
    if (style === 'box') {
      const tw = c.measureText(ln).width + size * 0.8, bh = lh + 6;
      c.fillStyle = accent; c.beginPath(); c.roundRect(W / 2 - tw / 2, y - bh / 2, tw, bh, size * 0.25); c.fill();
      c.fillStyle = '#fff'; c.fillText(ln, W / 2, y + 2);
    } else if (style === 'yellow') {
      c.strokeStyle = '#000'; c.lineWidth = size * 0.2; c.strokeText(ln, W / 2, y);
      c.fillStyle = '#ffe14d'; c.fillText(ln, W / 2, y);
    } else {
      c.strokeStyle = '#000'; c.lineWidth = size * 0.2; c.strokeText(ln, W / 2, y);
      c.fillStyle = '#fff'; c.fillText(ln, W / 2, y);
    }
    y += lh;
  }
  c.restore();
}

// ---------------------------------------------------------------- ticker (worker timers keep running when the tab is in the background)
const ticker = new Worker(URL.createObjectURL(new Blob(
  ['let id=null;onmessage=e=>{clearInterval(id);id=null;if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}'],
  { type: 'text/javascript' })));
let tickNo = 0, lastTickT = performance.now();
ticker.onmessage = () => {
  const t = performance.now(), dt = Math.min(0.5, (t - lastTickT) / 1000); lastTickT = t;
  tickNo++;
  try {
    if (src.test) src.test.draw();
    compose();
    detect(dt);
    autoMix(dt);
    if (rec && rec.running) { encodeFrame(); housekeeping(); }
    if (tickNo % 3 === 0 && !document.hidden) updateHud();
  } catch (e) { console.error(e); }
};
function startTicker() { ticker.postMessage(Math.round(1000 / S.fps)); }

// ---------------------------------------------------------------- recording / encoding
let rec = null;
const toU8 = d => d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
const nowUs = () => (performance.now() - rec.t0) * 1000;

async function pickVideoConfig() {
  const base = { width: W, height: H, bitrate: S.bitrate * 1e6, framerate: S.fps, latencyMode: 'realtime', avc: { format: 'avc' } };
  for (const codec of S.fps > 30 ? ['avc1.64002A', 'avc1.4D002A', 'avc1.42002A'] : ['avc1.640028', 'avc1.4D0028', 'avc1.42E028']) {
    const cfg = { ...base, codec };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (_) {}
  }
  throw new Error('This browser cannot encode H.264 video. Use Chrome or Edge.');
}

async function startRecording() {
  if (rec) return;
  ensureAudio(); await actx.resume();
  let vcfg;
  try { vcfg = await pickVideoConfig(); } catch (e) { toast(e.message); return; }
  rec = { t0: performance.now(), running: true, vRing: [], aRing: [], vMeta: null, aMeta: null, pending: [], lastKey: -1e9,
    frames: 0, dropped: 0, writer: null, aenc: null, audioOffset: null, lastPrune: 0, clipsMade: 0, lastVts: 0 };
  const R = rec;
  if (S.saveSession) {
    if (!dirHandle) toast('Full-session recording needs an output folder — skipping it.');
    else {
      try {
        const fh = await dirHandle.getFileHandle(`session_${stamp()}.mp4`, { create: true });
        R.writer = new MP4.StreamWriter(await fh.createWritable());
        R.sessionName = fh.name;
      } catch (e) { toast('Could not create session file: ' + e.message); }
    }
  }
  R.venc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !R.vMeta) {
        R.vMeta = { width: W, height: H, codec: meta.decoderConfig.codec || vcfg.codec, description: toU8(meta.decoderConfig.description) };
        if (R.writer) R.writer.video = R.vMeta;
      }
      const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
      const s = { data: d, ts: chunk.timestamp, key: chunk.type === 'key' };
      R.vRing.push(s); R.lastVts = s.ts;
      if (R.writer && R.vMeta) R.writer.addVideo(d, s.ts, s.key);
    },
    error: e => { toast('Video encoder error: ' + e.message); stopRecording(); },
  });
  R.venc.configure(vcfg);

  // audio
  R.aTrack = mixDest.stream.getAudioTracks()[0].clone();
  const aReader = new MediaStreamTrackProcessor({ track: R.aTrack }).readable.getReader();
  R.aReader = aReader;
  (async () => {
    for (;;) {
      let r; try { r = await aReader.read(); } catch (_) { break; }
      if (r.done) break;
      const ad = r.value;
      if (!R.running) { ad.close(); break; }
      try {
        if (!R.aenc) await setupAudioEncoder(R, ad);
        if (R.aenc && R.aenc.state === 'configured' && R.aenc.encodeQueueSize < 64) R.aenc.encode(ad);
      } catch (e) { console.warn('audio', e); }
      ad.close();
    }
  })();

  $('#recBtn').classList.add('on'); $('#recBtn').textContent = 'Stop recording';
  $('#stageWrap').classList.add('recording');
  toast(R.writer ? 'Recording — highlights clip automatically, full session saving to ' + R.sessionName : 'Recording — highlights will clip automatically');
}

async function setupAudioEncoder(R, ad) {
  R.audioOffset = nowUs() - ad.timestamp;
  const sr = ad.sampleRate, ch = Math.min(2, ad.numberOfChannels);
  let cfg = null;
  for (const codec of ['mp4a.40.2', 'opus']) {
    const c = { codec, sampleRate: sr, numberOfChannels: ch, bitrate: 160000 };
    try { if ((await AudioEncoder.isConfigSupported(c)).supported) { cfg = c; break; } } catch (_) {}
  }
  if (!cfg) { R.aenc = { state: 'none' }; toast('No audio encoder available — clips will be silent'); return; }
  const kind = cfg.codec === 'opus' ? 'opus' : 'mp4a';
  R.aenc = new AudioEncoder({
    output: (chunk, meta) => {
      if (!R.aMeta) {
        const desc = meta && meta.decoderConfig && meta.decoderConfig.description ? toU8(meta.decoderConfig.description) : null;
        R.aMeta = { codec: kind, sampleRate: sr, channels: ch, description: desc };
        if (R.writer) R.writer.audio = R.aMeta;
      }
      const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
      const s = { data: d, ts: chunk.timestamp + R.audioOffset, dur: chunk.duration };
      R.aRing.push(s);
      if (R.writer && R.vMeta && R.aMeta) R.writer.addAudio(d, s.ts);
    },
    error: e => console.warn('audio encoder', e),
  });
  R.aenc.configure(cfg);
}

function encodeFrame() {
  const R = rec;
  if (R.venc.state !== 'configured') return;
  if (R.venc.encodeQueueSize > 4) { R.dropped++; return; }
  const ts = Math.round(nowUs());
  const key = ts - R.lastKey >= 1e6;
  if (key) R.lastKey = ts;
  const f = new VideoFrame(canvas, { timestamp: ts, alpha: 'discard' });
  R.venc.encode(f, { keyFrame: key });
  f.close();
  R.frames++;
}

function housekeeping() {
  const R = rec, now = nowUs();
  // finalize clips whose post-roll is done (+0.6 s for encoder latency)
  for (const c of R.pending.slice()) {
    if (now > c.endUs + 600000 && R.lastVts >= c.endUs) { R.pending.splice(R.pending.indexOf(c), 1); finalizeClip(R, c); }
  }
  // prune ring buffer roughly once a second, keeping a keyframe at the start
  if (now - R.lastPrune > 1e6) {
    R.lastPrune = now;
    let keepFrom = now - (S.pre + 10) * 1e6;
    for (const c of R.pending) keepFrom = Math.min(keepFrom, c.startUs - 1e6);
    let cut = 0;
    for (let i = 0; i < R.vRing.length; i++) { const s = R.vRing[i]; if (s.ts > keepFrom) break; if (s.key) cut = i; }
    if (cut > 0) {
      R.vRing.splice(0, cut);
      const vStart = R.vRing[0].ts - 500000;
      let ai = 0; while (ai < R.aRing.length && R.aRing[ai].ts < vStart) ai++;
      if (ai) R.aRing.splice(0, ai);
    }
  }
}

// atPerf: optional performance.now() time the moment happened (voice commands arrive a moment late)
function triggerClip(reason, score, atPerf) {
  flashMarker(reason);
  if (!rec || !rec.running) return;
  const R = rec, now = atPerf ? Math.min(nowUs(), (atPerf - R.t0) * 1000) : nowUs();
  const open = R.pending.find(c => now <= c.endUs + 1e6);
  if (open) {
    open.endUs = Math.min(open.startUs + MAX_CLIP_S * 1e6, Math.max(open.endUs, now + S.post * 1e6));
    open.reasons.add(reason); open.hype = Math.max(open.hype, score);
    return;
  }
  R.pending.push({ startUs: Math.max(0, now - S.pre * 1e6), endUs: now + S.post * 1e6, reasons: new Set([reason]), hype: score, created: new Date() });
}

function finalizeClip(R, c) {
  if (!R.vMeta) return;
  const v = R.vRing;
  let i = -1;
  for (let k = 0; k < v.length; k++) { if (v[k].ts > c.startUs) break; if (v[k].key) i = k; }
  if (i < 0) i = v.findIndex(s => s.key);
  if (i < 0) return;
  let j = i; while (j < v.length && v[j].ts < c.endUs) j++;
  const vs = v.slice(i, j);
  if (vs.length < 5) return;
  const base = vs[0].ts, end = Math.min(c.endUs, vs[vs.length - 1].ts + 1e6 / S.fps);
  const as = R.aRing.filter(s => s.ts >= base && s.ts < end);
  const clip = {
    id: Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    name: `clip_${stamp(c.created)}_${[...c.reasons][0].replace(/[^a-z]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}`,
    created: c.created, reasons: [...c.reasons], hype: c.hype,
    video: { samples: vs, ...R.vMeta }, audio: R.aMeta && as.length ? { samples: as, ...R.aMeta } : null,
    baseUs: base, endUs: end, duration: (end - base) / 1e6,
  };
  clip.edits = { trimStart: 0, trimEnd: clip.duration, title: '', caption: '', style: 'outline', titleSize: 84, capSize: 64, titleY: 0.12, capY: 0.7 };
  clip.postText = '';
  clip.blob = MP4.muxToBlob(clip.video, clip.audio, base, end);
  clip.url = URL.createObjectURL(clip.blob);
  R.clipsMade++;
  addClip(clip);
}

async function stopRecording() {
  if (!rec || !rec.running) return;
  const R = rec; R.running = false;
  $('#recBtn').classList.remove('on'); $('#recBtn').textContent = 'Start recording';
  $('#stageWrap').classList.remove('recording');
  try { await R.venc.flush(); } catch (_) {}
  try { R.aReader.cancel(); } catch (_) {}
  R.aTrack.stop();
  try { if (R.aenc && R.aenc.flush) await R.aenc.flush(); } catch (_) {}
  for (const c of R.pending) { c.endUs = Math.min(c.endUs, R.lastVts + 1); finalizeClip(R, c); }
  R.pending = [];
  if (R.writer) {
    toast('Finishing session file…');
    try { await R.writer.finish(R.lastVts + 1e6 / S.fps); toast('Session saved: ' + R.sessionName); }
    catch (e) { toast('Session file failed: ' + e.message); }
  }
  try { R.venc.close(); } catch (_) {}
  try { if (R.aenc && R.aenc.close) R.aenc.close(); } catch (_) {}
  rec = null;
}

// ---------------------------------------------------------------- highlight detection
const det = {
  game: { m: null, d: 3, z: 0, x: -100 }, mic: { m: null, d: 3, z: 0, x: -100 }, discord: { m: null, d: 3, z: 0, x: -100 }, motion: { m: null, d: 0.01, z: 0, x: 0 },
  smooth: 0, hist: new Float32Array(150), hi: 0, warmUntil: performance.now() + 6000, coolUntil: 0, lastTrigger: 0,
};
const motC = new OffscreenCanvas(48, 27), motX = motC.getContext('2d', { willReadFrequently: true });
let prevLum = null;

function track(st, x, floor, dt, tau) {
  if (x < -100) { st.x = x; st.z = 0; return 0; } // digital silence (nothing playing yet): don't learn from it
  if (st.m === null) { st.m = x; st.d = floor; }
  const d = Math.max(st.d, floor);
  const z = (x - st.m) / d;
  // Short spikes barely move the baseline, but a level that stays up for 4 s is the new normal
  // (game audio starting, a louder scene), so adapt quickly instead of reading it as a huge spike.
  st.over = z > 2.5 ? (st.over || 0) + dt : 0;
  const sustained = st.over > 4;
  const xc = sustained ? x : Math.min(x, st.m + 2.5 * d);
  const a = Math.min(1, dt / (sustained ? 1.5 : tau));
  st.m += a * (xc - st.m);
  st.d += a * (Math.abs(xc - st.m) - st.d);
  st.x = x; st.z = z;
  return z;
}
function detect(dt) {
  if (!actx) return;
  const zg = gameNode ? track(det.game, levelDb(gameAn), 3, dt, 15) : 0;
  const zm = micNode ? track(det.mic, levelDb(micAn), 3, dt, 15) : 0;
  const zd = discordNode ? track(det.discord, levelDb(discordAn), 3, dt, 15) : 0;
  let zv = 0;
  if (src.game && tickNo % 2 === 0) {
    motX.drawImage(src.game, 0, 0, 48, 27);
    const px = motX.getImageData(0, 0, 48, 27).data;
    const lum = new Float32Array(48 * 27);
    let diff = 0;
    for (let i = 0; i < lum.length; i++) {
      lum[i] = px[i * 4] * .3 + px[i * 4 + 1] * .59 + px[i * 4 + 2] * .11;
      if (prevLum) diff += Math.abs(lum[i] - prevLum[i]);
    }
    if (prevLum) zv = track(det.motion, diff / lum.length / 255, 0.01, dt * 2, 15);
    prevLum = lum;
  } else zv = det.motion.z;
  const parts = [
    ['game', S.useGame && det.game.x > -50 ? Math.max(0, zg) : 0],
    ['mic', S.useMic && det.mic.x > -48 ? Math.max(0, zm) * 1.1 : 0],
    ['motion', S.useMotion ? Math.max(0, zv) * 0.7 : 0],
    ['discord', S.useDiscord && det.discord.x > -48 ? Math.max(0, zd) * 0.9 : 0],
  ].sort((a, b) => b[1] - a[1]);
  const score = parts[0][1] + 0.5 * parts[1][1];
  det.smooth = det.smooth * 0.5 + score * 0.5;
  det.hist[det.hi++ % det.hist.length] = det.smooth;
  const t = performance.now();
  if (t > det.warmUntil && t > det.coolUntil && det.smooth > threshold()) {
    det.coolUntil = t + 2500;
    triggerClip({ game: 'Loud moment', mic: 'Your reaction', motion: 'Fast action', discord: 'Squad reaction' }[parts[0][0]], det.smooth);
  }
}
const threshold = () => 9 - S.sensitivity * 0.65;

// voice command ("clip that") — on-device Whisper (tiny.en) listening to the app's own, cleaned-up mic.
// The noise gate hands over short bursts of speech; nothing leaves the PC.
const CMD_WORKER = `
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5';
env.allowLocalModels = false;
let asr = null;
self.onmessage = async e => {
  try {
    if (!asr) {
      self.postMessage({ stage: 'loading' });
      asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', { device: 'wasm', dtype: 'q8' });
      self.postMessage({ stage: 'ready' });
    }
    if (e.data.warm) return;
    const r = await asr(e.data.pcm);
    self.postMessage({ text: r.text || '' });
  } catch (err) { self.postMessage({ error: String((err && err.message) || err) }); }
};`;
const voice = { worker: null, busy: false, at: 0, state: 'off', heard: '', log: [], lastCmd: 0, lastText: '' };
// "clip that" plus how a small model mishears it over game noise ("clipped at", "click that", "clip it"…)
const CLIP_CMD = /\b(clip|clipped|clips|clipt|klip|click|flip)\W*(that|it|this|dat|dad|at|that's|dot)\b|\bclip\W*$/i;
function renderVoiceLog() {
  const el = $('#voiceLog'); if (!el) return;
  el.innerHTML = voice.log.map(l => `<div${l.hit ? ' class="hit"' : ''}><span>${l.time}</span> ${esc(l.text)}${l.hit ? ' ✂' : ''}</div>`).join('');
}
function voiceStatus() {
  const el = $('#voiceInfo'); if (!el) return;
  if (!S.voice) { el.textContent = ''; return; }
  const parts = [];
  if (voice.state === 'loading') parts.push('Downloading speech model (one time)…');
  else if (voice.state === 'error') parts.push('Speech model failed to load');
  else if (!micNode) parts.push('Pick your microphone above. “Clip that” listens to it.');
  else parts.push('Listening');
  if (voice.heard) parts.push(`heard: “${voice.heard}”`);
  el.textContent = parts.join(' · ');
}
function setVoice(on) {
  if (voiceTap) voiceTap.port.postMessage({ listen: !!on });
  if (on && !voice.worker) {
    voice.worker = new Worker(URL.createObjectURL(new Blob([CMD_WORKER], { type: 'text/javascript' })), { type: 'module' });
    voice.worker.onmessage = e => {
      const d = e.data;
      if (d.stage) voice.state = d.stage;
      if (d.error) { voice.busy = false; voice.state = 'error'; console.warn('voice', d.error); }
      if (d.text != null) {
        voice.busy = false;
        const t = d.text.trim();
        const hit = CLIP_CMD.test(t);
        if (t && !/^[\[(]/.test(t) && t !== voice.lastText) { // overlapping windows repeat; log each phrase once
          voice.lastText = t;
          voice.heard = t.length > 40 ? t.slice(0, 40) + '…' : t;
          voice.log.unshift({ time: new Date().toLocaleTimeString(), text: voice.heard, hit: hit && performance.now() - voice.lastCmd > 4000 });
          voice.log.length = Math.min(voice.log.length, 8);
          renderVoiceLog();
        }
        if (hit && performance.now() - voice.lastCmd > 4000) { voice.lastCmd = performance.now(); triggerClip('"Clip that"', 99, voice.at); }
      }
      voiceStatus();
    };
    voice.worker.postMessage({ warm: true });
  }
  if (on && micNode && !gateNode) loadMicCleanup();
  voiceStatus();
}
function onVoiceSnippet(pcm48) {
  if (!S.voice || !voice.worker || voice.busy || voice.state !== 'ready') return;
  voice.busy = true;
  voice.at = performance.now() - 1500; // roughly when the command was said (the window is the last 2.5 s)
  const n = Math.floor(pcm48.length / 3), pcm = new Float32Array(n); // 48 kHz → 16 kHz
  for (let i = 0; i < n; i++) pcm[i] = (pcm48[3 * i] + pcm48[3 * i + 1] + pcm48[3 * i + 2]) / 3;
  voice.worker.postMessage({ pcm }, [pcm.buffer]);
}

// ---------------------------------------------------------------- output folder
let dirHandle = null;
const idb = (() => {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open('gcg', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return {
    async get(k) { const db = await open(); return new Promise(res => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); },
    async set(k, v) { const db = await open(); return new Promise(res => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = res; }); },
  };
})();
async function pickFolder() {
  if (!window.showDirectoryPicker) { toast('Folder saving needs Chrome or Edge. Clips stay in this tab — use Download.'); return; }
  try {
    dirHandle = await showDirectoryPicker({ id: 'gameclips', mode: 'readwrite', startIn: 'videos' });
    await idb.set('dir', dirHandle); updateFolderUi();
  } catch (_) {}
}
async function restoreFolder(ask) {
  const h = await idb.get('dir').catch(() => null);
  if (!h) return;
  const p = await h.queryPermission({ mode: 'readwrite' });
  if (p === 'granted') { dirHandle = h; updateFolderUi(); return; }
  if (ask && (await h.requestPermission({ mode: 'readwrite' })) === 'granted') { dirHandle = h; updateFolderUi(); return; }
  $('#folderName').textContent = 'Click to reconnect “' + h.name + '”';
  $('#folderBtn').onclick = () => restoreFolder(true);
}
function updateFolderUi() {
  $('#folderName').textContent = dirHandle ? '📁 ' + dirHandle.name : 'Not set — clips only live in this tab';
  $('#folderBtn').textContent = dirHandle ? 'Change' : 'Choose folder';
  $('#folderBtn').onclick = pickFolder;
}
async function saveFile(name, blob) {
  if (!dirHandle) return false;
  try {
    const fh = await dirHandle.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
    return true;
  } catch (e) { toast('Save failed: ' + e.message); return false; }
}
function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------- clips list
const clips = [];
async function addClip(clip) {
  clips.unshift(clip);
  renderClips();
  clip.saved = await saveFile(clip.name + '.mp4', clip.blob);
  renderClips();
  toast('🎬 New clip: ' + clip.reasons.join(' + ') + (clip.saved ? ' (saved)' : ''));
  if (S.autoSubs && clip.audio) Editor.generateSubs(clip);
}
function renderClips() {
  const list = $('#clips');
  $('#clipCount').textContent = clips.length;
  list.innerHTML = clips.length ? '' : '<p class="empty">Clips appear here automatically while you record. Hit <b>Clip now</b> or say “clip that” to grab one manually.</p>';
  for (const c of clips) {
    const el = document.createElement('div'); el.className = 'clip';
    const stars = '★'.repeat(Math.max(1, Math.min(5, Math.round(c.hype / 2))));
    el.innerHTML = `<video src="${c.editedUrl || c.url}" preload="metadata" muted playsinline></video>
      <div class="meta"><div class="why">${c.reasons.map(esc).join(' + ')}</div>
      <div class="sub">${c.created.toLocaleTimeString()} · ${((c.edits.trimEnd - c.edits.trimStart)).toFixed(1)} s · <span class="stars" title="hype score ${c.hype.toFixed(1)}">${stars}</span>
      ${c.saved ? ' · saved' : ''}${c.editedBlob ? ' · edited' : ''}${c.subsBusy ? ' · subtitling…' : c.subs && c.subs.length ? ' · <b title="has subtitles">CC</b>' : ''}</div>
      <div class="row"><button class="primary" data-a="edit">Edit &amp; post</button><button data-a="dl">Download</button><button data-a="del" title="Remove from list">✕</button></div></div>`;
    const v = el.querySelector('video');
    v.addEventListener('mouseenter', () => v.play().catch(() => {}));
    v.addEventListener('mouseleave', () => { v.pause(); });
    v.addEventListener('click', () => Editor.open(c));
    el.querySelector('[data-a=edit]').onclick = () => Editor.open(c);
    el.querySelector('[data-a=dl]').onclick = () => download(c.editedBlob || c.blob, (c.editedBlob ? c.name + '_edit' : c.name) + '.mp4');
    el.querySelector('[data-a=del]').onclick = () => {
      if (!confirm('Remove this clip from the list?' + (c.saved ? ' (The saved file stays in your folder.)' : ' It was not saved to a folder, so it will be gone.'))) return;
      clips.splice(clips.indexOf(c), 1); URL.revokeObjectURL(c.url); if (c.editedUrl) URL.revokeObjectURL(c.editedUrl); renderClips();
    };
    list.appendChild(el);
  }
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------- HUD
const spark = $('#spark'), sx = spark.getContext('2d');
function updateHud() {
  const th = threshold();
  for (const k of ['game', 'mic', 'discord', 'motion']) {
    const st = det[k], bar = $('#m_' + k);
    const z = Math.max(0, st.z);
    bar.style.width = Math.min(100, z / (th * 1.3) * 100) + '%';
    bar.parentElement.title = k === 'motion' ? `motion ${(st.x * 100).toFixed(1)}%` : `${st.x.toFixed(0)} dB`;
  }
  const w = spark.width, h = spark.height, n = det.hist.length, max = th * 1.6;
  sx.clearRect(0, 0, w, h);
  sx.strokeStyle = 'rgba(255,255,255,.25)'; sx.setLineDash([4, 4]); sx.beginPath();
  sx.moveTo(0, h - th / max * h); sx.lineTo(w, h - th / max * h); sx.stroke(); sx.setLineDash([]);
  sx.strokeStyle = S.accent; sx.lineWidth = 2; sx.beginPath();
  for (let i = 0; i < n; i++) {
    const v = det.hist[(det.hi + i) % n], y = h - Math.min(1, v / max) * h;
    i ? sx.lineTo(i / (n - 1) * w, y) : sx.moveTo(0, y);
  }
  sx.stroke();
  if (rec && rec.running) {
    const s = (performance.now() - rec.t0) / 1000;
    $('#recTime').textContent = `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    $('#recInfo').textContent = `${rec.pending.length ? '✂ clipping… · ' : ''}${rec.clipsMade} clips${rec.dropped ? ' · ' + rec.dropped + ' dropped frames' : ''}${rec.writer ? ' · session ' + (rec.writer.bytes / 1e6).toFixed(0) + ' MB' : ''}`;
  } else { $('#recTime').textContent = ''; $('#recInfo').textContent = ''; }
  $('#gateInfo').textContent = micNode && gateNode && S.gate > 0
    ? (gateState.open ? '🟢 open' : '⚪ closed') + ` · noise ${gateState.floor.toFixed(0)} dB` : '';
  if (limiter) {
    // real levels of what goes into the recording (peak dBFS, with a short hold)
    for (const k of ['game', 'mic', 'discord', 'master']) {
      const live = k === 'master' || { game: gameNode, mic: micNode, discord: discordNode }[k];
      const db = live ? Math.max(-60, peakDb(postAn[k])) : -60;
      levelHold[k] = Math.max(db, (levelHold[k] ?? -60) - 2);
      const v = levelHold[k], bar = $('#lv_' + k);
      bar.style.width = ((v + 60) / 60 * 100) + '%';
      bar.style.background = v > -3 ? '#ff4d4d' : v > -12 ? '#ffc23d' : '#3ddc97';
      $('#lvt_' + k).textContent = live ? (v <= -59.5 ? '—' : v.toFixed(0) + ' dB') : 'off';
    }
    const f = db => (db >= 0 ? '+' : '−') + Math.abs(db).toFixed(1) + ' dB';
    const parts = [];
    if (gameNode) parts.push('Game ' + f(AUTOMIX.game.db - (AUTOMIX.talking ? S.duck : 0)));
    if (micNode) parts.push('Mic ' + f(AUTOMIX.mic.db));
    if (discordNode) parts.push('Discord ' + f(AUTOMIX.discord.db));
    const red = limiter.reduction;
    $('#mixInfo').textContent = !S.autoMix ? 'Off (limiter still on)' : parts.length
      ? parts.join(' · ') + (AUTOMIX.talking && S.duck ? ' · 🗣 ducking' : '') + (red < -1 ? ` · limiting ${red.toFixed(0)} dB` : '')
      : 'Waiting for audio sources';
  }
  const warm = performance.now() < det.warmUntil;
  $('#detState').textContent = warm ? 'Learning baseline…' : (rec ? 'Watching for highlights' : 'Live meter (not recording)');
}
function flashMarker(reason) {
  const m = $('#marker'); m.textContent = (rec && rec.running ? '✂ ' : 'would clip: ') + reason;
  m.classList.remove('show'); void m.offsetWidth; m.classList.add('show');
}
let toastT = 0;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 4500);
}

// ---------------------------------------------------------------- boot
function boot() {
  bindSettings();
  $('#safe').style.display = S.safeZone ? '' : 'none';
  $('#shareBtn').onclick = shareGame;
  $('#testBtn').onclick = useTestPattern;
  $('#stopGameBtn').onclick = stopGame;
  $('#micSel').onchange = e => { localStorage.setItem('gcg.mic', e.target.value); setMic(e.target.value); };
  $('#camSel').onchange = e => { localStorage.setItem('gcg.cam', e.target.value); setCamera(e.target.value); };
  $('#devBtn').onclick = async () => { await fillDevices(true); setMic($('#micSel').value); setCamera($('#camSel').value); };
  discordAudio = new AppAudio('discord', $('#discordStatus'), () => { $('#discordBtn').textContent = S.discordOn ? 'Disconnect' : 'Connect'; });
  gameAppAudio = new AppAudio('game', $('#gameAudioStatus'));
  $('#discordBtn').onclick = () => {
    ensureAudio(); actx.resume();
    if (discordAudio.want) { discordAudio.disconnect(); S.discordOn = false; $('#discordBtn').textContent = 'Connect'; }
    else { S.discordApp = $('#discordApp').value || 'Discord.exe'; S.discordOn = true; discordAudio.connect(S.discordApp); $('#discordBtn').textContent = 'Disconnect'; }
    saveSettings();
  };
  $('#discordApp').onchange = () => { S.discordApp = $('#discordApp').value; saveSettings(); if (discordAudio.want) discordAudio.connect(S.discordApp); };
  $('#gameAudioSel').onchange = e => { ensureAudio(); actx.resume(); setGameAudioSource(e.target.value); };
  for (const b of $$('.appRefresh')) b.onclick = e => { e.preventDefault(); refreshAppLists(true); };
  document.addEventListener('pointerdown', () => { if (actx && actx.state !== 'running') actx.resume(); });
  $('#recBtn').onclick = () => rec ? stopRecording() : startRecording();
  $('#clipBtn').onclick = () => triggerClip('Manual', 10);
  $('#resetBtn').onclick = () => { if (confirm('Reset all layout and detection settings?')) { localStorage.removeItem('gcg.settings'); location.reload(); } };
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea, select') || Editor.isOpen()) return;
    if (e.key === 'c' || e.key === 'C') triggerClip('Manual', 10);
    if (e.key === 'r' || e.key === 'R') rec ? stopRecording() : startRecording();
  });
  window.addEventListener('beforeunload', e => {
    if (rec || clips.some(c => !c.saved)) { e.preventDefault(); e.returnValue = ''; }
  });
  updateFolderUi(); restoreFolder(false);
  fillDevices(false).then(() => {
    // re-open last devices only if permission was already granted (labels visible)
    if ($('#micSel').value) setMic($('#micSel').value);
    if ($('#camSel').value) setCamera($('#camSel').value);
  });
  refreshAppLists(false).then(() => {
    if (S.discordOn) { discordAudio.connect(S.discordApp || 'Discord.exe'); $('#discordBtn').textContent = 'Disconnect'; }
    if (S.gameApp) setGameAudioSource(S.gameApp);
  });
  if (S.voice) setVoice(true);
  if (!window.VideoEncoder || !window.MediaStreamTrackProcessor) $('#unsupported').style.display = '';
  startTicker();
  renderClips();
}
boot();
