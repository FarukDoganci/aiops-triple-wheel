// Unit tests for the pure exam logic. Run with:  node --test tests/
// No dependencies – uses the Node.js built-in test runner.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CONFIG, Logic, Animator } = require('../app.js');

/** Deterministic PRNG (mulberry32) for reproducible statistical tests. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = Array.from({ length: 30 }, (_, i) => `Student ${String(i + 1).padStart(2, '0')} Test`);

function exam(opts = {}) {
  return Logic.createExam({
    names: opts.names || NAMES,
    presentFlags: opts.presentFlags,
    topics: opts.topics || [...CONFIG.defaultTopics],
    settings: opts.settings,
    now: '2026-12-08T08:00:00.000Z',
  });
}

/** Draw a value the way the UI does: segments → pick → set. */
function draw(state, key, rand) {
  const segs = Logic.buildSegments(Logic.optionsFor(state, key));
  if (!segs.length) return null;
  const seg = segs[Logic.pickIndex(segs, rand())];
  Logic.noteRespin(state, key);
  Logic.setDraw(state, key, seg.id);
  return seg.id;
}

function playRound(state, rand) {
  draw(state, 'presenter', rand);
  draw(state, 'topic', rand);
  draw(state, 'questioner', rand);
  return Logic.completeRound(state, '2026-12-08T09:00:00.000Z');
}

/* ------------------------------------------------------------------ */

test('parseNames cleans whitespace, ignores blank lines and finds duplicates', () => {
  const { names, duplicates } = Logic.parseNames('  Anna   Keller \r\n\n\tLuca\tMeier\nanna keller\n  \nZoë Brunner \n');
  assert.deepEqual(names, ['Anna Keller', 'Luca Meier', 'anna keller', 'Zoë Brunner']);
  assert.deepEqual(duplicates, ['Anna Keller']);
  assert.deepEqual(Logic.uniqueNames(names), ['Anna Keller', 'Luca Meier', 'Zoë Brunner']);
});

test('createExam rejects duplicates and too few students', () => {
  assert.throws(() => exam({ names: ['A B', 'a  b', 'C D'] }), /doppelt/i);
  assert.throws(() => exam({ names: ['Only One'] }), /mindestens/);
  const s = exam({ presentFlags: NAMES.map((_, i) => i !== 3) });
  assert.equal(s.students.length, 30);
  assert.equal(s.attendance[1].length, 29);
  assert.equal(new Set(s.students.map((x) => x.id)).size, 30);
});

test('shortLabels are unique and fall back to the full name', () => {
  const labels = Logic.shortLabels([
    { id: 'a', name: 'Anna Keller' },
    { id: 'b', name: 'Anna Kunz' },
    { id: 'c', name: 'Luca Meier' },
    { id: 'd', name: 'Madonna' },
  ]);
  assert.equal(labels.get('a'), 'Anna Keller');
  assert.equal(labels.get('b'), 'Anna Kunz');
  assert.equal(labels.get('c'), 'Luca M.');
  assert.equal(labels.get('d'), 'Madonna');
});

test('wrapLabel wraps and truncates', () => {
  assert.deepEqual(Logic.wrapLabel('Supply Chain Vulnerability', 13, 3), ['Supply Chain', 'Vulnerability']);
  assert.deepEqual(Logic.wrapLabel('Supply Chain Vulnerability', 13, 1), ['Supply Chain…']);
  assert.deepEqual(Logic.wrapLabel('Abcdefghijklmnopqrstuvwxyz', 8, 1), ['Abcdefg…']);
});

test('questioner weight follows the configured formula and is never zero for eligible students', () => {
  const s = exam();
  const rand = seeded(1);
  for (let i = 0; i < 12; i++) playRound(s, rand);
  const d = Logic.derive(s);
  const presenterId = Logic.presenterOptions(s, d)[0].id;
  for (const st of s.students) {
    const w = Logic.questionerWeight(s, d, st.id, presenterId);
    if (st.id === presenterId) {
      assert.equal(w, 0);
      continue;
    }
    const expected = (1 / 2 ** d.q.get(st.id).total) * (d.presentedRound.has(st.id) ? 1.5 : 1);
    assert.ok(Math.abs(w - expected) < 1e-12);
    assert.ok(w > 0, 'present, non-presenting students always have a positive weight');
  }
  // absent students get weight 0
  Logic.setAttendance(s, s.students[0].id, false);
  assert.equal(Logic.questionerWeight(s, Logic.derive(s), s.students[0].id, presenterId), 0);
});

test('custom weight factors are applied', () => {
  const s = exam({ settings: { questionWeightFactor: 3, presentationBonus: 2 } });
  s.history.push({ round: 1, day: 1, mode: 'guided', presenterId: 's01', topicId: 't1', questionerId: 's02', respins: { presenter: 0, topic: 0, questioner: 0 }, completedAt: 'x' });
  const d = Logic.derive(s);
  assert.equal(Logic.questionerWeight(s, d, 's01', null), 2); // presented, 0 questions
  assert.ok(Math.abs(Logic.questionerWeight(s, d, 's02', null) - 1 / 3) < 1e-12); // 1 question, not presented
  assert.equal(Logic.questionerWeight(s, d, 's03', null), 1);
});

test('segments cover exactly 360° and are proportional to the weights', () => {
  const opts = [
    { id: 'a', weight: 1 },
    { id: 'b', weight: 0.5 },
    { id: 'c', weight: 1.5 },
    { id: 'x', weight: 0 },
  ];
  const segs = Logic.buildSegments(opts);
  assert.equal(segs.length, 3, 'zero-weight options are not shown');
  assert.equal(segs[0].start, 0);
  assert.equal(segs[2].end, 360);
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].start, segs[i - 1].end);
  assert.ok(Math.abs(segs[0].end - segs[0].start - 120) < 1e-9);
  assert.ok(Math.abs(segs[1].end - segs[1].start - 60) < 1e-9);
  assert.ok(Math.abs(segs[2].end - segs[2].start - 180) < 1e-9);
});

test('the landing position always shows the drawn segment under the pointer', () => {
  const rand = seeded(42);
  for (let trial = 0; trial < 20000; trial++) {
    const n = 1 + Math.floor(rand() * 40);
    const segs = Logic.buildSegments(Array.from({ length: n }, (_, i) => ({ id: `o${i}`, weight: 0.05 + rand() * 3 })));
    const idx = Logic.pickIndex(segs, rand());
    const pointer = [-90, 30, 150][trial % 3];
    const from = rand() * 720 - 360;
    const landing = Logic.landingAngle(segs[idx], rand());
    const to = Logic.targetRotation(from, pointer, landing, 5 + (trial % 3));
    assert.ok(to - from >= 5 * 360, 'wheel turns at least the configured number of turns');
    assert.equal(Logic.indexAtPointer(segs, to, pointer), idx);
    assert.equal(Logic.indexAtPointer(segs, Logic.mod(to, 360), pointer), idx);
  }
});

test('Monte Carlo: observed frequencies match the segment probabilities', () => {
  const rand = seeded(7);
  const weights = [1.5, 1.5, 1, 1, 0.5, 0.25, 0.75, 0.125];
  const segs = Logic.buildSegments(weights.map((w, i) => ({ id: String(i), weight: w })));
  const N = 200000;
  const counts = new Array(weights.length).fill(0);
  for (let i = 0; i < N; i++) counts[Logic.pickIndex(segs, rand())] += 1;
  segs.forEach((s, i) => {
    const expected = s.p * N;
    const sd = Math.sqrt(N * s.p * (1 - s.p));
    assert.ok(Math.abs(counts[i] - expected) < 5 * sd, `segment ${i}: ${counts[i]} vs ${expected.toFixed(0)}`);
  });
});

test('crypto RNG yields values in [0, 1)', () => {
  for (let i = 0; i < 10000; i++) {
    const u = Logic.rng();
    assert.ok(u >= 0 && u < 1);
  }
});

test('every student presents exactly once; presenters stay in the questioner pool', () => {
  const s = exam();
  const rand = seeded(3);
  for (let i = 0; i < 30; i++) playRound(s, rand);
  const presenters = s.history.map((r) => r.presenterId);
  assert.equal(new Set(presenters).size, 30);
  assert.equal(Logic.phase(s), 'allPresented');
  assert.equal(Logic.presenterOptions(s).length, 0);
  const qPool = Logic.questionerOptions(s, Logic.derive(s), null);
  assert.equal(qPool.length, 30, 'everyone remains a possible questioner');
  for (const r of s.history) assert.notEqual(r.questionerId, r.presenterId);
});

test('topics are balanced in cycles and never repeat back-to-back', () => {
  const s = exam();
  const rand = seeded(11);
  for (let i = 0; i < 30; i++) {
    playRound(s, rand);
    const counts = s.topics.map((t) => s.history.filter((r) => r.topicId === t.id).length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `balanced after round ${i + 1}: ${counts}`);
  }
  for (let i = 1; i < s.history.length; i++) assert.notEqual(s.history[i].topicId, s.history[i - 1].topicId);
  // 30 rounds, 5 topics → exactly 6 each
  for (const t of s.topics) assert.equal(s.history.filter((r) => r.topicId === t.id).length, 6);
});

test('single topic still works (no back-to-back exclusion possible)', () => {
  const s = exam({ topics: ['Only Topic'] });
  const rand = seeded(5);
  playRound(s, rand);
  assert.equal(Logic.topicOptions(s).length, 1);
  playRound(s, rand);
  assert.equal(s.history[1].topicId, 't1');
});

test('phase is derived from the open round (guided flow)', () => {
  const s = exam();
  const rand = seeded(9);
  assert.equal(Logic.phase(s), 'ready');
  draw(s, 'presenter', rand);
  assert.equal(Logic.phase(s), 'ready');
  draw(s, 'topic', rand);
  assert.equal(Logic.phase(s), 'presenting');
  assert.equal(Logic.canComplete(s), false);
  const q = draw(s, 'questioner', rand);
  assert.notEqual(q, s.currentRound.presenterId);
  assert.equal(Logic.phase(s), 'discussion');
  assert.equal(Logic.canComplete(s), true);
  Logic.completeRound(s);
  assert.equal(Logic.phase(s), 'ready');
  assert.equal(s.currentRound, null);
});

test('statistics are only updated on completeRound', () => {
  const s = exam();
  const rand = seeded(10);
  draw(s, 'presenter', rand);
  draw(s, 'topic', rand);
  const q = draw(s, 'questioner', rand);
  const d = Logic.derive(s);
  assert.equal(d.presentedRound.size, 0);
  assert.equal(d.q.get(q).total, 0);
  Logic.completeRound(s);
  const d2 = Logic.derive(s);
  assert.equal(d2.presentedRound.size, 1);
  assert.equal(d2.q.get(q).total, 1);
});

test('guided presenter change clears the questioner; free mode only on collision', () => {
  const s = exam();
  const rand = seeded(12);
  draw(s, 'presenter', rand);
  draw(s, 'topic', rand);
  draw(s, 'questioner', rand);
  Logic.setDraw(s, 'presenter', 's05');
  assert.equal(s.currentRound.questionerId, null);

  s.settings.mode = 'free';
  Logic.setDraw(s, 'questioner', 's07');
  Logic.setDraw(s, 'presenter', 's06');
  assert.equal(s.currentRound.questionerId, 's07', 'still valid → kept');
  Logic.setDraw(s, 'presenter', 's07');
  assert.equal(s.currentRound.questionerId, null, 'collision → cleared');
});

test('free mode: a locked questioner is excluded from the presenter pool', () => {
  const s = exam({ settings: { mode: 'free' } });
  Logic.setDraw(s, 'presenter', 's01');
  Logic.setDraw(s, 'questioner', 's02');
  Logic.setLock(s, 'questioner', true);
  const ids = Logic.presenterOptions(s).map((o) => o.id);
  assert.ok(!ids.includes('s02'));
  assert.ok(ids.includes('s01'));
});

test('re-spins are counted and stored in the history', () => {
  const s = exam();
  const rand = seeded(13);
  draw(s, 'presenter', rand);
  draw(s, 'presenter', rand);
  draw(s, 'topic', rand);
  draw(s, 'questioner', rand);
  const r = Logic.completeRound(s);
  assert.equal(r.respins.presenter, 1);
  assert.equal(r.respins.topic, 0);
});

test('attendance: absent students are excluded; open round is revalidated', () => {
  const s = exam();
  Logic.setDraw(s, 'presenter', 's03');
  Logic.setDraw(s, 'topic', 't1');
  Logic.setDraw(s, 'questioner', 's04');
  const cleared = Logic.setAttendance(s, 's03', false);
  assert.deepEqual(cleared, ['presenter', 'questioner']);
  assert.ok(!Logic.presenterOptions(s).some((o) => o.id === 's03'));
  assert.ok(!Logic.questionerOptions(s).some((o) => o.id === 's03'));
  assert.equal(Logic.phase(s), 'ready');
});

test('undo removes the last round and recomputes statistics', () => {
  const s = exam();
  const rand = seeded(14);
  playRound(s, rand);
  const before = JSON.stringify(Logic.buildExport(s, 'T'));
  const r = playRound(s, rand);
  draw(s, 'presenter', rand);
  const undone = Logic.undoLastRound(s);
  assert.equal(undone.round, r.round);
  assert.equal(s.currentRound, null);
  assert.equal(JSON.stringify(Logic.buildExport(s, 'T')), before);
});

test('multi-day: attendance per day, cumulative statistics', () => {
  const s = exam();
  const rand = seeded(15);
  for (let i = 0; i < 14; i++) playRound(s, rand);
  assert.throws(() => Logic.startNextDay(s, []), /aktuellen Tag/);
  draw(s, 'topic', rand); // topic only – end day allowed, round discarded
  Logic.endDay(s);
  assert.equal(Logic.phase(s), 'dayEnded');
  assert.equal(s.currentRound, null);
  const day2 = s.students.slice(0, 25).map((x) => x.id);
  Logic.startNextDay(s, day2);
  assert.equal(s.currentDay, 2);
  assert.deepEqual(s.attendance[2], day2);
  assert.equal(s.attendance[1].length, 30);
  const d = Logic.derive(s);
  assert.equal(d.presentedRound.size, 14, 'presentations carry over');
  for (const o of Logic.presenterOptions(s, d)) assert.ok(day2.includes(o.id));
  while (Logic.phase(s) !== 'allPresented') playRound(s, rand);
  const presented = Logic.derive(s).presentedRound;
  const absentNotPresented = s.students.filter((x) => !presented.has(x.id));
  for (const x of absentNotPresented) assert.ok(!day2.includes(x.id));
  assert.ok(s.history.some((r) => r.day === 2));
});

test('ending a day with an open presenter is refused', () => {
  const s = exam();
  Logic.setDraw(s, 'presenter', 's01');
  assert.throws(() => Logic.endDay(s), /offene Runde/);
});

test('export → import round trip restores an identical state', () => {
  const s = exam();
  const rand = seeded(16);
  for (let i = 0; i < 9; i++) playRound(s, rand);
  Logic.endDay(s);
  Logic.startNextDay(s, s.students.slice(2).map((x) => x.id));
  for (let i = 0; i < 4; i++) playRound(s, rand);
  draw(s, 'presenter', rand);
  draw(s, 'topic', rand);
  const exported = JSON.parse(JSON.stringify(Logic.buildExport(s, 'T')));
  const res = Logic.validateSession(exported);
  assert.ok(res.ok, res.errors && res.errors.join('\n'));
  assert.equal(JSON.stringify(Logic.buildExport(res.state, 'T')), JSON.stringify(Logic.buildExport(s, 'T')));
  assert.equal(Logic.phase(res.state), 'presenting');
});

test('import rejects corrupt or inconsistent files', () => {
  const s = exam();
  const rand = seeded(17);
  for (let i = 0; i < 3; i++) playRound(s, rand);
  const good = () => JSON.parse(JSON.stringify(Logic.buildExport(s, 'T')));
  const reject = (mutate, pattern) => {
    const x = good();
    mutate(x);
    const res = Logic.validateSession(x);
    assert.equal(res.ok, false);
    if (pattern) assert.ok(res.errors.some((e) => pattern.test(e)), res.errors.join(' | '));
  };
  assert.equal(Logic.validateSession(null).ok, false);
  assert.equal(Logic.validateSession([]).ok, false);
  reject((x) => (x.schemaVersion = 99), /Schema/);
  reject((x) => (x.settings.questionWeightFactor = 0), /questionWeightFactor/);
  reject((x) => (x.students[1].id = x.students[0].id), /doppelte ID/);
  reject((x) => (x.history[1].presenterId = x.history[0].presenterId), /doppelt präsentiert/);
  reject((x) => (x.history[0].questionerId = x.history[0].presenterId), /fragende/);
  reject((x) => (x.history[2].round = 7), /Rundennummer/);
  reject((x) => (x.history[0].topicId = 'nope'), /unbekanntes Thema/);
  reject((x) => x.attendance[1].push('ghost'), /unbekannte Person/);
  reject((x) => (x.currentRound = { presenterId: x.history[0].presenterId }), /präsentierende/);
  reject((x) => (x.currentRound = { presenterId: null, questionerId: 's01' }), /fragende/);
  reject((x) => (x.currentDay = 3), /currentDay/);
});

test('CSV export (German headers) is Excel-friendly and escapes dangerous cells', () => {
  const s = exam({ names: ['=HYPERLINK("x")', 'Anna "Annie" Keller', 'Luca; Meier', 'Zoë Brunner'] });
  playRound(s, seeded(18));
  const csv = Logic.buildCsv(s);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).trim().split('\r\n');
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith('Name;Anwesend Tag 1;Anwesend Tag 2;Präsentiert;Präsentationstag'));
  assert.ok(lines[1].startsWith(`"'=HYPERLINK(""x"")"`));
  assert.ok(lines[2].startsWith('"Anna ""Annie"" Keller"'));
  assert.ok(lines[3].startsWith('"Luca; Meier"'));
  assert.ok(csv.includes('Zoë Brunner'));
});

test('easing curve is monotonic from 0 to 1', () => {
  const ease = Animator.cubicBezier(0.3, 0, 0.08, 1);
  let prev = 0;
  for (let i = 0; i <= 1000; i++) {
    const v = ease(i / 1000);
    assert.ok(v >= prev - 1e-9);
    prev = v;
  }
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
});
