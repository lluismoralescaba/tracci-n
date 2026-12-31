'use strict';
/* Tracción · PWA para dinamómetro WH-C06 (Weiheng) por Web Bluetooth.
   Lectura del peso: datos de fabricante (companyIdentifier 0x0100) en los anuncios BLE,
   bytes 10-11 big-endian en centésimas de kg (protocolo documentado por Grip Connect, BSD-2-Clause). */

const $ = (id) => document.getElementById(id);
const MANUFACTURER_ID = 0x0100;
const WEIGHT_OFFSET = 10;
const LIVE_WINDOW_MS = 30000;
const NO_SIGNAL_MS = 6000;

// ---------- Estado ----------
const S = {
  settings: loadJSON('traccion.settings', {
    bodyWeight: null, fmaxI: null, fmaxD: null, fmaxDate: null, fmaxGrip: '',
    sound: true, vibrate: true, sim: false,
  }),
  templates: loadJSON('traccion.templates', []),
  source: 'none',          // none | ble | sim
  device: null, abort: null,
  tare: 0, current: 0, peak: 0,
  live: [],                // [t, kg]
  rateStamps: [],
  lastSampleAt: 0,
  listeners: new Set(),
  runner: null,            // runner activo (test o sesión)
  audio: null, wakeLock: null,
  simTimer: null, simSlider: 0,
  lastResult: null,        // registro mostrado en un resumen
  histOpen: null,
};

function loadJSON(k, def) { try { const v = JSON.parse(localStorage.getItem(k)); return v ? Object.assign(Array.isArray(def) ? [] : {}, def, v) : def; } catch { return def; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
const fmt = (n, d = 1) => (n == null || isNaN(n)) ? '—' : Number(n).toFixed(d);
const pad2 = (n) => String(n).padStart(2, '0');
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60); };
const handName = (h) => h === 'I' ? 'Mano izquierda' : h === 'D' ? 'Mano derecha' : 'Dos manos';
const handShort = (h) => h === 'I' ? 'I' : h === 'D' ? 'D' : '2M';
function toast(msg, ms = 2600) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms); }
function dateStr(ts) { const d = new Date(ts); return d.toLocaleDateString('es-ES') + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }

// ---------- Entrada de muestras ----------
function onRaw(kg) {
  const t = performance.now();
  const v = kg - S.tare;
  S.current = v;
  S.lastSampleAt = t;
  S.live.push([t, v]);
  while (S.live.length && t - S.live[0][0] > LIVE_WINDOW_MS) S.live.shift();
  if (v > S.peak) S.peak = v;
  S.rateStamps.push(t);
  while (S.rateStamps.length && t - S.rateStamps[0] > 2000) S.rateStamps.shift();
  S.listeners.forEach((fn) => fn(t, v));
}

// ---------- Bluetooth ----------
async function connectBle() {
  if (!navigator.bluetooth) throw new Error('Este navegador no tiene Web Bluetooth. Usa Chrome en Android.');
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ manufacturerData: [{ companyIdentifier: MANUFACTURER_ID }] }, { namePrefix: 'IF_B' }],
    optionalManufacturerData: [MANUFACTURER_ID],
  });
  if (typeof device.watchAdvertisements !== 'function') {
    throw new Error('Falta activar chrome://flags/#enable-experimental-web-platform-features (ver Ajustes).');
  }
  device.addEventListener('advertisementreceived', (ev) => {
    const d = ev.manufacturerData && ev.manufacturerData.get(MANUFACTURER_ID);
    if (d && d.byteLength >= WEIGHT_OFFSET + 2) {
      const w = ((d.getUint8(WEIGHT_OFFSET) << 8) | d.getUint8(WEIGHT_OFFSET + 1)) / 100;
      onRaw(w);
    }
  });
  S.abort = new AbortController();
  await device.watchAdvertisements({ signal: S.abort.signal });
  S.device = device;
  S.source = 'ble';
  S.lastSampleAt = performance.now();
  updateConnUI();
}
function disconnect() {
  try { S.abort && S.abort.abort(); } catch {}
  S.abort = null; S.device = null;
  if (S.source === 'ble') S.source = 'none';
  updateConnUI();
}

// ---------- Simulador ----------
function startSim() {
  stopSim();
  S.source = 'sim';
  S.simFmax = { I: 42 + Math.random() * 4, D: 44 + Math.random() * 4, B: 80 };
  S.simTimer = setInterval(() => {
    let base = S.simSlider;
    const r = S.runner;
    if ($('simAuto').checked && r && r.phase) {
      const ph = r.phase;
      if (ph.type === 'work') {
        const target = r.targetFor ? r.targetFor(ph.hand) : 0;
        const into = (performance.now() - r.phaseStart) / 1000;
        const ramp = Math.min(1, into / 0.6);
        if (r.kind === 'test') base = S.simFmax[ph.hand] * ramp * (0.97 + Math.random() * 0.03);
        else {
          const fatigue = 1 - 0.006 * (ph.rep || 0);
          base = (target || 15) * ramp * fatigue * (0.96 + Math.random() * 0.08);
        }
      } else base = 0.3 * Math.random();
    } else base = base + (base > 0 ? (Math.random() - 0.5) * 0.4 : 0);
    onRaw(Math.max(0, base));
  }, 120); // ~8 Hz, parecido a la báscula
  updateConnUI();
}
function stopSim() { if (S.simTimer) clearInterval(S.simTimer); S.simTimer = null; if (S.source === 'sim') S.source = 'none'; updateConnUI(); }

function updateConnUI() {
  const b = $('btnConnect'), st = $('statusBar');
  if (S.source === 'ble') { b.textContent = 'Desconectar'; b.classList.add('on'); }
  else if (S.source === 'sim') { b.textContent = 'Simulador'; b.classList.add('on'); }
  else { b.textContent = 'Conectar báscula'; b.classList.remove('on'); st.className = 'status off'; st.textContent = 'Sin conectar'; }
}
setInterval(() => {
  const st = $('statusBar');
  if (S.source === 'none') return;
  const ago = performance.now() - S.lastSampleAt;
  const rate = S.rateStamps.length / 2;
  $('liveRate').textContent = fmt(rate, 1);
  if (S.source === 'sim') { st.className = 'status on'; st.textContent = 'Modo simulador'; return; }
  if (ago > NO_SIGNAL_MS) { st.className = 'status err'; st.textContent = 'Sin señal desde hace ' + Math.round(ago / 1000) + ' s (¿báscula apagada o sin batería?)'; }
  else { st.className = 'status on'; st.textContent = 'Báscula conectada · ' + fmt(rate, 1) + ' muestras/s'; }
}, 500);

$('btnConnect').onclick = async () => {
  ensureAudio();
  if (S.source === 'ble') { disconnect(); return; }
  if (S.source === 'sim') { toast('Desactiva el simulador en Ajustes'); return; }
  try { $('statusBar').textContent = 'Buscando báscula…'; await connectBle(); toast('Báscula conectada'); }
  catch (e) {
    if (e && e.name === 'NotFoundError') { updateConnUI(); return; } // el usuario canceló
    $('statusBar').className = 'status err'; $('statusBar').textContent = e.message || String(e);
  }
};

// ---------- Sonido, vibración, pantalla ----------
function ensureAudio() { if (!S.audio) { try { S.audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } if (S.audio && S.audio.state === 'suspended') S.audio.resume(); }
function beep(freq = 880, ms = 120, vol = 0.25) {
  if (!S.settings.sound || !S.audio) return;
  const o = S.audio.createOscillator(), g = S.audio.createGain();
  o.frequency.value = freq; o.type = 'sine'; g.gain.value = vol;
  o.connect(g); g.connect(S.audio.destination);
  const t0 = S.audio.currentTime; o.start(t0); g.gain.setTargetAtTime(0, t0 + ms / 1000 * 0.8, 0.02); o.stop(t0 + ms / 1000 + 0.05);
}
function vib(p) { if (S.settings.vibrate && navigator.vibrate) navigator.vibrate(p); }
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) { S.wakeLock = await navigator.wakeLock.request('screen'); }
    else if (!on && S.wakeLock) { await S.wakeLock.release(); S.wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.runner && !S.wakeLock) keepAwake(true); });

// ---------- Gráficas ----------
function drawChart(cv, series, o = {}) {
  const dpr = window.devicePixelRatio || 1;
  if (!cv.dataset.h) cv.dataset.h = cv.getAttribute('height');
  const W = cv.clientWidth || 300, H = parseInt(cv.dataset.h, 10);
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + 'px'; }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  const padL = 30, padB = 16, padT = 8, padR = 6;
  const tEnd = o.tEnd != null ? o.tEnd : (series.length ? series[series.length - 1][0] : 0);
  const tStart = o.tStart != null ? o.tStart : tEnd - (o.windowMs || 15000);
  let yMax = Math.max(5, o.yMin || 0);
  for (const p of series) if (p[0] >= tStart && p[1] > yMax) yMax = p[1];
  if (o.target) yMax = Math.max(yMax, o.target * (1 + (o.band || 0.1)) * 1.25);
  yMax = Math.ceil(yMax / 5) * 5;
  const x = (t) => padL + (t - tStart) / (tEnd - tStart || 1) * (W - padL - padR);
  const y = (v) => H - padB - (v / yMax) * (H - padB - padT);
  // rejilla
  c.strokeStyle = '#2a323c'; c.fillStyle = '#7d8996'; c.font = '10px system-ui'; c.lineWidth = 1;
  const step = yMax <= 20 ? 5 : yMax <= 60 ? 10 : 20;
  for (let v = 0; v <= yMax; v += step) { c.beginPath(); c.moveTo(padL, y(v)); c.lineTo(W - padR, y(v)); c.stroke(); c.fillText(v, 4, y(v) + 3); }
  // zonas de fase (historial)
  if (o.phases) for (const ph of o.phases) {
    if (ph.type !== 'work') continue;
    const a = Math.max(tStart, ph.start), b = Math.min(tEnd, ph.end);
    if (b <= a) continue;
    c.fillStyle = ph.hand === 'D' ? 'rgba(79,179,255,0.10)' : 'rgba(62,207,142,0.10)';
    c.fillRect(x(a), padT, x(b) - x(a), H - padB - padT);
  }
  // franja objetivo
  if (o.target) {
    const band = o.band || 0.1;
    c.fillStyle = 'rgba(62,207,142,0.16)';
    c.fillRect(padL, y(o.target * (1 + band)), W - padL - padR, y(o.target * (1 - band)) - y(o.target * (1 + band)));
    c.strokeStyle = 'rgba(62,207,142,0.7)'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(padL, y(o.target)); c.lineTo(W - padR, y(o.target)); c.stroke(); c.setLineDash([]);
  }
  // serie
  c.strokeStyle = o.color || '#4fb3ff'; c.lineWidth = 2; c.beginPath();
  let started = false;
  for (const p of series) { if (p[0] < tStart) continue; const X = x(p[0]), Y = y(Math.max(0, p[1])); if (!started) { c.moveTo(X, Y); started = true; } else c.lineTo(X, Y); }
  c.stroke();
  if (o.xLabel) { c.fillStyle = '#7d8996'; c.fillText(o.xLabel, W - padR - c.measureText(o.xLabel).width, H - 3); }
}

// bucle de pantalla
function frame() {
  const active = document.querySelector('.tab.active').id;
  if (active === 'tab-live') {
    const v = S.current; $('liveKg').textContent = fmt(v); $('livePeak').textContent = fmt(S.peak);
    drawChart($('liveChart'), S.live, { windowMs: 15000, tEnd: performance.now() });
  }
  if (S.runner) S.runner.render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

$('btnTare').onclick = () => { S.tare += S.current; S.peak = 0; toast('Tara aplicada'); };
$('btnResetPeak').onclick = () => { S.peak = 0; };

// ---------- Pestañas ----------
document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
  if (S.runner && b.dataset.tab !== S.runner.tab) { toast('Hay un ejercicio en marcha'); return; }
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'history') renderHistory();
  if (b.dataset.tab === 'session') renderTargets();
  if (b.dataset.tab === 'test') renderFmaxCurrent();
});

// ---------- Motor de fases genérico ----------
function makeRunner({ kind, tab, phases, targetFor, onRender, onFinish }) {
  const r = {
    kind, tab, phases, targetFor, idx: -1, phase: null, phaseStart: 0, t0: performance.now(),
    paused: false, pauseAt: 0, samples: [], phaseLog: [], lastBeepSec: null, done: false,
  };
  r.listener = (t, v) => { if (!r.paused && r.phase) r.samples.push([t - r.t0, v, r.idx]); };
  S.listeners.add(r.listener);
  r.next = () => {
    const now = performance.now();
    if (r.phase) { const last = r.phaseLog[r.phaseLog.length - 1]; if (last) last.end = now - r.t0; }
    r.idx++;
    if (r.idx >= r.phases.length) { r.finish(); return; }
    r.phase = r.phases[r.idx]; r.phaseStart = now; r.lastBeepSec = null;
    r.phaseLog.push(Object.assign({}, r.phase, { idx: r.idx, start: now - r.t0, end: null }));
    if (r.phase.type === 'work') { beep(1046, 280); vib(250); }
    else if (r.phase.type === 'rest' || r.phase.type === 'setrest') { beep(523, 160); vib(80); }
    if (r.onPhase) r.onPhase(r.phase);
  };
  r.remaining = () => {
    if (!r.phase) return 0;
    const now = r.paused ? r.pauseAt : performance.now();
    return r.phase.dur * 1000 - (now - r.phaseStart);
  };
  r.tick = () => {
    if (r.done || r.paused || !r.phase) return;
    const rem = r.remaining();
    const sec = Math.ceil(rem / 1000);
    const nextIsWork = r.phases[r.idx + 1] && r.phases[r.idx + 1].type === 'work';
    if (r.phase.type !== 'work' && nextIsWork && sec <= 3 && sec >= 1 && sec !== r.lastBeepSec) { r.lastBeepSec = sec; beep(784, 90, 0.18); }
    if (rem <= 0) r.next();
  };
  r.timer = setInterval(r.tick, 50);
  r.pause = () => { if (r.paused) { r.phaseStart += performance.now() - r.pauseAt; r.paused = false; } else { r.paused = true; r.pauseAt = performance.now(); } };
  r.skip = () => { if (r.phase && r.phase.type !== 'work') r.next(); };
  r.finish = () => {
    if (r.done) return; r.done = true;
    const now = performance.now();
    const last = r.phaseLog[r.phaseLog.length - 1]; if (last && last.end == null) last.end = now - r.t0;
    clearInterval(r.timer); S.listeners.delete(r.listener); S.runner = null; keepAwake(false);
    beep(659, 150); setTimeout(() => beep(880, 220), 180); vib([100, 60, 100]);
    onFinish(r);
  };
  r.render = () => onRender(r);
  S.runner = r; keepAwake(true);
  r.next();
  return r;
}

function phaseLabel(p) { return p.type === 'work' ? (p.label || '¡TIRA!') : p.type === 'prep' ? 'PREPÁRATE' : p.type === 'setrest' ? 'CAMBIO / PAUSA' : 'DESCANSA'; }

// ---------- TEST FMAX ----------
function renderFmaxCurrent() {
  const s = S.settings;
  $('fmaxCurrent').innerHTML = (s.fmaxI || s.fmaxD)
    ? `<b>Fmax actual</b><br>Izquierda: ${fmt(s.fmaxI)} kg · Derecha: ${fmt(s.fmaxD)} kg${s.bodyWeight ? `<br>% peso corporal: I ${fmt(s.fmaxI / s.bodyWeight * 100, 0)} % · D ${fmt(s.fmaxD / s.bodyWeight * 100, 0)} %` : ''}<br><span class="muted">${s.fmaxDate ? 'Medida el ' + dateStr(s.fmaxDate) : ''}${s.fmaxGrip ? ' · ' + s.fmaxGrip : ''}</span>`
    : 'Aún no hay Fmax guardada. Haz el test para calcular las cargas objetivo de las sesiones.';
}
$('btnTestStart').onclick = () => {
  ensureAudio();
  if (S.source === 'none') { toast('Conecta la báscula (o activa el simulador en Ajustes)'); return; }
  const hands = $('testHands').value === 'ID' ? ['I', 'D'] : [$('testHands').value];
  const n = +$('testAttempts').value || 3, pull = +$('testPull').value || 5, rest = +$('testRest').value || 60;
  const phases = [{ type: 'prep', dur: 8, hand: hands[0] }];
  let k = 0; const total = n * hands.length;
  for (let a = 1; a <= n; a++) for (const h of hands) {
    k++;
    phases.push({ type: 'work', dur: pull, hand: h, attempt: a, label: '¡TIRA FUERTE!' });
    if (k < total) phases.push({ type: 'rest', dur: rest, hand: hands[(hands.indexOf(h) + 1) % hands.length] });
  }
  $('testSetup').classList.add('hidden'); $('testRun').classList.remove('hidden'); $('testResult').classList.add('hidden');
  const grip = $('testGrip').value.trim();
  makeRunner({
    kind: 'test', tab: 'test', phases,
    onRender: (r) => {
      const p = r.phase; if (!p) return;
      $('testHand').textContent = (p.type === 'work' ? handName(p.hand) + ' · intento ' + p.attempt : 'Siguiente: ' + handName(p.hand));
      const ph = $('testPhase'); ph.textContent = phaseLabel(p); ph.className = 'phase ' + p.type;
      $('testCount').textContent = Math.max(0, Math.ceil(r.remaining() / 1000));
      $('testKg').textContent = fmt(S.current);
      const peak = r.samples.filter((s) => s[2] === r.idx).reduce((m, s) => Math.max(m, s[1]), 0);
      $('testAttemptPeak').textContent = p.type === 'work' ? fmt(peak) : '—';
      const now = performance.now() - r.t0;
      drawChart($('testChart'), r.samples, { windowMs: 12000, tEnd: now });
    },
    onFinish: (r) => finishTest(r, grip, pull),
  });
};
$('btnTestSkip').onclick = () => S.runner && S.runner.skip();
$('btnTestStop').onclick = () => { if (S.runner && confirm('¿Terminar el test?')) S.runner.finish(); };

function bestWindowMean(samples, ms) {
  let best = 0, j = 0, sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i][1];
    while (samples[i][0] - samples[j][0] > ms) { sum -= samples[j][1]; j++; }
    if (samples[i][0] - samples[j][0] >= ms * 0.6) best = Math.max(best, sum / (i - j + 1));
  }
  return best;
}
function analyzeTest(rec) {
  const attempts = [];
  for (const ph of rec.phases) {
    if (ph.type !== 'work') continue;
    const ss = rec.samples.filter((s) => s[2] === ph.idx);
    attempts.push({ hand: ph.hand, attempt: ph.attempt, peak: ss.reduce((m, s) => Math.max(m, s[1]), 0), mean1s: bestWindowMean(ss, 1000) });
  }
  const best = {};
  for (const a of attempts) if (!best[a.hand] || a.peak > best[a.hand].peak) best[a.hand] = a;
  return { attempts, best };
}
async function finishTest(r, grip, pull) {
  const rec = { type: 'test', date: Date.now(), grip, pull, samples: r.samples, phases: r.phaseLog, bodyWeight: S.settings.bodyWeight };
  rec.analysis = analyzeTest(rec);
  rec.id = await dbPut(rec);
  S.lastResult = rec;
  $('testRun').classList.add('hidden'); $('testResult').classList.remove('hidden');
  $('testResultBody').innerHTML = testHtml(rec);
}
function testHtml(rec) {
  const a = rec.analysis, bw = rec.bodyWeight;
  let h = `<div class="muted small">${dateStr(rec.date)}${rec.grip ? ' · ' + rec.grip : ''}</div><table><tr><th>Mano</th><th>Intento</th><th>Pico</th><th>Mejor 1 s</th></tr>`;
  for (const t of a.attempts) h += `<tr><td>${handShort(t.hand)}</td><td>${t.attempt}</td><td>${fmt(t.peak)}</td><td>${fmt(t.mean1s)}</td></tr>`;
  h += '</table><p>';
  for (const k of Object.keys(a.best)) h += `<b>Fmax ${handName(k).toLowerCase()}: ${fmt(a.best[k].peak)} kg</b>${bw ? ` (${fmt(a.best[k].peak / bw * 100, 0)} % PC)` : ''}<br>`;
  if (a.best.I && a.best.D) { const asym = (a.best.D.peak - a.best.I.peak) / Math.max(a.best.I.peak, a.best.D.peak) * 100; h += `Asimetría D−I: ${fmt(asym, 0)} %`; }
  return h + '</p>';
}
function testText(rec) {
  const a = rec.analysis, bw = rec.bodyWeight;
  let t = `Test Fmax · ${dateStr(rec.date)}${rec.grip ? ' · ' + rec.grip : ''} · tirón ${rec.pull} s\n`;
  for (const x of a.attempts) t += `${handShort(x.hand)} intento ${x.attempt}: pico ${fmt(x.peak)} kg · mejor 1 s ${fmt(x.mean1s)} kg\n`;
  for (const k of Object.keys(a.best)) t += `Fmax ${handShort(k)}: ${fmt(a.best[k].peak)} kg${bw ? ` (${fmt(a.best[k].peak / bw * 100, 0)} % PC)` : ''}\n`;
  if (a.best.I && a.best.D) t += `Asimetría D−I: ${fmt((a.best.D.peak - a.best.I.peak) / Math.max(a.best.I.peak, a.best.D.peak) * 100, 0)} %\n`;
  return t;
}
$('btnTestSave').onclick = () => {
  const b = S.lastResult && S.lastResult.analysis.best; if (!b) return;
  if (b.I) S.settings.fmaxI = +b.I.peak.toFixed(1);
  if (b.D) S.settings.fmaxD = +b.D.peak.toFixed(1);
  S.settings.fmaxDate = S.lastResult.date; S.settings.fmaxGrip = S.lastResult.grip;
  saveJSON('traccion.settings', S.settings); fillSettings(); toast('Fmax guardada');
};
$('btnTestCopy').onclick = () => copyText(testText(S.lastResult));
$('btnTestAgain').onclick = () => { $('testResult').classList.add('hidden'); $('testSetup').classList.remove('hidden'); renderFmaxCurrent(); };

// ---------- SESIÓN ----------
const BUILTIN = [
  { name: 'Aeróbico 7"/3" · 35 % · alternando', work: 7, rest: 3, reps: 24, sets: 4, setRest: 20, pct: 35, hands: 'ALT_I', band: 10 },
  { name: 'Aeróbico largo 7"/3" · 30 % · alternando', work: 7, rest: 3, reps: 30, sets: 4, setRest: 20, pct: 30, hands: 'ALT_I', band: 10 },
  { name: 'Máximas 10" · 85 % · alternando', work: 10, rest: 0, reps: 1, sets: 8, setRest: 90, pct: 85, hands: 'ALT_I', band: 7 },
  { name: 'Repeaters 7"/3" · 2 manos · 60 %', work: 7, rest: 3, reps: 6, sets: 4, setRest: 180, pct: 60, hands: 'B', band: 10 },
];
function allTemplates() { return BUILTIN.concat(S.templates); }
function fillPresets(selectName) {
  const sel = $('sessPreset'); sel.innerHTML = '';
  allTemplates().forEach((t, i) => { const o = document.createElement('option'); o.value = i; o.textContent = t.name; sel.appendChild(o); });
  if (selectName) { const i = allTemplates().findIndex((t) => t.name === selectName); if (i >= 0) sel.value = i; }
}
function applyPreset(t) { $('sWork').value = t.work; $('sRest').value = t.rest; $('sReps').value = t.reps; $('sSets').value = t.sets; $('sSetRest').value = t.setRest; $('sPct').value = t.pct; $('sHands').value = t.hands; $('sBand').value = t.band; renderTargets(); }
$('sessPreset').onchange = () => applyPreset(allTemplates()[+$('sessPreset').value]);
['sPct', 'sHands', 'sBothFmax', 'sBand'].forEach((id) => $(id).addEventListener('input', renderTargets));
function readCfg() {
  return { work: +$('sWork').value, rest: +$('sRest').value, reps: +$('sReps').value, sets: +$('sSets').value, setRest: +$('sSetRest').value, pct: +$('sPct').value, hands: $('sHands').value, band: +$('sBand').value, prep: +$('sPrep').value || 10, bothFmax: +$('sBothFmax').value || null, grip: $('sGrip').value.trim() };
}
function fmaxFor(h, cfg) {
  const s = S.settings;
  if (h === 'I') return s.fmaxI; if (h === 'D') return s.fmaxD;
  return cfg.bothFmax || ((s.fmaxI && s.fmaxD) ? s.fmaxI + s.fmaxD : null);
}
function targetKg(h, cfg) { const f = fmaxFor(h, cfg); return (f && cfg.pct) ? f * cfg.pct / 100 : null; }
function handForSet(cfg, set) { // set empieza en 1
  if (cfg.hands === 'ALT_I') return set % 2 ? 'I' : 'D';
  if (cfg.hands === 'ALT_D') return set % 2 ? 'D' : 'I';
  return cfg.hands;
}
function renderTargets() {
  const cfg = readCfg(); const hs = new Set(); for (let s = 1; s <= Math.min(cfg.sets, 2); s++) hs.add(handForSet(cfg, s));
  let h = '<b>Cargas objetivo</b><br>';
  for (const x of hs) { const t = targetKg(x, cfg); h += `${handName(x)}: ${t ? fmt(t) + ' kg (' + cfg.pct + ' % de ' + fmt(fmaxFor(x, cfg)) + ')' : 'sin Fmax → sin objetivo'}<br>`; }
  const dur = cfg.prep + cfg.sets * (cfg.reps * cfg.work + (cfg.reps - 1) * cfg.rest) + (cfg.sets - 1) * cfg.setRest;
  h += `<span class="muted">Duración total ≈ ${mmss(dur * 1000)}</span>`;
  $('sessTargets').innerHTML = h;
}
$('btnSaveTpl').onclick = () => {
  const name = prompt('Nombre de la plantilla'); if (!name) return;
  const c = readCfg(); const t = { name, work: c.work, rest: c.rest, reps: c.reps, sets: c.sets, setRest: c.setRest, pct: c.pct, hands: c.hands, band: c.band };
  S.templates = S.templates.filter((x) => x.name !== name).concat([t]); saveJSON('traccion.templates', S.templates); fillPresets(name); toast('Plantilla guardada');
};
function buildSessionPhases(cfg) {
  const ph = [{ type: 'prep', dur: cfg.prep, hand: handForSet(cfg, 1), set: 1, rep: 0 }];
  for (let s = 1; s <= cfg.sets; s++) {
    const hand = handForSet(cfg, s);
    for (let r = 1; r <= cfg.reps; r++) {
      ph.push({ type: 'work', dur: cfg.work, hand, set: s, rep: r });
      const lastRep = r === cfg.reps, lastSet = s === cfg.sets;
      if (!lastRep && cfg.rest > 0) ph.push({ type: 'rest', dur: cfg.rest, hand, set: s, rep: r });
      if (lastRep && !lastSet) {
        if (cfg.setRest > 0) ph.push({ type: 'setrest', dur: cfg.setRest, hand: handForSet(cfg, s + 1), set: s + 1, rep: 0 });
        else if (cfg.rest > 0) ph.push({ type: 'rest', dur: cfg.rest, hand: handForSet(cfg, s + 1), set: s + 1, rep: 0 });
      }
    }
  }
  return ph;
}
$('btnSessStart').onclick = () => {
  ensureAudio();
  if (S.source === 'none') { toast('Conecta la báscula (o activa el simulador en Ajustes)'); return; }
  const cfg = readCfg();
  if (!(cfg.work > 0 && cfg.reps > 0 && cfg.sets > 0)) { toast('Revisa la configuración'); return; }
  cfg.targets = { I: targetKg('I', cfg), D: targetKg('D', cfg), B: targetKg('B', cfg) };
  cfg.fmax = { I: S.settings.fmaxI, D: S.settings.fmaxD, B: fmaxFor('B', cfg) };
  const tpl = allTemplates()[+$('sessPreset').value];
  const same = tpl && ['work', 'rest', 'reps', 'sets', 'setRest', 'pct', 'hands', 'band'].every((k) => String(tpl[k]) === String(cfg[k]));
  cfg.name = same ? tpl.name : 'Personalizada';
  const phases = buildSessionPhases(cfg);
  $('sessSetup').classList.add('hidden'); $('sessRun').classList.remove('hidden'); $('sessResult').classList.add('hidden');
  makeRunner({
    kind: 'session', tab: 'session', phases,
    targetFor: (h) => cfg.targets[h],
    onRender: (r) => {
      const p = r.phase; if (!p) return;
      $('sessSetInfo').textContent = `Serie ${p.set}/${cfg.sets}`;
      $('sessRepInfo').textContent = p.type === 'work' ? `Rep ${p.rep}/${cfg.reps}` : p.rep ? `Rep ${p.rep}/${cfg.reps} hecha` : '';
      $('sessTotal').textContent = mmss(performance.now() - r.t0);
      $('sessHand').textContent = (p.type === 'prep' || p.type === 'setrest' ? 'Siguiente: ' : '') + handName(p.hand);
      const ph = $('sessPhase'); ph.textContent = r.paused ? 'PAUSA' : phaseLabel(p); ph.className = 'phase ' + p.type;
      $('sessCount').textContent = Math.max(0, Math.ceil(r.remaining() / 1000));
      const tg = cfg.targets[p.hand], band = cfg.band / 100, v = S.current, kg = $('sessKg');
      kg.textContent = fmt(v);
      kg.className = (p.type === 'work' && tg) ? (v < tg * (1 - band) ? 'below' : v > tg * (1 + band) ? 'above' : 'inband') : '';
      $('sessTarget').textContent = tg ? `${fmt(tg * (1 - band))}–${fmt(tg * (1 + band))} kg` : '—';
      drawChart($('sessChart'), r.samples, { windowMs: 20000, tEnd: performance.now() - r.t0, target: tg, band });
    },
    onFinish: (r) => finishSession(r, cfg),
  });
};
$('btnSessPause').onclick = () => { if (!S.runner) return; S.runner.pause(); $('btnSessPause').textContent = S.runner.paused ? 'Seguir' : 'Pausa'; };
$('btnSessStop').onclick = () => { if (S.runner && confirm('¿Terminar la sesión? Se guardará lo grabado hasta ahora.')) S.runner.finish(); };

function analyzeSession(rec) {
  const cfg = rec.cfg, band = cfg.band / 100, skipMs = Math.min(1000, cfg.work * 200);
  const reps = [];
  for (const ph of rec.phases) {
    if (ph.type !== 'work' || ph.end == null) continue;
    const ss = rec.samples.filter((s) => s[2] === ph.idx && s[0] - ph.start >= skipMs);
    const all = rec.samples.filter((s) => s[2] === ph.idx);
    if (!all.length) continue;
    const tg = cfg.targets[ph.hand];
    const mean = ss.length ? ss.reduce((a, s) => a + s[1], 0) / ss.length : 0;
    const inBand = tg && ss.length ? ss.filter((s) => s[1] >= tg * (1 - band) && s[1] <= tg * (1 + band)).length / ss.length : null;
    let impulse = 0; for (let i = 1; i < all.length; i++) impulse += all[i - 1][1] * (all[i][0] - all[i - 1][0]) / 1000;
    reps.push({ set: ph.set, rep: ph.rep, hand: ph.hand, mean, peak: all.reduce((m, s) => Math.max(m, s[1]), 0), inBand, ok: tg ? mean >= tg * (1 - band) : null, impulse, partial: ph.end - ph.start < ph.dur * 900 });
  }
  const sets = [];
  for (let s = 1; s <= cfg.sets; s++) {
    const rs = reps.filter((r) => r.set === s); if (!rs.length) continue;
    const hand = rs[0].hand, tg = cfg.targets[hand];
    const mean = rs.reduce((a, r) => a + r.mean, 0) / rs.length;
    const n = Math.min(4, Math.floor(rs.length / 2));
    const first = n ? rs.slice(0, n).reduce((a, r) => a + r.mean, 0) / n : null;
    const last = n ? rs.slice(-n).reduce((a, r) => a + r.mean, 0) / n : null;
    sets.push({ set: s, hand, target: tg, mean, reps: rs.length, okReps: tg ? rs.filter((r) => r.ok).length : null, inBand: tg ? rs.reduce((a, r) => a + (r.inBand || 0), 0) / rs.length : null, drop: first ? (last - first) / first * 100 : null, impulse: rs.reduce((a, r) => a + r.impulse, 0) });
  }
  return { reps, sets, durationMs: rec.phases.length ? rec.phases[rec.phases.length - 1].end : 0 };
}
async function finishSession(r, cfg) {
  const rec = { type: 'session', date: Date.now(), cfg, samples: r.samples, phases: r.phaseLog };
  rec.analysis = analyzeSession(rec);
  rec.id = await dbPut(rec);
  S.lastResult = rec;
  $('btnSessPause').textContent = 'Pausa';
  $('sessRun').classList.add('hidden'); $('sessResult').classList.remove('hidden');
  $('sessResultBody').innerHTML = sessionHtml(rec);
}
function sessionHtml(rec) {
  const c = rec.cfg, a = rec.analysis;
  let h = `<div class="muted small">${dateStr(rec.date)} · ${c.name}${c.grip ? ' · ' + c.grip : ''}</div>`;
  h += `<div class="small">${c.work}"/${c.rest}" × ${c.reps} reps × ${c.sets} series · objetivo ${c.pct} % Fmax ± ${c.band} % · duración ${mmss(a.durationMs)}</div>`;
  h += '<table><tr><th>Serie</th><th>Mano</th><th>Obj.</th><th>Media</th><th>En obj.</th><th>Caída</th></tr>';
  for (const s of a.sets) h += `<tr><td>${s.set}</td><td>${handShort(s.hand)}</td><td>${fmt(s.target)}</td><td>${fmt(s.mean)}</td><td>${s.okReps != null ? s.okReps + '/' + s.reps : s.reps + ' reps'}</td><td>${s.drop != null ? fmt(s.drop, 0) + ' %' : '—'}</td></tr>`;
  h += '</table><p class="small muted">Media = fuerza media en cada tirón (sin el primer segundo de subida). En obj. = tirones con media dentro o por encima de la franja. Caída = media de los últimos tirones frente a los primeros (hasta 4).</p>';
  return h;
}
function sessionText(rec) {
  const c = rec.cfg, a = rec.analysis;
  let t = `Sesión dinamómetro · ${dateStr(rec.date)} · ${c.name}${c.grip ? ' · ' + c.grip : ''}\n`;
  t += `${c.work}"/${c.rest}" × ${c.reps} reps × ${c.sets} series, pausa ${c.setRest} s · objetivo ${c.pct} % Fmax ± ${c.band} % · duración ${mmss(a.durationMs)}\n`;
  t += `Fmax usada: I ${fmt(c.fmax.I)} kg · D ${fmt(c.fmax.D)} kg\n`;
  for (const s of a.sets) t += `Serie ${s.set} (${handShort(s.hand)}): objetivo ${fmt(s.target)} kg · media ${fmt(s.mean)} kg · en objetivo ${s.okReps != null ? s.okReps + '/' + s.reps : '—'} · caída ${s.drop != null ? fmt(s.drop, 0) + ' %' : '—'} · impulso ${fmt(s.impulse, 0)} kg·s\n`;
  return t;
}
$('btnSessCopy').onclick = () => copyText(sessionText(S.lastResult));
$('btnSessCsv').onclick = () => exportCsv(S.lastResult);
$('btnSessBack').onclick = () => { $('sessResult').classList.add('hidden'); $('sessSetup').classList.remove('hidden'); renderTargets(); };

// ---------- Exportar / copiar ----------
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('Resumen copiado'); }
  catch { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); toast('Resumen copiado'); }
}
function exportCsv(rec) {
  if (!rec) return;
  const byIdx = {}; rec.phases.forEach((p) => byIdx[p.idx] = p);
  let csv = 't_s,kg,fase,mano,serie,rep,intento\n';
  for (const s of rec.samples) { const p = byIdx[s[2]] || {}; csv += `${(s[0] / 1000).toFixed(3)},${s[1].toFixed(2)},${p.type || ''},${p.hand || ''},${p.set || ''},${p.rep || ''},${p.attempt || ''}\n`; }
  const d = new Date(rec.date);
  const name = `traccion_${rec.type}_${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}.csv`;
  const blob = new Blob([csv], { type: 'text/csv' });
  const file = new File([blob], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- Historial (IndexedDB) ----------
function db() { return new Promise((res, rej) => { const q = indexedDB.open('traccion', 1); q.onupgradeneeded = () => q.result.createObjectStore('records', { keyPath: 'id', autoIncrement: true }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function dbPut(rec) { const d = await db(); return new Promise((res, rej) => { const tx = d.transaction('records', 'readwrite'); const q = tx.objectStore('records').put(rec); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function dbAll() { const d = await db(); return new Promise((res, rej) => { const q = d.transaction('records').objectStore('records').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function dbDel(id) { const d = await db(); return new Promise((res) => { const tx = d.transaction('records', 'readwrite'); tx.objectStore('records').delete(id); tx.oncomplete = () => res(); }); }
async function renderHistory() {
  $('histDetail').classList.add('hidden'); $('histList').classList.remove('hidden');
  const all = (await dbAll()).sort((a, b) => b.date - a.date);
  if (!all.length) { $('histList').innerHTML = '<p class="hint">Todavía no hay registros.</p>'; return; }
  $('histList').innerHTML = '';
  for (const r of all) {
    const div = document.createElement('div'); div.className = 'histItem';
    let sub = '';
    if (r.type === 'test') sub = Object.keys(r.analysis.best).map((k) => `Fmax ${handShort(k)} ${fmt(r.analysis.best[k].peak)} kg`).join(' · ');
    else sub = `${r.cfg.name} · ${r.analysis.sets.length} series · ${mmss(r.analysis.durationMs)}`;
    div.innerHTML = `<b>${r.type === 'test' ? 'Test Fmax' : 'Sesión'} · ${dateStr(r.date)}</b><span class="small muted">${sub}</span>`;
    div.onclick = () => openHist(r);
    $('histList').appendChild(div);
  }
}
function openHist(r) {
  S.histOpen = r;
  $('histList').classList.add('hidden'); $('histDetail').classList.remove('hidden');
  $('histDetailBody').innerHTML = r.type === 'test' ? testHtml(r) : sessionHtml(r);
  const end = r.samples.length ? r.samples[r.samples.length - 1][0] : 1000;
  setTimeout(() => drawChart($('histChart'), r.samples, { tStart: 0, tEnd: end, phases: r.phases, xLabel: mmss(end) }), 30);
}
$('btnHistBack').onclick = renderHistory;
$('btnHistCopy').onclick = () => S.histOpen && copyText(S.histOpen.type === 'test' ? testText(S.histOpen) : sessionText(S.histOpen));
$('btnHistCsv').onclick = () => exportCsv(S.histOpen);
$('btnHistDelete').onclick = async () => { if (S.histOpen && confirm('¿Borrar este registro?')) { await dbDel(S.histOpen.id); renderHistory(); } };

// ---------- Ajustes ----------
function fillSettings() {
  const s = S.settings;
  $('setBodyWeight').value = s.bodyWeight ?? ''; $('setFmaxI').value = s.fmaxI ?? ''; $('setFmaxD').value = s.fmaxD ?? '';
  $('setSound').checked = !!s.sound; $('setVibrate').checked = !!s.vibrate; $('setSim').checked = !!s.sim;
  $('simBox').classList.toggle('hidden', !s.sim);
}
$('setSim').onchange = () => $('simBox').classList.toggle('hidden', !$('setSim').checked);
$('simSlider').oninput = () => { S.simSlider = +$('simSlider').value; $('simVal').textContent = S.simSlider; };
$('btnSaveSettings').onclick = () => {
  const s = S.settings, num = (v) => v === '' ? null : +v;
  s.bodyWeight = num($('setBodyWeight').value); s.fmaxI = num($('setFmaxI').value); s.fmaxD = num($('setFmaxD').value);
  s.sound = $('setSound').checked; s.vibrate = $('setVibrate').checked;
  const simWas = s.sim; s.sim = $('setSim').checked;
  saveJSON('traccion.settings', s);
  if (s.sim && !simWas) { disconnect(); startSim(); } else if (!s.sim && simWas) stopSim();
  renderTargets(); renderFmaxCurrent(); toast('Ajustes guardados');
};

// ---------- Inicio ----------
fillSettings(); fillPresets(); applyPreset(BUILTIN[0]); renderFmaxCurrent();
if (S.settings.sim) startSim();
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
