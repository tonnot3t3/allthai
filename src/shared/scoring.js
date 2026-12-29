// scoring.js — pure functions shared by the pages and the Node tests. V2: one category, answers are districts.
//
// score = round(base × h)
//   base = 1000 when the guessed district is the answer, otherwise 1000 × e^(−km / 150) (capped at 999)
//          km = great-circle distance between the two districts' anchor points (inside each district)
//   A place that spans a district line lists the others in question.also: each counts as the answer, and a
//   wrong guess is measured to the nearest of them. result.province = the guess shares a province with one of
//   them (shown as "ถูกจังหวัด ✓"; it does not change the score).
//   h    = 1.0 / 0.8 / 0.6 / 0.4 for 1 / 2 / 3 / 4 cards opened · timeout = 0

const MULTIPLIERS = [1.0, 0.8, 0.6, 0.4];      // cards opened: 1 (free), 2, 3, 4
const CORRECT_BASE = 1000;
const DISTANCE_SCALE_KM = 150;                  // 25 km ≈ 846 · 100 km ≈ 513 · 300 km ≈ 135
const DAILY_COUNT = 1;                          // one puzzle a day, the same for everybody
const DAY0_UTC = Date.UTC(2026, 10, 5);         // day 0 of the daily rotation (Asia/Bangkok)
const PUZZLE_DAY0_UTC = Date.UTC(2026, 11, 29); // ปริศนา #1 (first day in the claude.ai app)
const ROOM_COUNT = 5;                           // questions in a room / duel game

function multiplierFor(cardsOpened) {
  const n = Math.max(1, Math.min(MULTIPLIERS.length, cardsOpened | 0));
  return MULTIPLIERS[n - 1];
}

// Great-circle distance in km between [lat, lon] points.
function haversineKm(a, b) {
  const R = 6371.0088, rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function distanceBase(km) {
  if (km <= 0) return CORRECT_BASE;
  return Math.min(CORRECT_BASE - 1, Math.round(CORRECT_BASE * Math.exp(-km / DISTANCE_SCALE_KM)));
}

const ALSO_MAX = 5;                             // extra accepted districts per question
// The answer first, then question.also (strings, no repeats, at most ALSO_MAX).
function acceptedIds(question) {
  const out = [question.answer];
  for (const id of Array.isArray(question.also) ? question.also : []) {
    if (typeof id === 'string' && id && !out.includes(id) && out.length <= ALSO_MAX) out.push(id);
  }
  return out;
}
// One answered question → score breakdown. districts: { [id]: { ll: [lat, lon], p: province id, … } }
// near = the accepted district the result is measured to (the one guessed when correct).
function scoreAnswer({ question, guessId, cardsOpened, timedOut, districts }) {
  const h = multiplierFor(cardsOpened);
  if (timedOut || !guessId) return { correct: false, timeout: true, province: false, h, base: 0, score: 0, km: null, near: null };
  const ids = acceptedIds(question);
  if (ids.includes(guessId)) return { correct: true, timeout: false, province: true, h, base: CORRECT_BASE, score: Math.round(CORRECT_BASE * h), km: 0, near: guessId };
  const g = districts[guessId];
  let near = null, km = Infinity;
  for (const id of ids) {
    const a = districts[id];
    if (!g || !a) continue;
    const d = haversineKm(g.ll, a.ll);
    if (d < km) { km = d; near = id; }
  }
  if (near == null) return { correct: false, timeout: false, province: false, h, base: 0, score: 0, km: null, near: null };
  const province = !!g.p && ids.some(id => districts[id] && districts[id].p === g.p);
  const base = distanceBase(km);
  return { correct: false, timeout: false, province, h, base, score: Math.round(base * h), km, near };
}

const fmtKm = km => km == null ? '–' : km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString('en-US');

// Calendar day in Thailand, as YYYY-MM-DD (daily set changes at midnight Asia/Bangkok).
function bangkokDate(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || new Date());
}
function dayIndex(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - DAY0_UTC) / 86400000);
}
// ปริศนาวันนี้ #N
function puzzleNo(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.max(1, Math.round((Date.UTC(y, m - 1, d) - PUZZLE_DAY0_UTC) / 86400000) + 1);
}
// Days in a row with a finished daily puzzle, ending today (or yesterday when today is not played yet).
function streakDays(doneDates, todayStr) {
  const set = new Set(doneDates);
  const step = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10); };
  let day = set.has(todayStr) ? todayStr : step(todayStr), n = 0;
  while (set.has(day)) { n++; day = step(day); }
  return n;
}
function bangkokDayStartMs(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - 7 * 3600000;
}
// Same questions for everybody on a date. Questions pinned to the date come first, then the pool is walked in
// blocks of `count`, so nothing repeats until every question has been used. A question published during day D
// joins from D+1, so publishing in the team site never changes a day that has started. (No published_at = always.)
function dailySet(questions, dateStr, count) {
  count = count || DAILY_COUNT;
  const dayStart = bangkokDayStartMs(dateStr);
  const all = questions.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ready = all.filter(q => !q.published_at || Date.parse(q.published_at) < dayStart);
  const pool = ready.length ? ready : all;
  const out = pool.filter(q => q.schedule_date === dateStr).slice(0, count);
  const free = pool.filter(q => !q.schedule_date);
  const n = free.length;
  if (n) {
    const start = (((dayIndex(dateStr) * count) % n) + n) % n;
    for (let i = 0; out.length < count && i < n; i++) out.push(free[(start + i) % n]);
  }
  return out;
}

// 🎯 right district · 🟩 ≤ 25 km · 🟨 ≤ 100 km · 🟧 ≤ 300 km · 🟥 farther · ⬜ timeout
function distanceMark(r) {
  if (r.timeout) return '⬜';
  if (r.correct) return '🎯';
  return r.km <= 25 ? '🟩' : r.km <= 100 ? '🟨' : r.km <= 300 ? '🟧' : '🟥';
}
function shareText({ dateLabel, total, max, results, url }) {
  return 'ออลไทย ' + dateLabel + ' — ' + total.toLocaleString('en-US') + ' / ' + max.toLocaleString('en-US') + '\n' +
    results.map(distanceMark).join('') + (url ? '\n' + url : '');
}
// Daily puzzle share: colours only, never the answer. 🟦 = a clue card opened, ⬜ = left closed.
function dailyShareText({ no, dateLabel, result, cardsTotal, streak, url }) {
  const r = result;
  const what = r.timeout ? 'หมดเวลา' : r.correct ? 'ถูกอำเภอ' : (r.province ? 'ถูกจังหวัด ✓ ' : '') + 'ห่าง ' + fmtKm(r.km) + ' กม.';
  const cards = Array.from({ length: cardsTotal || 4 }, (_, i) => (i < (r.cards || 1) ? '🟦' : '⬜')).join('');
  return 'ออลไทย #' + no + ' · ' + dateLabel + '\n' +
    distanceMark(r) + ' ' + what + ' · ' + (r.score || 0).toLocaleString('en-US') + '/1,000\n' +
    'การ์ด ' + cards + (streak > 1 ? '\n🔥 เล่นต่อเนื่อง ' + streak + ' วัน' : '') + (url ? '\n' + url : '');
}
// Room / duel standings: total score, then less answer time.
function rankRoom(entries) {
  return entries.slice().sort((a, b) => ((b.score || 0) - (a.score || 0)) || ((a.timeMs || 0) - (b.timeMs || 0)));
}

// Typed answers: 'หล่มสัก', 'อ.หล่มสัก', 'lom sak', or a province name ('เพชรบูรณ์' lists its districts).
// list: [{ id, n (Thai name), en, pn (province name) }]
const normName = s => String(s || '').toLowerCase().replace(/\s+/g, '').replace(/^(อำเภอ|กิ่งอำเภอ|อ\.|เขต|amphoe|khet|district)/, '');
function matchDistricts(list, query, limit) {
  const q = normName(query);
  if (!q) return [];
  const hits = [];
  for (const d of list) {
    const n = normName(d.n), en = normName(d.en), pn = normName(d.pn);
    let rank = -1;
    if (n === q) rank = 0;
    else if (n.startsWith(q)) rank = 1;
    else if (n.includes(q)) rank = 2;
    else if (en && en.startsWith(q)) rank = 3;
    else if (pn && (n + pn).startsWith(q.replace(/จังหวัด|จ\./g, ''))) rank = 2;      // 'จอมทอง เชียงใหม่'
    else if (pn && (pn.startsWith(q) || (q.length >= 3 && pn.includes(q)))) rank = 4;
    if (rank >= 0) hits.push({ d, rank });
  }
  hits.sort((a, b) => (a.rank - b.rank) || (a.d.n.length - b.d.n.length) || a.d.n.localeCompare(b.d.n, 'th'));
  return hits.slice(0, limit || 6).map(h => h.d);
}

// Daily: total score, then less time on the answer screens wins.
function rankDaily(entries) {
  return entries.slice().sort((a, b) => (b.score - a.score) || ((a.timeMs || 0) - (b.timeMs || 0)));
}
// Unlimited: average per question (min 10 questions), then more rounds wins.
function rankUnlimited(entries, minRounds) {
  const min = minRounds == null ? 10 : minRounds;
  return entries.filter(e => (e.rounds || 0) >= min)
    .map(e => Object.assign({}, e, { avg: e.total / e.rounds }))
    .sort((a, b) => (b.avg - a.avg) || (b.rounds - a.rounds));
}

const BLOCKED_NAME_PARTS = ['ควย', 'เหี้ย', 'สัส', 'เย็ด', 'แตด', 'อีดอก', 'ระยำ', 'ชาติหมา', 'fuck', 'shit', 'bitch', 'cunt', 'dick', 'pussy', 'nigg'];
// Basic nickname filter. Returns the cleaned name, '' for empty, or null when blocked.
function cleanNickname(raw) {
  // control, zero-width and bidi characters out first: names show in the board and in other players' rooms
  const s = String(raw || '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/[<>"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  if (!s) return '';
  const flat = s.toLowerCase().replace(/[\s._\-]/g, '');
  return BLOCKED_NAME_PARTS.some(w => flat.includes(w)) ? null : s;
}

if (typeof module !== 'undefined') {
  module.exports = { MULTIPLIERS, DAILY_COUNT, ROOM_COUNT, DISTANCE_SCALE_KM, ALSO_MAX, multiplierFor, haversineKm, distanceBase, acceptedIds, scoreAnswer, fmtKm, bangkokDate, dayIndex,
    puzzleNo, streakDays, dailySet, distanceMark, shareText, dailyShareText, rankDaily, rankRoom, rankUnlimited, cleanNickname, matchDistricts };
}
