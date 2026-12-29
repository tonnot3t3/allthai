// V2 rules: distance score, card multiplier, daily set of 5, share marks, ranking, nickname filter.
const assert = require('assert');
const S = require('../src/shared/scoring.js');
const map = require('../data/map.json');
const D = Object.fromEntries(map.districts.map(d => [d.id, d]));
const byName = (n, p) => map.districts.find(d => d.n === n && (!p || d.p === p)).id;

// haversine sanity: Bangkok (Phra Nakhon) → Mueang Chiang Mai ≈ 585 km
const bkk = byName('พระนคร'), cmi = byName('เมืองเชียงใหม่');
const km = S.haversineKm(D[bkk].ll, D[cmi].ll);
assert.ok(km > 560 && km < 610, 'BKK–CNX ' + km);
console.log('พระนคร → เมืองเชียงใหม่', km.toFixed(1), 'km');

// distance curve: monotone, 1000 only when exact, published examples
assert.strictEqual(S.distanceBase(0), 1000);
assert.strictEqual(S.distanceBase(0.01), 999);
assert.strictEqual(S.distanceBase(25), 846);
assert.strictEqual(S.distanceBase(100), 513);
assert.strictEqual(S.distanceBase(300), 135);
for (let k = 1; k < 1600; k += 7) assert.ok(S.distanceBase(k + 7) <= S.distanceBase(k));

// scoring
const q = { answer: byName('หล่มเก่า', 'phetchabun') };
const sc = (g, n, t) => S.scoreAnswer({ question: q, guessId: g, cardsOpened: n || 1, timedOut: !!t, districts: D });
assert.deepStrictEqual([1, 2, 3, 4].map(n => sc(q.answer, n).score), [1000, 800, 600, 400]);
assert.strictEqual(sc(q.answer, 1, true).score, 0);
assert.strictEqual(sc(null).timeout, true);
const near = sc(byName('หล่มสัก', 'phetchabun')), far = sc(byName('เมืองยะลา', 'yala'));
assert.ok(!near.correct && near.km > 5 && near.km < 40 && near.score > 750 && near.score < 1000, JSON.stringify(near));
assert.ok(far.km > 1000 && far.score < 5, JSON.stringify(far));
assert.strictEqual(sc(byName('หล่มสัก', 'phetchabun'), 3).score, Math.round(near.base * 0.6));
console.log('หล่มสัก', S.fmtKm(near.km), 'km →', near.score, '· เมืองยะลา', S.fmtKm(far.km), 'km →', far.score);
// every wrong district scores below a right answer
for (const d of map.districts) if (d.id !== q.answer) assert.ok(sc(d.id).score < 1000);

// daily puzzle: one question, same for everyone, rotates through the pool before repeating
assert.strictEqual(S.DAILY_COUNT, 1);
const pool = Array.from({ length: 12 }, (_, i) => ({ id: 'q-travel-' + String(i + 1).padStart(4, '0') }));
const day = n => S.dailySet(pool, '2026-11-' + String(n).padStart(2, '0'));
assert.strictEqual(day(5).length, 1);
assert.deepStrictEqual(day(5).map(x => x.id), S.dailySet(pool.slice().reverse(), '2026-11-05').map(x => x.id), 'order of input does not matter');
const seen = new Set(Array.from({ length: 12 }, (_, i) => day(5 + i)[0].id));
assert.strictEqual(seen.size, 12, '12 days use all 12 questions before repeating');
assert.strictEqual(S.dailySet(pool, '2026-11-05', 5).length, 5, 'count still works (rooms)');
// puzzle number + streak
assert.strictEqual(S.puzzleNo('2026-12-29'), 1); assert.strictEqual(S.puzzleNo('2027-01-02'), 5);
assert.strictEqual(S.streakDays(['2026-12-27', '2026-12-28', '2026-12-29'], '2026-12-29'), 3);
assert.strictEqual(S.streakDays(['2026-12-27', '2026-12-28'], '2026-12-29'), 2, 'today not played yet keeps the streak');
assert.strictEqual(S.streakDays(['2026-12-26', '2026-12-28'], '2026-12-29'), 1);
assert.strictEqual(S.streakDays(['2026-12-31', '2027-01-01'], '2027-01-01'), 2, 'across new year');
// pinned date first
const pinned = pool.concat([{ id: 'q-travel-0099', schedule_date: '2026-11-07' }]);   // pinned question wins its date
assert.strictEqual(S.dailySet(pinned, '2026-11-07')[0].id, 'q-travel-0099');
assert.ok(!S.dailySet(pinned, '2026-11-08').some(x => x.id === 'q-travel-0099'));
// published today → joins tomorrow
const fresh = pool.concat([{ id: 'q-travel-0000', published_at: '2026-11-06T05:00:00Z' }]);
assert.deepStrictEqual(S.dailySet(fresh, '2026-11-06').map(x => x.id), day(6).map(x => x.id));
assert.ok(Array.from({ length: 13 }, (_, i) => '2026-11-' + String(7 + i).padStart(2, '0')).some(d => S.dailySet(fresh, d)[0].id === 'q-travel-0000'));
// Bangkok midnight
assert.strictEqual(S.bangkokDate(new Date('2026-11-05T16:59:00Z')), '2026-11-05');
assert.strictEqual(S.bangkokDate(new Date('2026-11-05T17:00:00Z')), '2026-11-06');

// share text
const text = S.shareText({ dateLabel: '7 พ.ย. 69', total: 3120, max: 5000, url: 'https://example.com',
  results: [{ correct: true, km: 0 }, { km: 12 }, { km: 80 }, { km: 250 }, { timeout: true }] });
assert.ok(text.includes('🎯🟩🟨🟧⬜'));
console.log(text);
const dtext = S.dailyShareText({ no: 3, dateLabel: '31 ธ.ค. 69', result: { km: 12.3, score: 776, cards: 2 }, cardsTotal: 4, streak: 3, url: 'https://example.com' });
assert.ok(dtext.startsWith('ออลไทย #3') && dtext.includes('🟩 ห่าง 12 กม.') && dtext.includes('🟦🟦⬜⬜') && dtext.includes('3 วัน'));
assert.ok(!/หล่ม|เพชรบูรณ์/.test(dtext), 'share never names the answer');
console.log(dtext);
assert.deepStrictEqual(S.rankRoom([{ n: 'a', score: 3000, timeMs: 9 }, { n: 'b', score: 3000, timeMs: 5 }, { n: 'c', score: 3100, timeMs: 50 }]).map(e => e.n), ['c', 'b', 'a']);
// typed answers
const dl = map.districts.map(d => ({ id: d.id, n: d.n, en: d.en, pn: d.p }));
const PN = { phetchabun: 'เพชรบูรณ์' }; dl.forEach(d => { d.pn = PN[d.pn] || ''; });
assert.strictEqual(S.matchDistricts(dl, 'หล่มสัก')[0].n, 'หล่มสัก');
assert.strictEqual(S.matchDistricts(dl, 'อ.หล่ม')[0].n.startsWith('หล่ม'), true);
assert.ok(S.matchDistricts(dl, 'lom sak').some(d => d.n === 'หล่มสัก'), 'English names work');
assert.ok(S.matchDistricts(dl, 'เพชรบูรณ์', 20).some(d => d.n === 'หล่มเก่า'), 'province name lists its districts');
assert.strictEqual(S.matchDistricts(dl, '').length, 0);

// ranking + nickname
assert.deepStrictEqual(S.rankDaily([{ n: 'a', score: 3000, timeMs: 30000 }, { n: 'b', score: 3000, timeMs: 20000 }, { n: 'c', score: 3500, timeMs: 50000 }]).map(e => e.n), ['c', 'b', 'a']);
assert.deepStrictEqual(S.rankUnlimited([{ n: 'a', total: 9000, rounds: 10 }, { n: 'b', total: 9000, rounds: 9 }, { n: 'c', total: 18000, rounds: 20 }]).map(e => e.n), ['c', 'a']);
assert.strictEqual(S.cleanNickname('  น้องฝน  '), 'น้องฝน'); assert.strictEqual(S.cleanNickname('ไอ้ควย'), null);

// map data: 928 districts in 77 provinces, ids unique, every question answer exists
assert.strictEqual(map.districts.length, 928);
assert.strictEqual(new Set(map.districts.map(d => d.p)).size, 77);
assert.strictEqual(new Set(map.districts.map(d => d.id)).size, 928);
const Qs = require('../data/questions.json');
for (const x of Qs.questions) assert.ok(D[x.answer], 'answer district exists for ' + x.id + ': ' + x.answer);
{ // name + province picks the right one of two same-named districts
  const L = [{ id: 'a', n: 'จอมทอง', en: 'Chom Thong', pn: 'กรุงเทพมหานคร' }, { id: 'b', n: 'จอมทอง', en: 'Chom Thong', pn: 'เชียงใหม่' }];
  assert.deepStrictEqual(S.matchDistricts(L, 'จอมทอง เชียงใหม่').map(d => d.id), ['b']);
  assert.deepStrictEqual(S.matchDistricts(L, 'อ.จอมทอง จ.เชียงใหม่').map(d => d.id), ['b']);
  assert.strictEqual(S.matchDistricts(L, 'จอมทอง').length, 2);
}
{ // province flag + places that span district lines (question.also)
  const D = {
    A1: { ll: [14.00, 100.00], p: 'pa' }, A2: { ll: [14.30, 100.00], p: 'pa' },   // same province, ~33 km apart
    B1: { ll: [14.60, 100.00], p: 'pb' }, C1: { ll: [16.00, 100.00], p: 'pc' }
  };
  const run = (q, g, extra) => S.scoreAnswer(Object.assign({ question: q, guessId: g, cardsOpened: 1, timedOut: false, districts: D }, extra || {}));
  const q1 = { answer: 'A1' };
  let r = run(q1, 'A2');
  assert.strictEqual(r.correct, false); assert.strictEqual(r.province, true); assert.strictEqual(r.near, 'A1');
  assert.ok(r.km > 30 && r.km < 36 && r.score === S.distanceBase(r.km));
  r = run(q1, 'B1'); assert.strictEqual(r.province, false);
  r = run(q1, 'A1'); assert.strictEqual(r.correct, true); assert.strictEqual(r.province, true); assert.strictEqual(r.score, 1000);
  r = run(q1, null, { timedOut: true }); assert.strictEqual(r.province, false); assert.strictEqual(r.score, 0);
  r = run(q1, 'ZZ'); assert.strictEqual(r.score, 0); assert.strictEqual(r.province, false);       // unknown district
  // also: the other side of the line counts as correct; a wrong guess is measured to the nearest one
  const q2 = { answer: 'A1', also: ['B1', 'B1', 'A1', 42, ''] };
  assert.deepStrictEqual(S.acceptedIds(q2), ['A1', 'B1']);
  r = run(q2, 'B1'); assert.strictEqual(r.correct, true); assert.strictEqual(r.near, 'B1'); assert.strictEqual(r.score, 1000);
  r = run(q2, 'C1'); assert.strictEqual(r.near, 'B1');
  assert.ok(Math.abs(r.km - S.haversineKm(D.C1.ll, D.B1.ll)) < 1e-9 && r.km < S.haversineKm(D.C1.ll, D.A1.ll));
  r = run(q2, 'A2'); assert.strictEqual(r.province, true);
  r = run({ answer: 'C1', also: ['B1'] }, 'A2'); assert.strictEqual(r.province, false);
  assert.strictEqual(S.acceptedIds({ answer: 'x', also: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }).length, 1 + S.ALSO_MAX);
  // share text says ถูกจังหวัด without naming it
  const t = S.dailyShareText({ no: 3, dateLabel: '31 ธ.ค.', result: { correct: false, province: true, km: 33.4, score: 800, cards: 1 }, cardsTotal: 4, streak: 0, url: '' });
  assert.ok(t.includes('🟩') === false && t.includes('🟨 ถูกจังหวัด ✓ ห่าง 33 กม. · 800/1,000'), t);
}
console.log('ALL TESTS PASSED');
