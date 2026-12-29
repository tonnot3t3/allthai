(() => {
'use strict';
// ออลไทย V2 — ทายสถานที่ท่องเที่ยวระดับอำเภอ/เขต. Score = distance between the guessed and the answer district (scoring.js).

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const CAT = 'สถานที่ท่องเที่ยว';
const TAG_TH = { region: 'ภาค', dialect: 'ภาษาถิ่น', religion_culture: 'ศาสนา/วัฒนธรรม', terrain: 'ภูมิประเทศ', main_occupation: 'อาชีพหลัก', district: 'อำเภอ' };
const ANSWER_SECONDS = 45;
const DAILY_N = DAILY_COUNT;           // from scoring.js (5)
const MAX_ZOOM = 48;
const DIST_LABEL_MIN_K = 3;            // district names from here; province names stay, drawn larger and faint
const SHARE_URL_BUILD = '';
const CFG = window.ALLTHAI_CONFIG || {};
const SHARE_URL = CFG.shareUrl || SHARE_URL_BUILD || (/^https?:$/.test(location.protocol) ? location.origin + location.pathname : '');
const BE = window.AllThaiBackend;
const CIRC = 2 * Math.PI * 28;

const fmt = n => Math.round(n).toLocaleString('en-US');
function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function thaiDate(dateStr, long) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 5)).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' });
}
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* ---------- local storage (one viewer's browser only) ---------- */
const LS_KEY = 'allthai.v2';
let S = {};
try { S = JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { S = {}; }
if (!S.nick) { try { S.nick = (JSON.parse(localStorage.getItem('allthai.v1')) || {}).nick || ''; } catch (e) { S.nick = ''; } }
S.daily = S.daily || {};
S.unl = S.unl || { total: 0, rounds: 0 };
S.subs = S.subs || [];
function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) { /* storage unavailable: keep playing in memory */ } }
const playerName = () => S.nick || 'ผู้เล่นใหม่';

/* ---------- small UI helpers ---------- */
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2400); }
let current = 's-home';
function show(id) {
  current = id;
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  $(id).scrollTop = 0;
  if (id === 's-answer' && mapView) requestAnimationFrame(() => mapView.refreshLabels());
}
function modal(nodes, buttons) {
  return new Promise(resolve => {
    const m = $('modal'); m.innerHTML = '';
    nodes.forEach(n => m.appendChild(n));
    const row = document.createElement('div'); row.className = buttons.length > 1 ? 'row2' : '';
    buttons.forEach(b => {
      const x = document.createElement('button'); x.type = 'button';
      x.className = 'btn' + (b.primary ? ' primary' : '') + (buttons.length === 1 ? ' block' : '');
      x.textContent = b.label;
      x.onclick = () => { $('modal-bg').classList.remove('on'); resolve(b.value); };
      row.appendChild(x);
    });
    m.appendChild(row);
    $('modal-bg').classList.add('on');
    row.querySelector('button').focus();
  });
}
function para(text, cls) { const p = document.createElement('p'); p.textContent = text; if (cls) p.className = cls; return p; }
function zoomImage(src, alt) {
  const img = new Image(); setImg(img, src); img.alt = alt || 'ภาพเบาะแส';
  modal([img], [{ label: 'ปิด', value: 0 }]);
}
function countUp(el, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || to <= 0) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 650;
  const step = now => { const k = Math.min(1, (now - t0) / dur); el.textContent = fmt(to * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
const licTh = l => l === 'Public domain' ? 'สาธารณสมบัติ' : l;
// Credit line under every image: Wikimedia Commons file, a player's photo, or another source the team cleared.
function creditText(c) {
  if (c.source === 'player') return 'ภาพ: ' + (c.credit || 'ผู้เล่นออลไทย') + ' · ภาพจากผู้เล่นออลไทย';
  if (c.source === 'other') return 'ภาพ: ' + c.credit + (c.license ? ' / ' + licTh(c.license) : '');
  return 'ภาพ: ' + c.credit + ' / Wikimedia Commons / ' + licTh(c.license);
}
// card.src may be a relative file, a remote URL, or a demo photo kept in this browser ("idb:")
function setImg(img, src) {
  if (src && src.indexOf('idb:') === 0) BE.imageUrl(src).then(u => { if (u) img.src = u; });
  else img.src = src || '';
}

/* ---------- data ---------- */
let PROV = {}, DIST = {}, QS = [], MAP = null;
const provName = id => (PROV[id] || {}).name_th || id;
const distName = d => (d.p === 'bangkok' ? 'เขต' : 'อ.') + d.n;
const provLine = d => d.p === 'bangkok' ? 'กรุงเทพมหานคร' : 'จ.' + provName(d.p);
const placeLine = id => { const d = DIST[id]; return d ? distName(d) + ' ' + provLine(d) : '–'; };
function applyContent(content) {
  const prov = {};
  content.provinces.forEach(p => { prov[p.id] = p; });
  PROV = prov;
  QS = content.questions.filter(q => q.category === CAT && q.cards && q.cards[0] && q.cards[0].src && DIST[q.answer]);
}
async function loadData() {
  const getMap = fetch(BE.dataUrl('map.json')).then(r => { if (!r.ok) throw new Error('map ' + r.status); return r.json(); });
  const [content, map] = await Promise.all([BE.loadContent(), getMap]);
  MAP = map;
  DIST = {};
  map.districts.forEach(d => { DIST[d.id] = d; });
  applyContent(content);
}

/* ---------- label sizing: Thai combining marks take no width ---------- */
const COMBINING = /[ัิ-ฺ็-๎]/g;
const textEm = s => s.replace(COMBINING, '').length * 0.6;
const PROV_FONT = 12.5, DIST_FONT = 11;

/* ---------- map: 928 districts, pan / pinch / wheel zoom, tap to select ---------- */
function createMapView(panel, data) {
  const [, , W, H] = data.viewBox;
  const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'map-svg', role: 'img', 'aria-label': 'แผนที่ประเทศไทย 77 จังหวัด 928 อำเภอและเขต' });
  const g = svgEl('g', {}, svg);
  const nb = svgEl('g', { class: 'nbr' }, g);
  data.neighbors.forEach(n => svgEl('path', { d: n.d }, nb));
  const dg = svgEl('g', { class: 'dist' }, g);
  const byId = {};
  data.districts.forEach(d => { byId[d.id] = svgEl('path', { d: d.d, 'data-id': d.id }, dg); });
  const pg = svgEl('g', { class: 'provline' }, g);
  data.provinces.forEach(p => svgEl('path', { d: p.d }, pg));
  const selg = svgEl('g', { class: 'selline' }, g);
  const dl = svgEl('g', { class: 'dlabels' }, g);
  const pl = svgEl('g', { class: 'plabels' }, g);
  const labels = [];
  data.districts.forEach(d => {
    const t = svgEl('text', { x: d.label[0], y: d.label[1], 'data-for': d.id }, dl);
    t.textContent = d.n; t.style.display = 'none';
    labels.push({ t, kind: 'd', x: d.label[0], y: d.label[1], w: d.bbox[2] - d.bbox[0], h: d.bbox[3] - d.bbox[1], em: textEm(d.n), on: false });
  });
  data.provinces.forEach(p => {
    const name = p.id === 'bangkok' ? 'กรุงเทพฯ' : provName(p.id);
    const t = svgEl('text', { x: p.label[0], y: p.label[1] }, pl);
    t.textContent = name; t.style.display = 'none';
    labels.push({ t, kind: 'p', x: p.label[0], y: p.label[1], w: p.bbox[2] - p.bbox[0], h: p.bbox[3] - p.bbox[1], em: textEm(name), on: false });
  });
  panel.insertBefore(svg, panel.firstChild);

  let k = 1, tx = 0, ty = 0, sel = null, selOutline = null, onSelect = () => {};
  const pointers = new Map();
  let gesture = null, settleT = 0;
  // px per map unit at k = 1 (the SVG letterboxes the viewBox inside the panel)
  const unitPx = () => { const m = svg.getScreenCTM(); return m ? m.a : 0.5; };
  // A label shows when it fits inside its own shape at the current zoom (no overlaps, no clutter) and is near the view.
  function refreshLabels() {
    const s = unitPx() * k;
    if (!s) return;
    const deep = k >= DIST_LABEL_MIN_K;
    const pFont = deep ? PROV_FONT * 1.35 : PROV_FONT;
    dl.setAttribute('font-size', (DIST_FONT / s).toFixed(3));
    pl.setAttribute('font-size', (pFont / s).toFixed(3));
    dl.setAttribute('stroke-width', (3 / s).toFixed(3));
    pl.setAttribute('stroke-width', (3.4 / s).toFixed(3));
    const r = svg.getBoundingClientRect();
    const a = toSvg(r.left, r.top), b = toSvg(r.right, r.bottom);
    const x0 = (a.x - tx) / k, x1 = (b.x - tx) / k, y0 = (a.y - ty) / k, y1 = (b.y - ty) / k;
    const mx = (x1 - x0) * 0.2, my = (y1 - y0) * 0.2;
    for (const L of labels) {
      const font = L.kind === 'p' ? pFont : DIST_FONT;
      const near = L.x >= x0 - mx && L.x <= x1 + mx && L.y >= y0 - my && L.y <= y1 + my;
      const fits = L.w * s >= L.em * font * 0.92 && L.h * s >= font * 0.9;
      const on = near && fits && (L.kind === 'p' || deep);
      if (on !== L.on) { L.on = on; L.t.style.display = on ? '' : 'none'; }
    }
    svg.classList.toggle('deep', deep);
  }
  const scheduleSettle = () => { clearTimeout(settleT); settleT = setTimeout(refreshLabels, 90); };
  const apply = () => {
    g.setAttribute('transform', 'translate(' + tx.toFixed(2) + ' ' + ty.toFixed(2) + ') scale(' + k.toFixed(4) + ')');
    scheduleSettle();
  };
  const clamp = () => {
    k = Math.min(MAX_ZOOM, Math.max(1, k));
    const m = 0.25;
    tx = Math.min(W * m, Math.max(W * (1 - m) - W * k, tx));
    ty = Math.min(H * m, Math.max(H * (1 - m) - H * k, ty));
  };
  const toSvg = (cx, cy) => { const pt = svg.createSVGPoint(); pt.x = cx; pt.y = cy; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
  const zoomAt = (f, sx, sy) => { const k0 = k; k = Math.min(MAX_ZOOM, Math.max(1, k * f)); const r = k / k0; tx = sx - (sx - tx) * r; ty = sy - (sy - ty) * r; clamp(); apply(); };
  function select(id) {
    if (sel && byId[sel]) byId[sel].classList.remove('sel');
    if (selOutline) { selOutline.remove(); selOutline = null; }
    sel = id;
    if (id && byId[id]) {
      byId[id].classList.add('sel');
      selOutline = svgEl('path', { d: byId[id].getAttribute('d') }, selg);
    }
    onSelect(id);
  }
  svg.addEventListener('pointerdown', e => {
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      const target = e.target.closest ? e.target.closest('path[data-id]') : null;
      gesture = { type: 'pan', start: toSvg(e.clientX, e.clientY), tx0: tx, ty0: ty, sx: e.clientX, sy: e.clientY, t: performance.now(), target: target ? target.getAttribute('data-id') : null, moved: false };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: k, mid0: toSvg((a.x + b.x) / 2, (a.y + b.y) / 2), tx0: tx, ty0: ty, moved: true };
    }
  });
  svg.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture.type === 'pan' && pointers.size === 1) {
      if (!gesture.moved && Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy) > 7) gesture.moved = true;
      if (!gesture.moved) return;
      const p = toSvg(e.clientX, e.clientY);
      tx = gesture.tx0 + (p.x - gesture.start.x); ty = gesture.ty0 + (p.y - gesture.start.y);
      clamp(); apply();
    } else if (gesture.type === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = toSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
      const k1 = Math.min(MAX_ZOOM, Math.max(1, gesture.k0 * d / gesture.d0));
      const px = (gesture.mid0.x - gesture.tx0) / gesture.k0, py = (gesture.mid0.y - gesture.ty0) / gesture.k0;
      k = k1; tx = mid.x - px * k1; ty = mid.y - py * k1;
      clamp(); apply();
    }
  });
  const end = e => {
    const g0 = gesture;
    pointers.delete(e.pointerId);
    if (g0 && g0.type === 'pan' && !g0.moved && e.type === 'pointerup' && performance.now() - g0.t < 700 && g0.target) select(g0.target);
    if (pointers.size === 0) gesture = null;
    else if (pointers.size === 1) {
      const p = [...pointers.values()][0];
      gesture = { type: 'pan', start: toSvg(p.x, p.y), tx0: tx, ty0: ty, sx: p.x, sy: p.y, t: 0, target: null, moved: true };
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => { e.preventDefault(); const p = toSvg(e.clientX, e.clientY); zoomAt(Math.exp(-e.deltaY * 0.0018), p.x, p.y); }, { passive: false });
  window.addEventListener('resize', scheduleSettle);
  apply();
  return {
    zoomIn: () => zoomAt(1.8, W / 2, H / 2),
    zoomOut: () => zoomAt(1 / 1.8, W / 2, H / 2),
    reset: () => { k = 1; tx = 0; ty = 0; apply(); },
    clear: () => select(null),
    select: id => select(id),
    // zoom so a district fills about a third of the view, centred
    focus: id => {
      const d = data.districts.find(x => x.id === id);
      if (!d) return;
      const [x0, y0, x1, y1] = d.bbox, bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
      k = Math.min(24, Math.max(1, Math.min(W / (bw * 3), H / (bh * 3))));
      tx = W / 2 - (x0 + bw / 2) * k; ty = H / 2 - (y0 + bh / 2) * k;
      clamp(); apply();
    },
    refreshLabels,
    onSelect: fn => { onSelect = fn; },
    state: () => ({ k, tx, ty })
  };
}
let mapView = null;

function drawGhostMap() {
  const svg = $('ghost-map');
  MAP.provinces.forEach(p => svgEl('path', { d: p.d }, svg));
}

// Reveal map: both districts, the line between them, province borders for context.
function miniMap(box, answerIds, guessId, nearId) {
  box.innerHTML = '';
  const ids = [].concat(answerIds).filter(id => DIST[id]), lit = new Set(ids);
  if (!ids.length) return;
  const pa = DIST[nearId && lit.has(nearId) ? nearId : ids[0]], pgu = guessId ? DIST[guessId] : null;
  let [x0, y0, x1, y1] = pa.bbox;
  for (const b of ids.map(id => DIST[id].bbox).concat(pgu ? [pgu.bbox] : [])) { x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
  let w = x1 - x0, h = y1 - y0;
  const pad = Math.max(10, Math.max(w, h) * 0.25); x0 -= pad; y0 -= pad; w += 2 * pad; h += 2 * pad;
  const ar = 2.0, minW = 60;
  if (w < minW) { const c = x0 + w / 2, cy = y0 + h / 2; w = minW; h = Math.max(h, minW / ar); x0 = c - w / 2; y0 = cy - h / 2; }
  if (w / h < ar) { const nw = h * ar; x0 -= (nw - w) / 2; w = nw; } else { const nh = w / ar; y0 -= (nh - h) / 2; h = nh; }
  const svg = svgEl('svg', { viewBox: [x0, y0, w, h].map(v => v.toFixed(2)).join(' '), preserveAspectRatio: 'xMidYMid meet' });
  const nb = svgEl('g', { class: 'nbr' }, svg);
  MAP.neighbors.forEach(n => svgEl('path', { d: n.d }, nb));
  const dg = svgEl('g', { class: 'dist' }, svg);
  MAP.districts.forEach(d => {
    const b = d.bbox;
    if (b[2] < x0 || b[0] > x0 + w || b[3] < y0 || b[1] > y0 + h) return;   // only what is in view
    svgEl('path', { d: d.d, class: lit.has(d.id) ? 'is-answer' : d.id === guessId ? 'is-guess' : '' }, dg);
  });
  const pv = svgEl('g', { class: 'provline' }, svg);
  MAP.provinces.forEach(p => svgEl('path', { d: p.d }, pv));
  if (pgu && !lit.has(guessId)) {
    svgEl('line', { x1: pgu.label[0], y1: pgu.label[1], x2: pa.label[0], y2: pa.label[1], class: 'gap' }, svg);
    svgEl('circle', { cx: pgu.label[0], cy: pgu.label[1], r: (w / 160).toFixed(2), class: 'pt-guess' }, svg);
  }
  ids.forEach(id => { const a = DIST[id]; svgEl('circle', { cx: a.label[0], cy: a.label[1], r: (w / 130).toFixed(2), class: 'pt-answer' }, svg); });
  box.appendChild(svg);
}

/* ---------- shared leaderboard + test metrics (claude.ai artifact only: signed-in viewers) ---------- */
const DB = { ready: false, db: null, uid: null, canWrite: false, daily: null, unl: null, stats: {} };
let writeChain = Promise.resolve();
function dbSet(path, body) {
  if (!DB.ready || !DB.canWrite) return;
  writeChain = writeChain.then(() => DB.db.doc(path).set(body)).catch(e => { if (e && e.code === 'invalid_argument') DB.canWrite = false; });
}
async function initDB() {
  const c = window.claude;
  if (!c || typeof c.use !== 'function') return;
  try {
    const [db, user] = await Promise.all([c.use('db'), c.use('user')]);
    if (!db || !user) return;
    const uid = await user.id();
    if (!uid) return;
    let can = null;
    try { can = await user.can('data.write'); } catch (e) { can = null; }
    Object.assign(DB, { db, uid, canWrite: can !== false, ready: true });
    const today = bangkokDate();
    db.collection('daily').where('date', '==', today).onSnapshot(s => {
      DB.daily = s.docs.map(d => Object.assign({ id: d.id }, d.data()));
      if (current === 's-board') renderBoard();
    }, () => { DB.daily = null; });
    db.collection('unlimited').onSnapshot(s => {
      DB.unl = s.docs.map(d => Object.assign({ id: d.id }, d.data()));
      if (current === 's-board') renderBoard();
    }, () => { DB.unl = null; });
    if (DB.canWrite) {
      try { const sd = await db.doc('stats/' + uid).get(); DB.stats = sd.exists ? JSON.parse(JSON.stringify(sd.data())) : {}; } catch (e) { DB.stats = {}; }
      const rec = S.daily[today];
      if (rec && rec.done && !rec.pushed) pushDaily(today);
    }
  } catch (e) { /* no shared data in this view: the page stays local */ }
}
async function pushDaily(date) {
  const rec = S.daily[date];
  if (!DB.ready || !DB.canWrite || !rec || !rec.done) return;
  try {
    const cur = await DB.db.doc('daily/' + DB.uid).get();
    if (!(cur.exists && cur.data().date === date)) {
      dbSet('daily/' + DB.uid, { date, no: puzzleNo(date), name: rec.name || playerName(), score: rec.total, timeMs: rec.timeMs, scores: rec.results.map(r => r.score), at: Date.now() });
    }
    rec.pushed = true; save();
  } catch (e) { /* retry on next visit */ }
}
function pushUnlimited() {
  if (S.unl.rounds > 0) dbSet('unlimited/' + DB.uid, { name: playerName(), total: S.unl.total, rounds: S.unl.rounds, at: Date.now() });
}
function stat(kind, payload) {
  if (!DB.ready || !DB.canWrite) return;
  const s = DB.stats;
  s.name = playerName();
  if (kind === 'dailyStarted') (s.dailyStarted = s.dailyStarted || {})[payload] = true;
  else if (kind === 'dailyFinished') (s.dailyFinished = s.dailyFinished || {})[payload] = true;
  else if (kind === 'share') { s.shares = s.shares || {}; s.shares[payload] = (s.shares[payload] || 0) + 1; }
  else if (kind === 'answer') {
    s.answers = s.answers || {};
    const r = payload;
    s.answers[r.qid] = { mode: r.mode, correct: r.correct, province: !!r.province, timeout: r.timeout, cards: r.cards, score: r.score, km: r.km, timeMs: r.timeMs, guess: r.guess, at: Date.now() };
  }
  s.updatedAt = Date.now();
  dbSet('stats/' + DB.uid, JSON.parse(JSON.stringify(s)));
}

/* ---------- online in claude.ai: ดวล 1v1 + ห้องเล่นกับเพื่อน ----------
   The artifact's room capability reaches people who have the app open right now: members and people the owner
   invited by email (a public link or a signed-out visitor cannot connect). Viewers may only set presence, so the
   whole protocol is presence: the host's presence carries the game (question ids), every player's presence carries
   their progress. Nothing is stored; a reload leaves the room. Presence is display data, never authority. */
const ON = { room: null, named: null, kind: null, code: '', host: false, hostPeer: null, game: null, startedId: null, prog: null,
  seek: null, partner: null, seekT: 0, joinT: 0, offPeers: null, live: '' };
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const randCode = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => CODE_CHARS[b % CODE_CHARS.length]).join('');
function hashStr(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const viewersOf = list => (list || []).filter(p => p.kind === 'viewer');
const meIn = list => { const me = (list || []).find(p => p.isMe && p.sameTab); return me ? me.peer : null; };
function peerNick(p) {
  const raw = p && p.presence && typeof p.presence.nick === 'string' ? p.presence.nick.slice(0, 40) : '';
  return (raw && cleanNickname(raw)) || 'ผู้เล่น';
}
function onlineMsg(t) { $('on-msg').textContent = t || ''; }
function onlineOff() {
  ON.room = null;
  $('online-row').hidden = true;
  const n = $('online-note'); n.hidden = false;
  n.textContent = 'ดวล 1v1 และเล่นกับเพื่อน: ใช้ได้เมื่อเจ้าของแอปเชิญบัญชีของคุณ · ลิงก์สาธารณะเล่นได้ทุกโหมดยกเว้นออนไลน์';
}
async function initOnline() {
  const c = window.claude;
  if (!c || typeof c.use !== 'function') return;            // GitHub Pages / local preview: no online play
  const n = $('online-note'); n.hidden = false; n.textContent = 'กำลังเชื่อมต่อโหมดออนไลน์…';
  let room = null;
  try { room = await c.use('room'); } catch (e) { room = null; }
  if (!room) { onlineOff(); return; }
  ON.room = room;
  room.onConnection(ok => { if (ok && ON.room) { $('online-row').hidden = false; n.hidden = true; } }, onlineOff);
  room.onPeers(onLobby, onlineOff);
  lobbyPresence();
}
function lobbyPresence() { if (ON.room) ON.room.presence({ nick: playerName(), seek: ON.seek, with: ON.partner }).catch(() => {}); }
function onlineNick() { lobbyPresence(); if (ON.named) ON.named.presence({ nick: playerName() }).catch(() => {}); }
// Matchmaking among people seeking a duel. Everyone prefers whoever chose them, else the longest-waiting free seeker;
// a pair holds when both presences point at each other. Both pages then join the room named from both peer labels,
// and keep their lobby seek until they see each other there (so a slow partner still sees the handshake).
function onLobby(change) {
  const peers = viewersOf(change.peers);
  if (current === 's-online') $('on-who').textContent = 'ชื่อของคุณในเกม: ' + playerName() + ' · เปิดแอปอยู่ตอนนี้ ' + peers.length + ' คน';
  if (!ON.seek || ON.named) return;
  const me = meIn(peers);
  if (!me) return;
  const others = peers.filter(p => p.peer !== me && p.presence && p.presence.seek && typeof p.presence.seek.since === 'number')
    .sort((x, y) => (x.presence.seek.since - y.presence.seek.since) || (x.peer < y.peer ? -1 : 1));
  $('on-seek-msg').textContent = others.length ? 'เจอผู้เล่น กำลังจับคู่…' : 'กำลังหาคู่… (ยังไม่มีคนรอ)';
  const pick = others.find(p => p.presence.with === me) || others.find(p => !p.presence.with || p.presence.with === p.peer);
  const next = pick ? pick.peer : null;
  if (next !== ON.partner) { ON.partner = next; lobbyPresence(); }
  if (pick && pick.presence.with === me) matched(me, pick.peer);   // they chose me and I hold them: go
}
function matched(me, other) {
  clearTimeout(ON.seekT);
  const pair = [me, other].sort();
  joinGame('duel', 'd-' + hashStr(pair.join('|')), me === pair[0], pair[0]);
}
function startSeek() {
  if (!ON.room) return;
  onlineMsg('');
  ON.seek = { since: Date.now() }; ON.partner = null; lobbyPresence();
  $('on-seek').hidden = true; $('on-seeking').hidden = false; $('on-seek-msg').textContent = 'กำลังหาคู่…';
  clearTimeout(ON.seekT);
  ON.seekT = setTimeout(() => { if (ON.seek && !ON.named) { stopSeek(); onlineMsg('ยังไม่มีใครรอดวลตอนนี้ ลองสร้างห้องแล้วส่งรหัสให้เพื่อน'); } }, 90000);
}
function stopSeek() {
  clearTimeout(ON.seekT);
  const was = ON.seek || ON.partner;
  ON.seek = null; ON.partner = null;
  if (was) lobbyPresence();
  $('on-seek').hidden = false; $('on-seeking').hidden = true;
}
async function joinGame(kind, name, host, hostPeer) {
  if (!ON.room) return false;
  await leaveGame();
  let r;
  try { r = await ON.room.join(name); }
  catch (e) {
    stopSeek(); show('s-online');
    onlineMsg(e && e.code === 'not_permitted' ? 'บัญชีนี้ยังเข้าห้องออนไลน์ไม่ได้' : e && e.code === 'invalid_argument' ? 'รหัสห้องไม่ถูกต้อง' : 'เข้าห้องไม่สำเร็จ ลองใหม่อีกครั้ง');
    return false;
  }
  Object.assign(ON, { named: r, kind, code: name.slice(2), host, hostPeer: hostPeer || null, game: null, startedId: null, prog: null, live: '' });
  r.presence({ nick: playerName(), host, game: null, prog: null }).catch(() => {});
  ON.offPeers = r.onPeers(onRoomPeers, () => { if (ON.named === r) { toast('หลุดจากห้อง'); leaveGame().then(() => show('s-online')); } });
  renderRoom();
  show('s-room');
  if (kind === 'duel' || !host) {
    clearTimeout(ON.joinT);
    ON.joinT = setTimeout(async () => {
      if (ON.named !== r) return;
      const vs = viewersOf(r.peers());
      const ok = kind === 'duel' ? vs.some(p => !(p.isMe && p.sameTab)) : vs.some(p => p.peer === ON.hostPeer);
      if (ok) return;
      await leaveGame(); stopSeek(); show('s-online');
      onlineMsg(kind === 'duel' ? 'คู่ดวลหลุดไปก่อนเริ่ม ลองหาคู่ใหม่' : 'ไม่พบห้อง ' + ON.code.toUpperCase() + ' หรือเจ้าของห้องออกไปแล้ว');
    }, 8000);
  }
  return true;
}
async function leaveGame() {
  clearTimeout(ON.joinT);
  if (ON.offPeers) { try { ON.offPeers(); } catch (e) { /* closed already */ } ON.offPeers = null; }
  const r = ON.named;
  Object.assign(ON, { named: null, kind: null, host: false, hostPeer: null, game: null, startedId: null, prog: null, live: '' });
  $('countdown').hidden = true;
  if (G && G.mode === 'room') { stopTimer(); closeSheet(); G = null; }
  if (r) { try { await r.leave(); } catch (e) { /* gone already */ } }
}
function hostStart() {
  if (!ON.named || !ON.host || !QS.length) return;
  // keep today's puzzle out of room games so a duel never spoils it
  const todays = new Set(todaySet().map(q => q.id)), pool = QS.filter(q => !todays.has(q.id));
  const qids = shuffle(pool.length >= ROOM_COUNT ? pool : QS).slice(0, Math.min(ROOM_COUNT, QS.length)).map(q => q.id);
  ON.named.presence({ game: { id: randCode(6), qids } }).catch(() => toast('เริ่มเกมไม่สำเร็จ ลองอีกครั้ง'));
}
function onRoomPeers(change) {
  const vs = viewersOf(change.peers);
  const me = meIn(vs);
  if (!ON.hostPeer) {
    if (ON.host) ON.hostPeer = me;
    else { const h = vs.filter(p => p.presence && p.presence.host).sort((x, y) => (x.peer < y.peer ? -1 : 1))[0]; if (h) ON.hostPeer = h.peer; }
  }
  const hostP = vs.find(p => p.peer === ON.hostPeer);
  const others = vs.filter(p => p.peer !== me);
  if (ON.kind === 'duel' && others.length) {
    clearTimeout(ON.joinT);
    if (ON.seek || ON.partner) stopSeek();                     // both made it into the duel room
    if (ON.host && !ON.startedId && !ON.game) hostStart();
  } else if (hostP) clearTimeout(ON.joinT);
  const g = hostP && hostP.presence.game;
  if (g && typeof g.id === 'string' && Array.isArray(g.qids) && g.id.slice(0, 12) !== ON.startedId) {
    ON.startedId = g.id.slice(0, 12);
    ON.game = { id: ON.startedId, qids: g.qids.filter(x => typeof x === 'string').slice(0, 10) };
    beginRoomGame();
  }
  ON.live = liveLine(vs);
  if (current === 's-room') renderRoom();
  else if (G && G.mode === 'room') { if (current === 's-question') $('q-meta').textContent = ON.live; if (current === 's-reveal') $('rv-who').textContent = ON.live; }
}
function roomRows(vs) {
  const gid = ON.game && ON.game.id, n = ON.game ? ON.game.qids.length : ROOM_COUNT;
  return vs.map(p => {
    const pr = p.presence && p.presence.prog, cur = pr && pr.gid === gid ? pr : null;
    return { name: peerNick(p), me: p.isMe && p.sameTab, host: p.peer === ON.hostPeer,
      n: cur ? Math.max(0, Math.min(n, cur.n | 0)) : 0, score: cur ? Math.max(0, Math.min(n * 1000, +cur.score || 0)) : 0,
      timeMs: cur ? Math.max(0, +cur.timeMs || 0) : 0, marks: cur && typeof cur.marks === 'string' ? [...cur.marks].slice(0, 10).join('') : '', done: !!(cur && cur.done) };
  });
}
function liveLine(vs) {
  if (!ON.game) return '';
  const rows = roomRows(vs), n = ON.game.qids.length;
  const rivals = rows.filter(r => !r.me);
  if (!rivals.length) return ON.kind === 'duel' ? 'คู่ดวลออกจากห้องแล้ว' : 'เล่นอยู่คนเดียวในห้อง';
  if (ON.kind === 'duel') { const o = rivals[0]; return 'คู่ดวล ' + o.name + ' · ' + fmt(o.score) + ' คะแนน · ' + (o.done ? 'ตอบครบแล้ว' : 'ข้อ ' + o.n + '/' + n); }
  if (rows.every(r => !r.n)) return 'ในห้อง ' + rows.length + ' คน · ยังไม่มีใครตอบ';
  const lead = rankRoom(rows)[0];
  return 'ในห้อง ' + rows.length + ' คน · นำอยู่: ' + (lead.me ? 'คุณ' : lead.name) + ' ' + fmt(lead.score);
}
function beginRoomGame() {
  const list = ON.game.qids.map(id => QS.find(q => q.id === id)).filter(Boolean);
  if (!list.length) { toast('คำถามของห้องไม่ตรงกับแอปนี้ ลองรีเฟรชหน้า'); return; }
  if (G) { stopTimer(); closeSheet(); }
  G = null;
  ON.prog = { gid: ON.game.id, n: 0, score: 0, timeMs: 0, marks: '', done: false };
  pushProg();
  const cd = $('countdown'); let n = 3;
  $('countdown-n').textContent = n;
  $('countdown-msg').textContent = (ON.kind === 'duel' ? 'ดวล 1v1' : 'ห้อง ' + ON.code.toUpperCase()) + ' · ' + list.length + ' ข้อ · เริ่มพร้อมกัน';
  cd.hidden = false;
  const gid = ON.game.id;
  const tick = () => {
    if (!ON.game || ON.game.id !== gid) { cd.hidden = true; return; }
    n--;
    if (n > 0) { $('countdown-n').textContent = n; setTimeout(tick, 800); return; }
    cd.hidden = true;
    G = { mode: 'room', list, i: 0, results: [], cards: 1 };
    nextQuestion();
    if (ON.live) $('q-meta').textContent = ON.live;
  };
  setTimeout(tick, 800);
}
function pushProg() { if (ON.named && ON.prog) ON.named.presence({ nick: playerName(), prog: ON.prog }).catch(() => {}); }
function roomAnswered() {
  if (!ON.prog || !G) return;
  ON.prog = { gid: ON.prog.gid, n: G.results.length, score: runTotal(), timeMs: G.results.reduce((s, r) => s + (r.timeMs || 0), 0),
    marks: G.results.map(distanceMark).join(''), done: G.results.length >= G.list.length };
  pushProg();
}
function showRoom() { renderRoom(); show('s-room'); }
function renderRoom() {
  if (!ON.named) return;
  const duel = ON.kind === 'duel';
  const vs = viewersOf(ON.named.peers());
  const gid = ON.game && ON.game.id, n = ON.game ? ON.game.qids.length : ROOM_COUNT;
  $('rm-title').textContent = duel ? 'ดวล 1v1' : 'ห้องเล่นกับเพื่อน';
  $('rm-code-box').hidden = duel;
  $('rm-code').textContent = ON.code.toUpperCase();
  const rows = roomRows(vs);
  const ranked = gid ? rankRoom(rows) : rows;
  const allDone = !!gid && ranked.length > 0 && ranked.every(r => r.done);
  const lead = ranked[0], hostHere = vs.some(p => p.peer === ON.hostPeer);
  $('rm-status').textContent = !gid
    ? (duel ? (rows.length > 1 ? 'จับคู่แล้ว กำลังเริ่ม…' : 'รอคู่ดวลเข้าห้อง…') : ON.host ? 'ส่งรหัสให้เพื่อน แล้วกดเริ่มเกม · ในห้อง ' + rows.length + ' คน' : hostHere ? 'รอเจ้าของห้องกดเริ่ม · ในห้อง ' + rows.length + ' คน' : 'กำลังหาเจ้าของห้อง…')
    : allDone ? 'จบเกมแล้ว · ' + (rows.length < 2 ? 'เล่นคนเดียว' : lead.me ? 'คุณชนะ!' : 'ผู้ชนะ: ' + lead.name) + (!ON.host && !hostHere ? ' · เจ้าของห้องออกไปแล้ว' : '')
    : (duel && rows.length < 2 ? 'คู่ดวลออกจากห้องแล้ว · เล่นต่อให้จบได้' : 'กำลังเล่น ' + n + ' ข้อ · คะแนนอัปเดตสด');
  const t = $('rm-table'); t.innerHTML = '';
  const head = document.createElement('tr');
  ['อันดับ', 'ผู้เล่น', 'คะแนน', 'ข้อ'].forEach((h, i) => { const th = document.createElement('th'); th.textContent = h; if (i > 1) th.className = 'r'; head.appendChild(th); });
  t.appendChild(head);
  ranked.forEach((r, i) => {
    const tr = document.createElement('tr'); if (r.me) tr.className = 'me';
    const who = r.name + (r.me ? ' (คุณ)' : '') + (r.host && !duel ? ' · เจ้าของห้อง' : '');
    [gid ? String(i + 1) : '–', who, gid ? fmt(r.score) : '–', gid ? (r.done ? 'ครบ' : r.n + '/' + n) : 'พร้อม'].forEach((c, j) => {
      const td = document.createElement('td'); td.textContent = c; if (j > 1) td.className = 'r'; tr.appendChild(td);
    });
    t.appendChild(tr);
    if (gid && r.marks) { const tr2 = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 4; td.className = 'live'; td.textContent = r.marks; tr2.appendChild(td); t.appendChild(tr2); }
  });
  const mine = !!(G && G.mode === 'room' && ON.prog && gid && ON.prog.gid === gid);
  $('rm-start').hidden = !(ON.host && ((!gid && !duel) || allDone));
  $('rm-start').textContent = gid ? (duel ? 'ดวลอีกรอบ' : 'เล่นอีกรอบ') : 'เริ่มเกม';
  $('rm-play').hidden = !(mine && G.i < G.list.length);
  $('rm-play').textContent = mine && G.answered ? 'เล่นข้อต่อไป' : 'กลับไปเล่นต่อ';
}
async function joinByCode(e) {
  if (e) e.preventDefault();
  const code = $('on-code').value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (code.length !== 5) { onlineMsg('ใส่รหัสห้อง 5 ตัว'); return; }
  onlineMsg('');
  stopSeek();
  await joinGame('room', 'r-' + code, false);
}
function wireOnline() {
  $('btn-duel').onclick = () => { onlineMsg(''); show('s-online'); startSeek(); };
  $('btn-friends').onclick = () => { onlineMsg(''); stopSeek(); show('s-online'); $('on-code').focus(); };
  $('on-back').onclick = () => { stopSeek(); goHome(); };
  $('on-seek').onclick = startSeek;
  $('on-cancel').onclick = stopSeek;
  $('on-create').onclick = () => { stopSeek(); joinGame('room', 'r-' + randCode(5), true); };
  $('on-join').addEventListener('submit', joinByCode);
  $('rm-start').onclick = hostStart;
  // resume: an unanswered question keeps its opened cards; after a reveal, go to the next question
  $('rm-play').onclick = () => {
    if (!G || G.mode !== 'room' || G.i >= G.list.length) return;
    if (G.answered) nextQuestion(); else { renderQuestion(); show('s-question'); }
    if (ON.live) $('q-meta').textContent = ON.live;
  };
  $('rm-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(ON.code.toUpperCase()); toast('คัดลอกรหัสห้องแล้ว'); } catch (err) { toast('รหัสห้อง: ' + ON.code.toUpperCase()); }
  };
  const leave = async () => {
    const ok = await modal([Object.assign(document.createElement('h3'), { textContent: 'ออกจากห้อง?' }), para('ผลในห้องนี้จะหายไปเมื่อออก')], [{ label: 'อยู่ต่อ', value: false }, { label: 'ออกจากห้อง', value: true, primary: true }]);
    if (!ok) return;
    await leaveGame(); stopSeek();
    show('s-online');
  };
  $('rm-back').onclick = leave;
  $('rm-leave').onclick = leave;
}

/* ---------- game ---------- */
let G = null;
const runTotal = () => G ? G.results.reduce((s, r) => s + r.score, 0) : 0;
function resultRecord(q, res, guess, cards, ms, mode) {
  return { qid: q.id, topic: q.topic, guess, correct: res.correct, province: !!res.province, timeout: res.timeout, km: res.km == null ? null : Math.round(res.km * 10) / 10, cards, h: res.h, base: res.base, score: res.score, timeMs: ms, mode };
}
const todaySet = () => dailySet(QS, bangkokDate(), DAILY_N);

function startDaily() {
  if (!QS.length) { toast('ยังไม่มีคำถามที่เผยแพร่'); return; }
  const today = bangkokDate();
  const rec = S.daily[today] || (S.daily[today] = { date: today, results: [], done: false });
  if (rec.done) { renderSummary(today); show('s-summary'); return; }
  const set = todaySet();
  if (rec.pending && !rec.results.some(r => r.qid === rec.pending)) {
    const q = set.find(x => x.id === rec.pending);
    if (q) {
      const res = scoreAnswer({ question: q, guessId: null, cardsOpened: rec.pendingCards || 1, timedOut: true, districts: DIST });
      rec.results.push(resultRecord(q, res, null, rec.pendingCards || 1, ANSWER_SECONDS * 1000, 'daily'));
      toast('ข้อที่ออกกลางคันนับเป็นหมดเวลา');
    }
  }
  rec.pending = null;
  if (!rec.started) { rec.started = true; stat('dailyStarted', today); }
  save();
  G = { mode: 'daily', date: today, list: set, i: rec.results.length, results: rec.results, cards: 1 };
  if (G.i >= set.length) { finishDaily(); return; }
  nextQuestion();
}
function startUnlimited() {
  if (!QS.length) { toast('ยังไม่มีคำถามที่เผยแพร่'); return; }
  const todays = new Set(todaySet().map(q => q.id));
  let pool = QS.filter(q => !todays.has(q.id));
  if (!pool.length) pool = QS.slice();     // small question bank: allow today's questions too
  G = { mode: 'unl', list: shuffle(pool), i: 0, results: [], cards: 1 };
  nextQuestion();
}
function nextQuestion() {
  G.cards = 1; G.sel = null; G.answered = false;
  const q = G.list[G.i];
  if (G.mode === 'daily') { const rec = S.daily[G.date]; rec.pending = q.id; rec.pendingCards = 1; save(); }
  renderQuestion();
  show('s-question');
}
const progressLabel = () => G.mode === 'daily' ? 'ปริศนาวันนี้ #' + puzzleNo(G.date) : G.mode === 'room' ? 'ข้อ ' + (G.i + 1) + '/' + G.list.length : 'ข้อที่ ' + (G.i + 1);
const modeLabel = () => G.mode === 'daily' ? '' : G.mode === 'room' ? (ON.kind === 'duel' ? 'ดวล 1v1 · ' : 'ห้อง ' + ON.code.toUpperCase() + ' · ') : 'ไม่จำกัด · ';
function renderQuestion() {
  const q = G.list[G.i];
  $('q-pill').textContent = modeLabel() + progressLabel();
  $('q-score').textContent = fmt(runTotal());
  $('q-meta').textContent = 'ผู้เล่น: ' + playerName();
  updateMult();
  renderClues($('q-clues'), q);
}
function updateMult() { const h = multiplierFor(G.cards).toFixed(1); $('q-mult').textContent = h; $('sheet-mult').textContent = h; }
function renderClues(box, q) {
  box.innerHTML = '';
  q.cards.forEach((c, idx) => {
    const n = idx + 1;
    const kind = c.type === 'image' ? 'ภาพ' : 'ข้อความ';
    if (n === 1 || n <= G.cards) {
      const d = document.createElement('div');
      d.className = 'clue' + (n > 1 ? ' open' : '');
      const head = document.createElement('div'); head.className = 'clue-head';
      head.append(Object.assign(document.createElement('span'), { textContent: 'การ์ด ' + n + ' · ' + (n === 1 ? 'ภาพหลัก' : kind) }),
        Object.assign(document.createElement('span'), { textContent: n === 1 ? 'เปิดฟรี' : 'ตัวคูณ ' + multiplierFor(n).toFixed(1) }));
      d.appendChild(head);
      if (c.type === 'image') {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'clue-img'; b.setAttribute('aria-label', 'ขยายภาพเบาะแส');
        const img = new Image(); setImg(img, c.src); img.alt = 'ภาพเบาะแส'; img.decoding = 'async'; img.style.objectPosition = c.focus || '50% 50%';
        b.appendChild(img); b.onclick = () => zoomImage(c.src);
        d.appendChild(b);
        d.appendChild(para(creditText(c), 'credit'));
      } else {
        d.appendChild(para(c.text, 'hint-text'));
      }
      if (c.tag_hint && TAG_TH[c.tag_hint]) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'เบาะแสเรื่อง' + TAG_TH[c.tag_hint]; d.appendChild(t); }
      box.appendChild(d);
    } else {
      const isNext = n === G.cards + 1;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'clue locked'; b.disabled = !isNext;
      b.append(Object.assign(document.createElement('span'), { textContent: 'การ์ด ' + n + ' · ' + kind }),
        Object.assign(document.createElement('span'), { className: 'cost', textContent: isNext ? 'เปิด · ตัวคูณ ' + multiplierFor(n).toFixed(1) : 'เปิดการ์ด ' + (n - 1) + ' ก่อน' }));
      b.onclick = () => openCard(n);
      box.appendChild(b);
    }
  });
}
function openCard(n) {
  if (!G || n !== G.cards + 1 || G.answered) return;
  G.cards = n;
  if (G.mode === 'daily') { S.daily[G.date].pendingCards = n; save(); }
  updateMult();
  const q = G.list[G.i];
  renderClues($('q-clues'), q);
  if ($('sheet-bg').classList.contains('on')) renderClues($('sheet-clues'), q);
}

let DLIST = null;
const dlist = () => DLIST || (DLIST = MAP.districts.map(d => ({ id: d.id, n: d.n, en: d.en, pn: d.p === 'bangkok' ? 'กรุงเทพมหานคร' : provName(d.p) })));
let suggIdx = 0;
function renderSugg() {
  const box = $('a-sugg'), inp = $('a-input');
  const q = inp.value.trim();
  box.innerHTML = '';
  if (!q) { box.hidden = true; inp.setAttribute('aria-expanded', 'false'); return; }
  const hits = matchDistricts(dlist(), q, 6);
  suggIdx = Math.min(suggIdx, Math.max(0, hits.length - 1));
  if (!hits.length) box.appendChild(para('ไม่พบอำเภอนี้ ลองพิมพ์สั้นลง หรือพิมพ์ชื่อจังหวัด', 'none'));
  hits.forEach((d, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.id = d.id;
    b.setAttribute('aria-selected', String(i === suggIdx));
    b.append(Object.assign(document.createElement('span'), { textContent: distName(DIST[d.id]) }), Object.assign(document.createElement('small'), { textContent: provLine(DIST[d.id]) }));
    // pointerdown keeps the input focused (no blur) on touch screens
    b.addEventListener('pointerdown', e => { e.preventDefault(); chooseTyped(d.id); });
    b.addEventListener('click', () => chooseTyped(d.id));
    box.appendChild(b);
  });
  box.hidden = false; inp.setAttribute('aria-expanded', 'true');
}
function chooseTyped(id) {
  if (!G || G.answered || !DIST[id]) return;
  const inp = $('a-input');
  inp.value = distName(DIST[id]);
  $('a-sugg').hidden = true; inp.setAttribute('aria-expanded', 'false');
  mapView.select(id);
  mapView.focus(id);
}
function onTypedKey(e) {
  const box = $('a-sugg'), items = [...box.querySelectorAll('button[data-id]')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length) return;
    e.preventDefault();
    suggIdx = (suggIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((b, i) => b.setAttribute('aria-selected', String(i === suggIdx)));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (items.length) chooseTyped(items[Math.min(suggIdx, items.length - 1)].dataset.id);
    else if (G && G.sel && !$('a-confirm').disabled) finishAnswer(false);
  } else if (e.key === 'Escape') { box.hidden = true; }
}
function setChoice(id) {
  const b = $('a-choice'), sub = $('a-choice-prov');
  if (id && DIST[id]) { b.textContent = distName(DIST[id]); sub.textContent = provLine(DIST[id]); b.classList.remove('none'); }
  else { b.textContent = 'ยังไม่ได้เลือก'; sub.textContent = ''; b.classList.add('none'); }
  $('a-confirm').disabled = !id;
}
function goAnswer() {
  $('a-who').textContent = 'ผู้เล่น: ' + playerName();
  $('a-progress').textContent = progressLabel() + ' · คะแนน ' + fmt(runTotal());
  G.sel = null; mapView.clear(); mapView.reset(); setChoice(null);
  $('a-input').value = ''; $('a-sugg').hidden = true; suggIdx = 0;
  show('s-answer');
  startTimer();
}
function startTimer() {
  stopTimer();
  G.t0 = performance.now();
  const tick = () => {
    const left = Math.max(0, ANSWER_SECONDS - (performance.now() - G.t0) / 1000);
    $('timer-num').textContent = Math.ceil(left);
    $('timer-bar').setAttribute('stroke-dashoffset', (CIRC * (1 - left / ANSWER_SECONDS)).toFixed(2));
    $('timer').classList.toggle('low', left <= 10);
    if (left <= 0) { finishAnswer(true); return; }
    G.raf = requestAnimationFrame(tick);
  };
  G.raf = requestAnimationFrame(tick);
}
function stopTimer() { if (G && G.raf) { cancelAnimationFrame(G.raf); G.raf = null; } }
function openSheet() { renderClues($('sheet-clues'), G.list[G.i]); $('sheet-bg').classList.add('on'); }
function closeSheet() { $('sheet-bg').classList.remove('on'); }

function finishAnswer(timedOut) {
  if (!G || G.answered) return;
  G.answered = true; stopTimer(); closeSheet();
  const q = G.list[G.i];
  const ms = timedOut ? ANSWER_SECONDS * 1000 : Math.min(ANSWER_SECONDS * 1000, Math.round(performance.now() - G.t0));
  const guess = timedOut ? null : G.sel;
  const res = scoreAnswer({ question: q, guessId: guess, cardsOpened: G.cards, timedOut, districts: DIST });
  const rec = resultRecord(q, res, guess, G.cards, ms, G.mode);
  G.results.push(rec);
  if (G.mode === 'daily') { S.daily[G.date].pending = null; }
  else if (G.mode === 'room') roomAnswered();
  else { S.unl.total += rec.score; S.unl.rounds += 1; }
  save();
  stat('answer', rec);
  renderReveal(q, res, rec);
  show('s-reveal');
}
function addLine(box, label, pts, total) {
  const d = document.createElement('div'); d.className = 'ln' + (total ? ' total' : '');
  const a = document.createElement('span'); a.textContent = label;
  const b = document.createElement('span'); b.textContent = pts;
  d.append(a, b); box.appendChild(d);
}
function renderReveal(q, res, rec) {
  const ans = DIST[q.answer], ids = acceptedIds(q), alt = ids.slice(1).filter(id => DIST[id]);
  $('rv-who').textContent = 'ผู้เล่น: ' + playerName() + ' · ' + progressLabel();
  $('rv-total').textContent = fmt(runTotal());
  $('rv-you').textContent = res.timeout ? 'หมดเวลา · คำตอบคือ'
    : res.correct ? (rec.guess === q.answer ? 'คุณตอบถูกอำเภอ · คำตอบคือ' : 'คุณตอบ ' + placeLine(rec.guess) + ' นับว่าถูก · คำตอบหลักคือ')
    : 'คุณตอบ ' + placeLine(rec.guess) + ' · คำตอบคือ';
  $('rv-name').textContent = distName(ans);
  $('rv-prov').textContent = provLine(ans);
  // right province, wrong district: say so on its own, apart from the distance (the score does not change)
  $('rv-provok').hidden = !(res.province && !res.correct);
  $('rv-also').hidden = !alt.length;
  $('rv-also').textContent = alt.length ? 'นับว่าถูกด้วย: ' + alt.map(placeLine).join(' · ') + ' (สถานที่อยู่คร่อมหลายอำเภอ)' : '';
  $('rv-km').textContent = res.timeout ? '–' : res.correct ? 'ถูกอำเภอ' : fmtKm(res.km) + ' กม.';
  $('rv-km-sub').textContent = res.timeout ? 'ไม่ได้ตอบ' : res.correct ? 'ระยะห่าง 0 กม.' : alt.length ? 'ถึงอำเภอที่ถูกที่ใกล้ที่สุด' : 'จากอำเภอที่ตอบถึงคำตอบ';
  countUp($('rv-pts'), res.score);
  $('rv-pts-sub').textContent = res.timeout ? 'หมดเวลา' : fmt(res.base) + ' × ตัวคูณ ' + res.h.toFixed(1);
  $('rv-dist').classList.toggle('hot', res.correct);
  $('rv-score').classList.toggle('hot', !res.timeout && res.score > 0);
  const box = $('rv-lines'); box.innerHTML = '';
  if (res.timeout) addLine(box, 'หมดเวลา ' + ANSWER_SECONDS + ' วินาทีโดยยังไม่ยืนยันคำตอบ', '0');
  else {
    addLine(box, res.correct ? 'ตอบถูกอำเภอ' : (res.province ? 'ถูกจังหวัด ✓ · ' : '') + 'ห่างจากคำตอบ ' + fmtKm(res.km) + ' กม.', '+' + fmt(res.base));
    addLine(box, 'รวม ' + fmt(res.base) + ' × ตัวคูณ ' + res.h.toFixed(1), fmt(res.score), true);
  }
  box.appendChild(para('ยิ่งใกล้ยิ่งได้มาก: ห่าง 25 กม. ≈ 846 · 100 กม. ≈ 513 · 300 กม. ≈ 135', 'curve-note'));
  miniMap($('rv-map'), ids, rec.guess, res.near);
  renderFacts(q);
  const last = (G.mode === 'daily' || G.mode === 'room') && G.i + 1 >= G.list.length;
  $('rv-next').textContent = G.mode === 'room' ? (last ? 'ดูผลในห้อง' : 'ข้อต่อไป') : last ? 'ดูสรุปปริศนา' : 'เล่นต่อ';
  $('rv-stop').textContent = G.mode === 'room' ? 'ดูอันดับห้อง' : G.mode === 'daily' ? (last ? 'กลับหน้าแรก' : 'พักไว้ก่อน') : 'เล่นแค่นี้';
}
function renderFacts(q) {
  const r = q.reveal, art = $('rv-facts');
  art.innerHTML = '';
  const ph = document.createElement('button'); ph.type = 'button'; ph.className = 'ph'; ph.setAttribute('aria-label', 'ขยายภาพ ' + q.topic);
  const img = new Image(); setImg(img, r.image.src); img.alt = q.topic; img.style.objectPosition = r.image.focus || '50% 50%';
  ph.appendChild(img); ph.onclick = () => zoomImage(r.image.src, q.topic);
  art.appendChild(ph);
  const body = document.createElement('div'); body.className = 'body';
  body.appendChild(para(creditText(r.image) + (r.image.note ? ' · ' + r.image.note : ''), 'credit'));
  const h = document.createElement('h2'); h.textContent = 'ข้อมูลจริง: ' + q.topic; body.appendChild(h);
  if (!q.verified_by) { const c = document.createElement('span'); c.className = 'status-chip'; c.textContent = 'รอทีมตรวจทาน · เรียบเรียงจากแหล่งด้านล่าง'; body.appendChild(c); }
  const dl = document.createElement('dl'); dl.className = 'facts';
  Object.entries(r.facts).forEach(([k, v]) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); });
  body.appendChild(dl);
  body.appendChild(para('วิธีคิด: ' + r.reasoning, 'howto'));
  const src = document.createElement('div'); src.className = 'sources';
  src.appendChild(para('ที่มาข้อมูล'));
  r.sources.forEach(s => { const a = document.createElement('a'); a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = s.title; src.appendChild(a); });
  if (r.image.source_url) {
    const a = document.createElement('a'); a.href = r.image.source_url; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = (r.image.source || 'commons') === 'commons' ? 'ไฟล์ภาพต้นฉบับบน Wikimedia Commons' : 'ที่มาของภาพ';
    src.appendChild(a);
  }
  body.appendChild(src);
  art.appendChild(body);
}

function finishDaily() {
  const rec = S.daily[G.date];
  rec.done = true;
  rec.total = rec.results.reduce((s, r) => s + r.score, 0);
  rec.timeMs = rec.results.reduce((s, r) => s + (r.timeMs || 0), 0);
  rec.name = playerName();
  save();
  stat('dailyFinished', G.date);
  pushDaily(G.date);
  renderSummary(G.date);
  show('s-summary');
}
function stopUnlimited() {
  pushUnlimited();
  const n = G ? G.results.length : 0;
  if (n) toast('รอบนี้ ' + n + ' ข้อ ได้ ' + fmt(runTotal()) + ' คะแนน');
  openBoard('unl');
}
function renderSummary(date) {
  const rec = S.daily[date];
  const total = rec.results.reduce((s, r) => s + r.score, 0);
  const r = rec.results[0] || { timeout: true, score: 0, cards: 1, km: null };
  const no = puzzleNo(date), st = streakDays(doneDays(), bangkokDate());
  $('sum-pill').textContent = 'ปริศนาวันนี้ #' + no + ' · ' + thaiDate(date, true);
  $('sum-title').textContent = r.timeout ? 'หมดเวลา' : r.correct ? 'ถูกอำเภอ!' : r.province ? 'ถูกจังหวัด ✓' : 'ห่าง ' + fmtKm(r.km) + ' กม.';
  countUp($('sum-score'), total);
  const rank = DB.ready && Array.isArray(DB.daily) ? myRank('daily') : null;
  $('sum-sub').textContent = 'จาก 1,000 คะแนน' + (rank ? ' · อันดับวันนี้ ' + rank : '');
  const box = $('sum-cats'); box.innerHTML = '';
  const line = (a, b, cls) => { const d = document.createElement('div'); d.className = 'ln'; const x = document.createElement('b'); x.textContent = b; if (cls) x.className = cls; d.append(Object.assign(document.createElement('span'), { textContent: a }), x); box.appendChild(d); };
  const q0 = QS.find(x => x.id === r.qid);
  const n0 = q0 ? acceptedIds(q0).filter(id => DIST[id]).length - 1 : 0;
  line(r.topic || 'คำตอบ', q0 ? placeLine(q0.answer) + (n0 > 0 ? ' และอีก ' + n0 + ' อำเภอ' : '') : '–');
  line('ผลของคุณ', distanceMark(r) + ' ' + (r.timeout ? 'หมดเวลา' : r.correct ? 'ถูกอำเภอ' : (r.province ? 'ถูกจังหวัด ✓ · ' : '') + 'ห่าง ' + fmtKm(r.km) + ' กม.'));
  line('การ์ดที่เปิด', (r.cards || 1) + ' ใบ · ตัวคูณ ' + multiplierFor(r.cards || 1).toFixed(1));
  line('เล่นต่อเนื่อง', st ? '🔥 ' + st + ' วัน' : '–', st > 1 ? 'streak' : '');
  line('ปริศนาถัดไป', 'พรุ่งนี้ 00:00 น.');
  const text = dailyShareText({ no, dateLabel: thaiDate(date), result: r, cardsTotal: q0 ? q0.cards.length : 4, streak: st, url: SHARE_URL });
  $('share-text').textContent = text;
  $('share-line').href = 'https://line.me/R/share?text=' + encodeURIComponent(text);
  $('share-fb').href = SHARE_URL ? 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(SHARE_URL) : 'https://www.facebook.com/';
}

/* ---------- leaderboard ---------- */
let boardTab = 'daily';
function boardRows(tab) {
  const today = bangkokDate();
  if (tab === 'daily') {
    let list = [], shared = false;
    if (DB.ready && Array.isArray(DB.daily)) { list = DB.daily.map(d => ({ name: d.name || 'ผู้เล่น', score: d.score || 0, timeMs: d.timeMs || 0, me: d.id === DB.uid })); shared = true; }
    const rec = S.daily[today];
    if (rec && rec.done && !list.some(e => e.me)) list.push({ name: playerName(), score: rec.total, timeMs: rec.timeMs, me: true });
    return { rows: rankDaily(list), shared };
  }
  let list = [], shared = false;
  if (DB.ready && Array.isArray(DB.unl)) { list = DB.unl.map(d => ({ name: d.name || 'ผู้เล่น', total: d.total || 0, rounds: d.rounds || 0, me: d.id === DB.uid })); shared = true; }
  const mine = list.find(e => e.me);
  if (mine) { mine.total = Math.max(mine.total, S.unl.total); mine.rounds = Math.max(mine.rounds, S.unl.rounds); }
  else if (S.unl.rounds) list.push({ name: playerName(), total: S.unl.total, rounds: S.unl.rounds, me: true });
  return { rows: rankUnlimited(list, 10), shared };
}
function myRank(tab) { const { rows } = boardRows(tab); const i = rows.findIndex(r => r.me); return i < 0 ? null : i + 1; }
function openBoard(tab) { boardTab = tab || boardTab; renderBoard(); show('s-board'); }
function renderBoard() {
  const daily = boardTab === 'daily';
  $('tab-daily').classList.toggle('on', daily); $('tab-daily').setAttribute('aria-selected', String(daily));
  $('tab-unl').classList.toggle('on', !daily); $('tab-unl').setAttribute('aria-selected', String(!daily));
  $('b-rule').textContent = daily
    ? 'ปริศนาวันนี้ #' + puzzleNo(bangkokDate()) + ' (เต็ม ' + fmt(DAILY_N * 1000) + ') · เท่ากันวัดที่เวลาบนหน้าตอบ · ข้อใหม่ทุกเที่ยงคืน'
    : 'คะแนนเฉลี่ยต่อข้อ ต้องเล่นอย่างน้อย 10 ข้อ · เท่ากันวัดที่จำนวนข้อ';
  const { rows, shared } = boardRows(boardTab);
  const meIdx = rows.findIndex(r => r.me);
  const me = $('b-me'); me.innerHTML = '';
  const left = document.createElement('div'); left.append(Object.assign(document.createElement('small'), { textContent: 'อันดับของคุณ' }), Object.assign(document.createElement('b'), { textContent: playerName() }));
  const right = document.createElement('div'); right.className = 'rk';
  if (meIdx >= 0) {
    const r = rows[meIdx];
    right.append(Object.assign(document.createElement('b'), { textContent: String(meIdx + 1) }), Object.assign(document.createElement('small'), { textContent: daily ? fmt(r.score) + ' คะแนน' : fmt(r.avg) + ' ต่อข้อ' }));
  } else {
    const msg = daily ? (S.daily[bangkokDate()] && S.daily[bangkokDate()].done ? '' : 'ยังไม่ได้เล่นวันนี้') : 'เล่นอีก ' + Math.max(0, 10 - S.unl.rounds) + ' ข้อเพื่อขึ้นอันดับ';
    right.append(Object.assign(document.createElement('b'), { textContent: '–' }), Object.assign(document.createElement('small'), { textContent: msg }));
  }
  me.append(left, right);
  const t = $('b-table'); t.innerHTML = '';
  const head = document.createElement('tr');
  (daily ? ['อันดับ', 'ผู้เล่น', 'คะแนนรวม', 'เวลา'] : ['อันดับ', 'ผู้เล่น', 'เฉลี่ย/ข้อ', 'จำนวนข้อ']).forEach((h, i) => { const th = document.createElement('th'); th.textContent = h; if (i > 1) th.className = 'r'; head.appendChild(th); });
  t.appendChild(head);
  rows.slice(0, 50).forEach((r, i) => {
    const tr = document.createElement('tr'); if (r.me) tr.className = 'me';
    const cells = daily ? [i + 1, r.name, fmt(r.score), (r.timeMs / 1000).toFixed(1) + ' วิ'] : [i + 1, r.name, fmt(r.avg), fmt(r.rounds)];
    cells.forEach((c, j) => { const td = document.createElement('td'); td.textContent = c; if (j > 1) td.className = 'r'; tr.appendChild(td); });
    t.appendChild(tr);
  });
  if (!rows.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 4; td.className = 'empty';
    td.textContent = daily ? 'ยังไม่มีผลของวันนี้ เล่นรายวันให้จบเพื่อขึ้นอันดับ' : 'ยังไม่มีผู้เล่นที่ครบ 10 ข้อ';
    tr.appendChild(td); t.appendChild(tr);
  }
  const src = $('b-src'); src.classList.toggle('shared', shared);
  src.querySelector('span').textContent = shared
    ? 'อันดับรวมผู้เล่นที่เปิดผ่านบัญชี Claude และมีสิทธิ์บันทึกผล'
    : 'แสดงผลในเครื่องนี้เท่านั้น · อันดับรวมทุกคนจะเปิดเมื่อย้ายการคิดคะแนนไปที่เซิร์ฟเวอร์';
  const doneToday = S.daily[bangkokDate()] && S.daily[bangkokDate()].done;
  $('b-cta').textContent = daily ? (doneToday ? 'กลับมาเล่นพรุ่งนี้ หรือเล่นไม่จำกัด' : 'เล่นรายวันของวันนี้') : 'เล่นไม่จำกัด';
}

/* ---------- home + credits ---------- */
const doneDays = () => Object.keys(S.daily).filter(d => S.daily[d] && S.daily[d].done);
function refreshHome() {
  const today = bangkokDate();
  const rec = S.daily[today];
  const st = streakDays(doneDays(), today);
  $('daily-title').textContent = 'ปริศนาวันนี้ #' + puzzleNo(today);
  $('daily-sub').textContent = (rec && rec.done ? 'เล่นแล้ว ' + fmt(rec.total) + ' คะแนน' : '1 ข้อ ชุดเดียวกันทุกคน · แชร์ผลไม่เฉลย') + (st ? ' · 🔥 ' + st + ' วันติด' : '');
  $('daily-badge').textContent = !rec || (!rec.done && !rec.pending && !rec.results.length) ? 'เล่นเลย' : rec.done ? 'ดูผล' : 'ทำต่อ';
  document.querySelectorAll('.room-n').forEach(e => { e.textContent = Math.max(1, Math.min(ROOM_COUNT, QS.length)); });
  const unverified = QS.filter(q => !q.verified_by).length;
  $('proto-note').textContent = !QS.length ? '' : unverified ? 'ต้นแบบเพื่อทดสอบ · มี ' + unverified + ' ข้อที่ยังรอทีมตรวจทาน' : 'ทุกข้อผ่านการตรวจของทีมแล้ว';
}
function goHome() { G = null; refreshHome(); show('s-home'); }
function renderCredits() {
  const box = $('cr-images'); box.innerHTML = '';
  const seen = new Set();
  QS.forEach(q => [q.cards[0], q.reveal.image].forEach(im => {
    if (!im || !im.src || seen.has(im.src)) return;
    seen.add(im.src);
    const it = document.createElement('div'); it.className = 'it';
    const img = new Image(); setImg(img, im.src); img.alt = '';
    const txt = document.createElement('div');
    const source = im.source || 'commons';
    if (im.source_url) { const a = document.createElement('a'); a.href = im.source_url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = im.file || q.topic; txt.appendChild(a); }
    else txt.appendChild(para(q.topic));
    const bits = source === 'player' ? [im.credit || 'ผู้เล่นออลไทย', 'ภาพจากผู้เล่น ใช้ตามที่เจ้าของภาพอนุญาต']
      : [im.credit, licTh(im.license || ''), source === 'commons' ? 'Wikimedia Commons' : '', im.modified || ''];
    txt.appendChild(para(bits.filter(Boolean).join(' · '), 'muted small'));
    it.append(img, txt); box.appendChild(it);
  }));
  const done = QS.filter(q => q.verified_by).length;
  $('cr-status').textContent = 'คำถามที่เผยแพร่ ' + QS.length + ' ข้อ ตรวจแล้ว ' + done + ' ข้อ ข้อที่ยังไม่ตรวจมีป้าย “รอทีมตรวจทาน” ในหน้าเฉลย ทุกข้อมีลิงก์ที่มาใต้หน้าเฉลย';
  const a = MAP.attribution || {};
  $('cr-map').textContent = [a.districts, a.names, a.neighbors].filter(Boolean).join(' · ');
}

/* ---------- แชร์ประสบการณ์: player photo → review queue (never straight into the game) ---------- */
let subBlob = null, subUrl = '', subSending = false;
const SUB_STATUS = { pending: 'รอตรวจ', approved: 'ผ่านการตรวจ', rejected: 'ไม่ผ่านการตรวจ' };
function fillSubmitForm() {
  const sel = $('sub-prov');
  if (sel.options.length < 2) {
    Object.values(PROV).sort((a, b) => a.name_th.localeCompare(b.name_th, 'th')).forEach(p => sel.add(new Option(p.name_th, p.id)));
  }
  if (!$('sub-credit').value && S.nick) $('sub-credit').value = S.nick;
  $('sub-demo').hidden = BE.MODE !== 'demo';
}
function fillDistricts() {
  const p = $('sub-prov').value, sel = $('sub-dist');
  sel.innerHTML = '';
  sel.add(new Option(p ? 'ไม่แน่ใจ' : 'เลือกจังหวัดก่อน', ''));
  sel.disabled = !p;
  if (!p) return;
  Object.values(DIST).filter(d => d.p === p).sort((a, b) => a.n.localeCompare(b.n, 'th')).forEach(d => sel.add(new Option(distName(d), d.id)));
}
function openSubmit() { fillSubmitForm(); if (!$('sub-dist').options.length) fillDistricts(); renderMySubs(); updateSubmitState(); show('s-submit'); }
function subMissing() {
  const miss = [];
  if (!subBlob) miss.push('ภาพ');
  if (!$('sub-prov').value) miss.push('จังหวัด');
  if (!$('sub-title').value.trim()) miss.push('ในภาพคืออะไร');
  if (!$('sub-credit').value.trim()) miss.push('ชื่อเครดิต');
  if (!['c-owner', 'c-license', 'c-people'].every(id => $(id).checked)) miss.push('ยืนยันให้ครบ 3 ข้อ');
  return miss;
}
function updateSubmitState() {
  const miss = subMissing();
  $('sub-send').disabled = subSending || miss.length > 0;
  $('sub-missing').textContent = miss.length ? 'ยังขาด: ' + miss.join(' · ') : '';
}
function resetPreview() {
  subBlob = null;
  if (subUrl) { URL.revokeObjectURL(subUrl); subUrl = ''; }
  $('sub-preview').hidden = true; $('sub-change').hidden = true; $('sub-empty').hidden = false;
}
async function onPickFile() {
  const f = $('sub-file').files[0];
  const msg = $('sub-file-msg');
  resetPreview(); msg.classList.remove('bad');
  updateSubmitState();
  if (!f) { msg.textContent = ''; return; }
  msg.textContent = 'กำลังเตรียมภาพ…';
  try {
    if (!/^image\//.test(f.type || 'image/')) throw new Error('ไฟล์นี้ไม่ใช่ภาพ');
    if (f.size > 25 * 1024 * 1024) throw new Error('ไฟล์ใหญ่เกิน 25 MB');
    const out = await BE.compressImage(f, 1600, 0.85);
    subBlob = out.blob;
    subUrl = URL.createObjectURL(out.blob);
    $('sub-preview').src = subUrl; $('sub-preview').hidden = false; $('sub-change').hidden = false; $('sub-empty').hidden = true;
    msg.textContent = 'ย่อเหลือ ' + out.width + '×' + out.height + ' พิกเซล · ' + Math.round(out.blob.size / 1024) + ' KB · ลบข้อมูล GPS แล้ว';
  } catch (e) {
    msg.textContent = e.message || 'เปิดไฟล์ภาพนี้ไม่ได้'; msg.classList.add('bad');
  }
  updateSubmitState();
}
async function sendSubmission(ev) {
  ev.preventDefault();
  if (subSending || subMissing().length) return;
  subSending = true; updateSubmitState();
  const btn = $('sub-send'); btn.textContent = 'กำลังส่ง…';
  const meta = {
    province_id: $('sub-prov').value, district_id: $('sub-dist').value, category: CAT,
    title: $('sub-title').value.trim(), description: $('sub-desc').value.trim(), taken_at: $('sub-when').value.trim(),
    credit_name: $('sub-credit').value.trim(), contact: $('sub-contact').value.trim(),
    consent_owner: $('c-owner').checked, consent_license: $('c-license').checked, consent_people: $('c-people').checked
  };
  try {
    const r = await BE.submitPhoto(subBlob, meta);
    S.subs.unshift({ id: r.id, title: meta.title, province: meta.province_id, district: meta.district_id, at: Date.now(), status: 'pending' });
    S.subs = S.subs.slice(0, 30); save();
    $('sub-form').reset(); $('sub-credit').value = S.nick || meta.credit_name; fillDistricts();
    resetPreview(); $('sub-file-msg').textContent = '';
    renderMySubs();
    await modal([Object.assign(document.createElement('h3'), { textContent: 'ส่งภาพแล้ว ขอบคุณมาก' }),
      para('ทีมงานจะตรวจภาพก่อนนำไปทำคำถาม ภาพจะยังไม่ขึ้นในเกมจนกว่าจะผ่านการตรวจ')], [{ label: 'ตกลง', value: 1 }]);
  } catch (e) {
    toast('ส่งไม่สำเร็จ ลองใหม่อีกครั้ง');
    $('sub-missing').textContent = 'ส่งไม่สำเร็จ: ' + (e.message || e);
  } finally {
    subSending = false; btn.textContent = 'ส่งให้ทีมตรวจ'; updateSubmitState();
  }
}
async function renderMySubs() {
  const box = $('my-subs-list');
  $('my-subs').hidden = !S.subs.length;
  if (!S.subs.length) return;
  let live = {};
  try { live = await BE.mySubmissionStatus(S.subs.map(x => x.id)); } catch (e) { live = {}; }
  box.innerHTML = '';
  S.subs.forEach(x => {
    if (live[x.id]) x.status = live[x.id];
    const d = document.createElement('div'); d.className = 'ln';
    const where = x.district && DIST[x.district] ? distName(DIST[x.district]) : provName(x.province);
    const a = document.createElement('span'); a.textContent = x.title + ' · ' + where;
    const b = document.createElement('span'); b.className = 'st st-' + (x.status || 'pending');
    b.textContent = BE.MODE === 'demo' || x.status !== 'pending' ? SUB_STATUS[x.status || 'pending'] : 'ส่งแล้ว · รอตรวจ';
    d.append(a, b); box.appendChild(d);
  });
  save();
}

/* ---------- wiring ---------- */
function wire() {
  $('btn-daily').onclick = startDaily;
  $('btn-unl').onclick = startUnlimited;
  $('btn-board').onclick = () => openBoard('daily');
  $('btn-credits').onclick = () => { renderCredits(); show('s-credits'); };
  if (CFG.submitUrl) {
    // claude.ai app: photos go to the real site's review queue, so the tile becomes a plain link (opens outside the page)
    const b = $('btn-submit'), a = document.createElement('a');
    a.className = b.className; a.id = b.id; a.href = CFG.submitUrl; a.target = '_blank'; a.rel = 'noopener';
    a.innerHTML = b.innerHTML;
    a.querySelector('p').textContent = 'ส่งภาพผ่านเว็บจริง ทีมงานตรวจก่อนใช้';
    b.replaceWith(a);
  } else $('btn-submit').onclick = openSubmit;
  $('sub-back').onclick = goHome;
  $('sub-file').addEventListener('change', onPickFile);
  $('sub-prov').addEventListener('change', fillDistricts);
  $('sub-form').addEventListener('input', updateSubmitState);
  $('sub-form').addEventListener('change', updateSubmitState);
  $('sub-form').addEventListener('submit', sendSubmission);
  $('cr-back').onclick = goHome;
  const nick = $('nick'); nick.value = S.nick;
  nick.addEventListener('input', () => {
    const c = cleanNickname(nick.value);
    if (c === null) { $('nick-msg').textContent = 'ชื่อนี้ใช้ไม่ได้ ลองชื่ออื่น'; return; }
    $('nick-msg').textContent = ''; S.nick = c; save();
    onlineNick();
  });
  $('a-input').addEventListener('input', () => { suggIdx = 0; renderSugg(); });
  $('a-input').addEventListener('keydown', onTypedKey);
  $('a-input').addEventListener('blur', () => setTimeout(() => { $('a-sugg').hidden = true; }, 150));
  $('a-input').addEventListener('focus', () => { if ($('a-input').value.trim()) renderSugg(); });
  wireOnline();
  $('q-back').onclick = async () => {
    const msg = G && G.mode === 'daily' ? 'ออกตอนนี้ได้ ข้อนี้จะนับเป็นหมดเวลา (0 คะแนน) เมื่อกลับมาเล่นต่อ' : 'ออกจากโหมดไม่จำกัด ผลที่ตอบไปแล้วยังนับอยู่';
    if (G && G.mode === 'room') { showRoom(); return; }
    const ok = await modal([Object.assign(document.createElement('h3'), { textContent: 'กลับหน้าแรก?' }), para(msg)], [{ label: 'เล่นต่อ', value: false }, { label: 'กลับหน้าแรก', value: true, primary: true }]);
    if (!ok) return;
    if (G && G.mode === 'unl') pushUnlimited();
    goHome();
  };
  $('q-go').onclick = goAnswer;
  $('z-in').onclick = () => mapView.zoomIn();
  $('z-out').onclick = () => mapView.zoomOut();
  $('z-fit').onclick = () => mapView.reset();
  $('a-cards').onclick = openSheet;
  $('sheet-close').onclick = closeSheet;
  $('sheet-bg').addEventListener('click', e => { if (e.target === $('sheet-bg')) closeSheet(); });
  $('a-confirm').onclick = () => { if (G && G.sel) finishAnswer(false); };
  $('rv-next').onclick = () => {
    if (G.mode === 'room') { G.i++; if (G.i >= G.list.length) { showRoom(); return; } nextQuestion(); return; }
    G.i++;
    if (G.mode === 'daily') { if (G.i >= G.list.length) { finishDaily(); return; } }
    else if (G.i >= G.list.length) { toast('เล่นครบทุกข้อในคลังแล้ว'); stopUnlimited(); return; }
    nextQuestion();
  };
  $('rv-stop').onclick = () => {
    if (G.mode === 'room') { G.i++; showRoom(); return; }
    if (G.mode === 'daily') {
      if (G.i + 1 >= G.list.length) { G.i++; finishDaily(); goHome(); return; }
      toast('บันทึกแล้ว กลับมาเล่นต่อได้ภายในวันนี้'); goHome(); return;
    }
    stopUnlimited();
  };
  $('share-copy').onclick = async () => {
    const t = $('share-text').textContent;
    try { await navigator.clipboard.writeText(t); toast('คัดลอกผลแล้ว'); }
    catch (e) { const r = document.createRange(); r.selectNodeContents($('share-text')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('เลือกข้อความไว้แล้ว กดคัดลอกได้เลย'); }
    stat('share', 'copy');
  };
  $('share-line').addEventListener('click', () => stat('share', 'line'));
  $('share-fb').addEventListener('click', () => stat('share', 'facebook'));
  $('sum-board').onclick = () => openBoard('daily');
  $('sum-home').onclick = goHome;
  $('b-back').onclick = goHome;
  $('tab-daily').onclick = () => { boardTab = 'daily'; renderBoard(); };
  $('tab-unl').onclick = () => { boardTab = 'unl'; renderBoard(); };
  $('b-cta').onclick = () => {
    const doneToday = S.daily[bangkokDate()] && S.daily[bangkokDate()].done;
    if (boardTab === 'daily' && !doneToday) startDaily(); else startUnlimited();
  };
}

function setHomeReady() {
  const has = QS.length > 0;
  ['btn-daily', 'btn-unl'].forEach(id => { $(id).disabled = !has; });
  const m = $('home-msg');
  m.hidden = has;
  m.textContent = has ? '' : 'ยังไม่มีคำถามที่เผยแพร่ ทีมงานกำลังตรวจข้อมูลอยู่ ระหว่างนี้ส่งภาพที่เที่ยวจากอำเภอของคุณได้';
  refreshHome();
}
let started = false;
async function start(snapshot) {
  if (started) return;
  started = true;
  wire();
  ['btn-daily', 'btn-unl', 'btn-submit'].forEach(id => { if ('disabled' in $(id)) $(id).disabled = true; });
  try {
    await loadData();
  } catch (e) {
    toast('โหลดข้อมูลไม่สำเร็จ ลองรีเฟรชหน้า');
    const m = $('home-msg'); m.hidden = false; m.textContent = 'โหลดข้อมูลไม่สำเร็จ: ' + (e.message || e);
    return;
  }
  if ('disabled' in $('btn-submit')) $('btn-submit').disabled = false;
  setHomeReady();
  mapView = createMapView($('map-panel'), MAP);
  mapView.onSelect(id => { if (G) G.sel = id; setChoice(id); if (id && document.activeElement !== $('a-input')) $('a-input').value = ''; });
  drawGhostMap();
  if (snapshot && snapshot.screen === 's-board') openBoard(snapshot.tab);
  if (snapshot && snapshot.screen === 's-credits') { renderCredits(); show('s-credits'); }
  if (!CFG.submitUrl && ((snapshot && snapshot.screen === 's-submit') || location.hash === '#submit')) openSubmit();
  initDB();
  initOnline();
}
// Re-read published content (used when the admin site in the same page changes data).
async function refresh() {
  if (!MAP || G) return;
  try { applyContent(await BE.loadContent()); } catch (e) { return; }
  setHomeReady();
  if (current === 's-credits') renderCredits();
  if (current === 's-submit') renderMySubs();
}
window.AllThaiPlay = { refresh };

const hot = window.claude && window.claude.hot;
if (hot && typeof hot.snapshot === 'function') hot.snapshot(() => ({ screen: current, tab: boardTab }));
if (hot && typeof hot.ready === 'function') hot.ready(start); else start((hot && hot.data) || {});
})();
