/* =====================================================================
 * AI Ops – Triple Wheel Examination
 * Plain HTML/CSS/JavaScript. No dependencies, no storage, no network.
 * The complete exam state lives in memory and is exported manually.
 *
 * Sections
 *   1. Config
 *   2. Logic      – pure functions (no DOM), unit-tested with node --test
 *   3. View       – SVG construction and rendering of the wheel machine
 *   4. Animator   – requestAnimationFrame rotation with easing
 *   5. Sound      – synthesised mechanical clicks (Web Audio)
 *   6. App        – UI controller, dialogs, session files
 * ===================================================================== */
'use strict';

/* ---------------------------------------------------------------------
 * 1. Config
 * ------------------------------------------------------------------- */
const CONFIG = Object.freeze({
  schemaVersion: 1,
  appId: 'aiops-triple-wheel',
  defaultTopics: Object.freeze([
    'DevOps Local',
    'DevOps Cloud',
    'Azure ML',
    'Guardrails & Redaction',
    'Supply Chain Vulnerability',
  ]),
  defaults: Object.freeze({
    mode: 'guided',
    questionWeightFactor: 2,
    presentationBonus: 1.5,
    sound: true,
    numberOfDays: 2,
  }),
  limits: Object.freeze({
    questionWeightFactor: [1, 4],
    presentationBonus: [1, 3],
    numberOfDays: [1, 5],
    students: [2, 300],
    topics: [1, 20],
    nameLength: 120,
  }),
  maxFileBytes: 2 * 1024 * 1024,
});

/* ---------------------------------------------------------------------
 * 2. Logic – pure exam logic
 * ------------------------------------------------------------------- */
const Logic = (() => {
  const WHEELS = ['presenter', 'topic', 'questioner'];
  const FIELD = { presenter: 'presenterId', topic: 'topicId', questioner: 'questionerId' };
  const MODES = ['guided', 'free'];

  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Uniform float in [0, 1) with 53 bits from the Web Crypto API. */
  function rng() {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const a = new Uint32Array(2);
      c.getRandomValues(a);
      return (a[0] * 2097152 + (a[1] >>> 11)) / 9007199254740992;
    }
    return Math.random();
  }

  /* ---------- names & parsing ---------- */

  function cleanName(s) {
    return String(s ?? '')
      .replace(/[\u0000-\u001F\u007F  -​ 　﻿]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function nameKey(s) {
    return cleanName(s).normalize('NFC').toLocaleLowerCase('de-CH');
  }

  /** Parse pasted text: one name per line; blank lines ignored, whitespace cleaned. */
  function parseNames(text) {
    const names = String(text ?? '')
      .split(/\r\n|\r|\n/)
      .map(cleanName)
      .filter(Boolean);
    const counts = new Map();
    for (const n of names) counts.set(nameKey(n), (counts.get(nameKey(n)) || 0) + 1);
    const duplicates = [];
    const seen = new Set();
    for (const n of names) {
      const k = nameKey(n);
      if (counts.get(k) > 1 && !seen.has(k)) {
        seen.add(k);
        duplicates.push(n);
      }
    }
    return { names, duplicates };
  }

  function uniqueNames(names) {
    const seen = new Set();
    return names.filter((n) => {
      const k = nameKey(n);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  /** Short wheel labels: "Anna K." – falls back to the full name when ambiguous. */
  function shortLabels(students) {
    const shorts = new Map();
    const counts = new Map();
    for (const s of students) {
      const parts = s.name.split(' ');
      const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1].charAt(0)}.` : s.name;
      shorts.set(s.id, short);
      const k = nameKey(short);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const s of students) {
      if (counts.get(nameKey(shorts.get(s.id))) > 1) shorts.set(s.id, s.name);
    }
    return shorts;
  }

  /** Greedy word wrap for wheel labels with ellipsis. */
  function wrapLabel(text, maxChars, maxLines) {
    const cut = (w) => (w.length > maxChars ? w.slice(0, Math.max(1, maxChars - 1)) + '…' : w);
    const words = String(text).split(' ').filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
      const candidate = line ? `${line} ${w}` : w;
      if (candidate.length <= maxChars) line = candidate;
      else {
        if (line) lines.push(line);
        line = w;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines) return lines.map(cut);
    const kept = lines.slice(0, maxLines);
    const last = kept[maxLines - 1];
    kept[maxLines - 1] = last.length >= maxChars ? last.slice(0, maxChars - 1) + '…' : last + '…';
    return kept.map(cut);
  }

  /* ---------- state construction ---------- */

  function normalizeSettings(s = {}) {
    const L = CONFIG.limits;
    const D = CONFIG.defaults;
    const num = (v, def, [lo, hi]) => {
      const n = Number(v);
      return Number.isFinite(n) ? clamp(n, lo, hi) : def;
    };
    return {
      mode: MODES.includes(s.mode) ? s.mode : D.mode,
      questionWeightFactor: num(s.questionWeightFactor, D.questionWeightFactor, L.questionWeightFactor),
      presentationBonus: num(s.presentationBonus, D.presentationBonus, L.presentationBonus),
      sound: s.sound !== false,
      numberOfDays: Math.round(num(s.numberOfDays, D.numberOfDays, L.numberOfDays)),
    };
  }

  function emptyRound() {
    return {
      presenterId: null,
      topicId: null,
      questionerId: null,
      locks: { presenter: false, topic: false, questioner: false },
      respins: { presenter: 0, topic: 0, questioner: 0 },
    };
  }

  function createExam({ names, presentFlags, topics, settings, now = new Date().toISOString() }) {
    const clean = names.map(cleanName).filter(Boolean);
    const [minS, maxS] = CONFIG.limits.students;
    if (clean.length < minS) throw new Error(`At least ${minS} students are required.`);
    if (clean.length > maxS) throw new Error(`At most ${maxS} students are supported.`);
    if (parseNames(clean.join('\n')).duplicates.length) throw new Error('The student list contains duplicate names.');
    if (clean.some((n) => n.length > CONFIG.limits.nameLength)) throw new Error('A student name is too long.');
    const topicNames = topics.map(cleanName).filter(Boolean);
    if (!topicNames.length) throw new Error('At least one topic is required.');
    if (uniqueNames(topicNames).length !== topicNames.length) throw new Error('Topic names must be unique.');
    const width = Math.max(2, String(clean.length).length);
    const students = clean.map((name, i) => ({ id: 's' + String(i + 1).padStart(width, '0'), name }));
    return {
      schemaVersion: CONFIG.schemaVersion,
      createdAt: now,
      settings: normalizeSettings({ ...CONFIG.defaults, ...(settings || {}) }),
      students,
      topics: topicNames.map((name, i) => ({ id: 't' + (i + 1), name })),
      currentDay: 1,
      dayStatus: 'active',
      attendance: { 1: students.filter((_, i) => !presentFlags || presentFlags[i] !== false).map((s) => s.id) },
      history: [],
      currentRound: null,
    };
  }

  /* ---------- derived statistics (never stored) ---------- */

  function derive(state) {
    const presentedRound = new Map();
    const q = new Map(state.students.map((s) => [s.id, { total: 0, byDay: {} }]));
    const topicCounts = new Map(state.topics.map((t) => [t.id, 0]));
    for (const r of state.history) {
      presentedRound.set(r.presenterId, r);
      if (r.questionerId && q.has(r.questionerId)) {
        const e = q.get(r.questionerId);
        e.total += 1;
        e.byDay[r.day] = (e.byDay[r.day] || 0) + 1;
      }
      topicCounts.set(r.topicId, (topicCounts.get(r.topicId) || 0) + 1);
    }
    const last = state.history[state.history.length - 1];
    return {
      presentedRound,
      q,
      topicCounts,
      present: new Set(state.attendance[state.currentDay] || []),
      lastTopicId: last ? last.topicId : null,
      short: shortLabels(state.students),
      studentById: new Map(state.students.map((s) => [s.id, s])),
      topicById: new Map(state.topics.map((t) => [t.id, t])),
    };
  }

  /* ---------- selection pools ---------- */

  /** Presenter: uniform among present students who have not presented yet. */
  function presenterOptions(state, d = derive(state)) {
    const cr = state.currentRound;
    // Free mode: a locked questioner can never become the presenter.
    const blocked = state.settings.mode === 'free' && cr && cr.locks.questioner && cr.questionerId ? cr.questionerId : null;
    return state.students
      .filter((s) => d.present.has(s.id) && !d.presentedRound.has(s.id) && s.id !== blocked)
      .map((s) => ({ id: s.id, label: s.name, short: d.short.get(s.id), weight: 1 }));
  }

  /** Questioner weight: 1 / factor^questions × (bonus if already presented). */
  function questionerWeight(state, d, studentId, presenterId) {
    if (!d.present.has(studentId) || studentId === presenterId) return 0;
    const { questionWeightFactor: f, presentationBonus: b } = state.settings;
    const count = d.q.get(studentId)?.total || 0;
    return (1 / f ** count) * (d.presentedRound.has(studentId) ? b : 1);
  }

  function questionerOptions(state, d = derive(state), presenterId = state.currentRound?.presenterId ?? null) {
    return state.students
      .map((s) => ({ id: s.id, label: s.name, short: d.short.get(s.id), weight: questionerWeight(state, d, s.id, presenterId) }))
      .filter((o) => o.weight > 0);
  }

  /**
   * Topic: uniform among the least-frequently drawn topics ("deck" principle:
   * every topic once per cycle). At a cycle boundary the topic of the previous
   * round is skipped, so the same topic never appears twice in a row.
   */
  function topicCandidates(state, d = derive(state)) {
    const counts = state.topics.map((t) => d.topicCounts.get(t.id) || 0);
    const min = Math.min(...counts);
    let cands = state.topics.filter((_, i) => counts[i] === min);
    if (cands.length > 1 && d.lastTopicId) cands = cands.filter((t) => t.id !== d.lastTopicId);
    return cands;
  }

  function topicOptions(state, d = derive(state)) {
    return topicCandidates(state, d).map((t) => ({ id: t.id, label: t.name, short: t.name, weight: 1 }));
  }

  function optionsFor(state, key, d = derive(state)) {
    if (key === 'presenter') return presenterOptions(state, d);
    if (key === 'topic') return topicOptions(state, d);
    return questionerOptions(state, d);
  }

  function questionerProbabilities(state, d = derive(state), presenterId = state.currentRound?.presenterId ?? null) {
    const opts = questionerOptions(state, d, presenterId);
    const total = opts.reduce((a, o) => a + o.weight, 0);
    return new Map(opts.map((o) => [o.id, total > 0 ? o.weight / total : 0]));
  }

  /* ---------- wheel geometry & drawing ---------- */

  /** Segments whose angular size equals the selection probability exactly. */
  function buildSegments(options) {
    const opts = options.filter((o) => o.weight > 0);
    const total = opts.reduce((a, o) => a + o.weight, 0);
    if (!(total > 0)) return [];
    let acc = 0;
    return opts.map((o, i) => {
      const p = o.weight / total;
      const start = acc * 360;
      acc += p;
      const end = i === opts.length - 1 ? 360 : acc * 360;
      return { ...o, p, start, end };
    });
  }

  /** Map a uniform u ∈ [0,1) to the segment that covers angle u·360. */
  function pickIndex(segments, u) {
    const a = clamp(u, 0, 0.999999999999) * 360;
    for (let i = 0; i < segments.length; i++) if (a >= segments[i].start && a < segments[i].end) return i;
    return segments.length - 1;
  }

  /** Landing angle well inside the winning segment (never on a border). */
  function landingAngle(seg, v) {
    return seg.start + (seg.end - seg.start) * (0.15 + 0.7 * clamp(v, 0, 1));
  }

  /** Clockwise target rotation so that the landing angle ends under the pointer. */
  function targetRotation(current, pointerAngle, landing, turns) {
    return current + 360 * turns + mod(pointerAngle - landing - current, 360);
  }

  /** Which segment lies under the pointer for a given rotation. */
  function indexAtPointer(segments, rotation, pointerAngle) {
    const local = mod(pointerAngle - rotation, 360);
    for (let i = 0; i < segments.length; i++) if (local >= segments[i].start && local < segments[i].end) return i;
    return segments.length ? segments.length - 1 : -1;
  }

  /* ---------- state machine ---------- */

  /** Exam phase, derived from the open round (never stored). */
  function phase(state, d = derive(state)) {
    if (state.dayStatus === 'ended') return 'dayEnded';
    const cr = state.currentRound || emptyRound();
    if (!cr.presenterId || !cr.topicId) {
      if (!cr.presenterId && presenterOptions(state, d).length === 0) return 'allPresented';
      return 'ready';
    }
    if (!cr.questionerId) return 'presenting';
    return 'discussion';
  }

  function canComplete(state, d = derive(state)) {
    const cr = state.currentRound;
    if (!cr || !cr.presenterId || !cr.topicId || state.dayStatus === 'ended') return false;
    return Boolean(cr.questionerId) || questionerOptions(state, d, cr.presenterId).length === 0;
  }

  function ensureRound(state) {
    if (!state.currentRound) state.currentRound = emptyRound();
    return state.currentRound;
  }

  /** Count a re-spin when a wheel that already has a value is spun again. */
  function noteRespin(state, key) {
    const cr = state.currentRound;
    if (cr && cr[FIELD[key]]) cr.respins[key] += 1;
  }

  /** Store a drawn value and keep the round consistent. */
  function setDraw(state, key, id) {
    const cr = ensureRound(state);
    cr[FIELD[key]] = id;
    if (key === 'presenter' && (state.settings.mode === 'guided' || cr.questionerId === id)) {
      cr.questionerId = null;
      cr.locks.questioner = false;
    }
  }

  function setLock(state, key, locked) {
    const cr = ensureRound(state);
    cr.locks[key] = Boolean(locked) && Boolean(cr[FIELD[key]]);
  }

  /** Clear values that became invalid (attendance change, mode switch …). */
  function revalidateRound(state) {
    const cr = state.currentRound;
    if (!cr) return [];
    const d = derive(state);
    const cleared = [];
    const clear = (key) => {
      if (cr[FIELD[key]]) cleared.push(key);
      cr[FIELD[key]] = null;
      cr.locks[key] = false;
    };
    if (cr.presenterId && (!d.present.has(cr.presenterId) || d.presentedRound.has(cr.presenterId))) {
      clear('presenter');
    }
    if (cr.topicId && !d.topicById.has(cr.topicId)) clear('topic');
    if (cr.questionerId) {
      const invalid = !d.present.has(cr.questionerId) || cr.questionerId === cr.presenterId || !cr.presenterId;
      const guidedOrder = state.settings.mode === 'guided' && !cr.topicId;
      if (invalid || guidedOrder) clear('questioner');
    }
    if (state.settings.mode === 'guided') cr.locks = { presenter: false, topic: false, questioner: false };
    return cleared;
  }

  function completeRound(state, now = new Date().toISOString()) {
    const d = derive(state);
    if (!canComplete(state, d)) throw new Error('The round is not complete yet.');
    const cr = state.currentRound;
    if (!d.present.has(cr.presenterId) || d.presentedRound.has(cr.presenterId)) throw new Error('Invalid presenter.');
    if (cr.questionerId && (cr.questionerId === cr.presenterId || !d.present.has(cr.questionerId))) {
      throw new Error('Invalid questioner.');
    }
    const round = {
      round: state.history.length + 1,
      day: state.currentDay,
      mode: state.settings.mode,
      presenterId: cr.presenterId,
      topicId: cr.topicId,
      questionerId: cr.questionerId || null,
      respins: { ...cr.respins },
      completedAt: now,
    };
    state.history.push(round);
    state.currentRound = null;
    return round;
  }

  function undoLastRound(state) {
    if (!state.history.length) throw new Error('There is no completed round to undo.');
    state.currentRound = null;
    const r = state.history.pop();
    // Undoing the last round of an ended day re-opens that day.
    if (state.dayStatus === 'ended' && r.day === state.currentDay) state.dayStatus = 'active';
    return r;
  }

  function discardRound(state) {
    state.currentRound = null;
  }

  function setAttendance(state, studentId, present, day = state.currentDay) {
    const set = new Set(state.attendance[day] || []);
    if (present) set.add(studentId);
    else set.delete(studentId);
    state.attendance[day] = state.students.filter((s) => set.has(s.id)).map((s) => s.id);
    return day === state.currentDay ? revalidateRound(state) : [];
  }

  function endDay(state) {
    if (state.dayStatus === 'ended') return;
    if (state.currentRound && state.currentRound.presenterId) throw new Error('Complete or discard the open round first.');
    state.currentRound = null;
    state.dayStatus = 'ended';
  }

  function resumeDay(state) {
    state.dayStatus = 'active';
  }

  function startNextDay(state, presentIds) {
    if (state.dayStatus !== 'ended') throw new Error('End the current day first.');
    const set = new Set(presentIds);
    state.currentDay += 1;
    state.settings.numberOfDays = Math.max(state.settings.numberOfDays, state.currentDay);
    state.attendance[state.currentDay] = state.students.filter((s) => set.has(s.id)).map((s) => s.id);
    state.dayStatus = 'active';
    state.currentRound = null;
  }

  function daySummary(state, day = state.currentDay) {
    const d = derive(state);
    const name = (id) => d.studentById.get(id)?.name ?? id;
    const rounds = state.history.filter((r) => r.day === day);
    return {
      day,
      rounds: rounds.length,
      presentedToday: rounds.map((r) => name(r.presenterId)),
      presentedTotal: d.presentedRound.size,
      total: state.students.length,
      presentToday: (state.attendance[day] || []).length,
      notPresented: state.students.filter((s) => !d.presentedRound.has(s.id)).map((s) => s.name),
      questionsToday: rounds.filter((r) => r.questionerId).length,
      noQuestionYet: state.students.filter((s) => d.q.get(s.id).total === 0).map((s) => s.name),
    };
  }

  /* ---------- export / import ---------- */

  function buildExport(state, now = new Date().toISOString()) {
    const d = derive(state);
    return {
      app: CONFIG.appId,
      schemaVersion: CONFIG.schemaVersion,
      exportedAt: now,
      createdAt: state.createdAt,
      settings: { ...state.settings },
      students: state.students.map((s) => ({ ...s })),
      topics: state.topics.map((t) => ({ ...t })),
      currentDay: state.currentDay,
      dayStatus: state.dayStatus,
      attendance: JSON.parse(JSON.stringify(state.attendance)),
      history: state.history.map((r) => ({ ...r, respins: { ...r.respins } })),
      currentRound: state.currentRound ? JSON.parse(JSON.stringify(state.currentRound)) : null,
      // Human-readable snapshot. Ignored on import – statistics are recomputed from the history.
      derived: {
        students: state.students.map((s) => {
          const r = d.presentedRound.get(s.id);
          return {
            id: s.id,
            name: s.name,
            presented: Boolean(r),
            presentationDay: r ? r.day : null,
            presentationRound: r ? r.round : null,
            topic: r ? d.topicById.get(r.topicId)?.name ?? null : null,
            questionsByDay: { ...d.q.get(s.id).byDay },
            questionsTotal: d.q.get(s.id).total,
          };
        }),
        topicCounts: Object.fromEntries(state.topics.map((t) => [t.name, d.topicCounts.get(t.id) || 0])),
      },
    };
  }

  function validateSession(raw) {
    const errors = [];
    const fail = (m) => errors.push(m);
    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
    const isInt = (v) => Number.isInteger(v);

    if (!isObj(raw)) return { ok: false, errors: ['The file does not contain a session object.'] };
    if (raw.schemaVersion !== CONFIG.schemaVersion) {
      return { ok: false, errors: [`Unsupported schema version: ${String(raw.schemaVersion)}.`] };
    }

    // settings
    const s = raw.settings;
    if (!isObj(s)) fail('Settings are missing.');
    else {
      const L = CONFIG.limits;
      if (!MODES.includes(s.mode)) fail('settings.mode is invalid.');
      for (const k of ['questionWeightFactor', 'presentationBonus']) {
        if (typeof s[k] !== 'number' || !(s[k] >= L[k][0] && s[k] <= L[k][1])) fail(`settings.${k} is out of range.`);
      }
      if (typeof s.sound !== 'boolean') fail('settings.sound must be true or false.');
      if (!isInt(s.numberOfDays) || s.numberOfDays < L.numberOfDays[0] || s.numberOfDays > L.numberOfDays[1]) {
        fail('settings.numberOfDays is out of range.');
      }
    }

    // students & topics
    const sIds = new Set();
    const tIds = new Set();
    const checkList = (list, label, [lo, hi], ids) => {
      if (!Array.isArray(list) || list.length < lo || list.length > hi) {
        fail(`${label}: expected between ${lo} and ${hi} entries.`);
        return;
      }
      const keys = new Set();
      list.forEach((x, i) => {
        if (!isObj(x) || !isStr(x.id) || !isStr(x.name) || x.name.length > CONFIG.limits.nameLength) {
          fail(`${label}[${i}] is invalid.`);
          return;
        }
        if (ids.has(x.id)) fail(`${label}: duplicate id "${x.id}".`);
        ids.add(x.id);
        const k = nameKey(x.name);
        if (keys.has(k)) fail(`${label}: duplicate name "${x.name}".`);
        keys.add(k);
      });
    };
    checkList(raw.students, 'students', CONFIG.limits.students, sIds);
    checkList(raw.topics, 'topics', CONFIG.limits.topics, tIds);
    if (errors.length) return { ok: false, errors };

    // days & attendance
    if (!isInt(raw.currentDay) || raw.currentDay < 1 || raw.currentDay > s.numberOfDays) fail('currentDay is invalid.');
    if (!['active', 'ended'].includes(raw.dayStatus)) fail('dayStatus is invalid.');
    if (!isObj(raw.attendance)) fail('attendance is missing.');
    if (errors.length) return { ok: false, errors };
    const attendance = {};
    for (const key of Object.keys(raw.attendance)) {
      const day = Number(key);
      if (!isInt(day) || day < 1 || day > raw.currentDay) fail(`attendance: unexpected day "${key}".`);
    }
    for (let day = 1; day <= raw.currentDay; day++) {
      const list = raw.attendance[day];
      if (!Array.isArray(list)) {
        fail(`attendance for day ${day} is missing.`);
        continue;
      }
      const seen = new Set();
      for (const id of list) {
        if (!sIds.has(id)) fail(`attendance day ${day}: unknown student "${String(id)}".`);
        if (seen.has(id)) fail(`attendance day ${day}: duplicate entry "${id}".`);
        seen.add(id);
      }
      attendance[day] = raw.students.filter((x) => seen.has(x.id)).map((x) => x.id);
    }

    // history
    const presenters = new Set();
    const history = [];
    if (!Array.isArray(raw.history)) fail('history is missing.');
    else {
      let lastDay = 1;
      raw.history.forEach((r, i) => {
        const at = `history[${i}]`;
        if (!isObj(r)) return fail(`${at} is invalid.`);
        if (r.round !== i + 1) fail(`${at}: round number should be ${i + 1}.`);
        if (!isInt(r.day) || r.day < lastDay || r.day > raw.currentDay) fail(`${at}: invalid day.`);
        else lastDay = r.day;
        if (!sIds.has(r.presenterId)) fail(`${at}: unknown presenter.`);
        else if (presenters.has(r.presenterId)) fail(`${at}: student presented twice.`);
        presenters.add(r.presenterId);
        if (!tIds.has(r.topicId)) fail(`${at}: unknown topic.`);
        if (r.questionerId !== null && (!sIds.has(r.questionerId) || r.questionerId === r.presenterId)) {
          fail(`${at}: invalid questioner.`);
        }
        if (!MODES.includes(r.mode)) fail(`${at}: invalid mode.`);
        if (typeof r.completedAt !== 'string') fail(`${at}: completedAt is missing.`);
        const rs = isObj(r.respins) ? r.respins : {};
        const respins = {};
        for (const w of WHEELS) {
          const v = rs[w] ?? 0;
          if (!isInt(v) || v < 0) fail(`${at}: invalid re-spin count.`);
          respins[w] = v;
        }
        history.push({
          round: r.round,
          day: r.day,
          mode: r.mode,
          presenterId: r.presenterId,
          topicId: r.topicId,
          questionerId: r.questionerId,
          respins,
          completedAt: r.completedAt,
        });
      });
    }

    // open round
    let currentRound = null;
    if (raw.currentRound !== null && raw.currentRound !== undefined) {
      const c = raw.currentRound;
      if (!isObj(c)) fail('currentRound is invalid.');
      else {
        currentRound = emptyRound();
        const refOk = (v, ids) => v === null || v === undefined || ids.has(v);
        if (!refOk(c.presenterId, sIds) || presenters.has(c.presenterId)) fail('currentRound: invalid presenter.');
        if (!refOk(c.topicId, tIds)) fail('currentRound: invalid topic.');
        if (!refOk(c.questionerId, sIds)) fail('currentRound: invalid questioner.');
        if (c.questionerId && (c.questionerId === c.presenterId || !c.presenterId)) {
          fail('currentRound: questioner requires a different presenter.');
        }
        if (raw.dayStatus === 'ended' && c.presenterId) fail('currentRound: open round on an ended day.');
        for (const w of WHEELS) {
          currentRound[FIELD[w]] = c[FIELD[w]] ?? null;
          currentRound.locks[w] = Boolean(c.locks?.[w]) && Boolean(currentRound[FIELD[w]]);
          const v = c.respins?.[w] ?? 0;
          if (!isInt(v) || v < 0) fail('currentRound: invalid re-spin count.');
          currentRound.respins[w] = v;
        }
      }
    }

    if (errors.length) return { ok: false, errors };
    const state = {
      schemaVersion: CONFIG.schemaVersion,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      settings: normalizeSettings(s),
      students: raw.students.map((x) => ({ id: x.id, name: cleanName(x.name) })),
      topics: raw.topics.map((x) => ({ id: x.id, name: cleanName(x.name) })),
      currentDay: raw.currentDay,
      dayStatus: raw.dayStatus,
      attendance,
      history,
      currentRound,
    };
    revalidateRound(state);
    return { ok: true, state };
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // prevent formula injection in spreadsheet apps
    if (/[";\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** Excel-compatible CSV (UTF-8 BOM, semicolon separator for CH/DE locales). */
  function buildCsv(state) {
    const d = derive(state);
    const days = Array.from({ length: Math.max(state.settings.numberOfDays, state.currentDay) }, (_, i) => i + 1);
    const header = [
      'Name',
      ...days.map((n) => `Present Day ${n}`),
      'Presented',
      'Presentation Day',
      'Presentation Round',
      'Topic',
      ...days.map((n) => `Questions Day ${n}`),
      'Questions Total',
    ];
    const rows = state.students.map((s) => {
      const r = d.presentedRound.get(s.id);
      const q = d.q.get(s.id);
      return [
        s.name,
        ...days.map((n) => (state.attendance[n] ? (state.attendance[n].includes(s.id) ? 'yes' : 'no') : '')),
        r ? 'yes' : 'no',
        r ? r.day : '',
        r ? r.round : '',
        r ? d.topicById.get(r.topicId)?.name ?? '' : '',
        ...days.map((n) => q.byDay[n] || 0),
        q.total,
      ];
    });
    return '﻿' + [header, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }

  return {
    WHEELS,
    FIELD,
    rng,
    mod,
    clamp,
    cleanName,
    nameKey,
    parseNames,
    uniqueNames,
    shortLabels,
    wrapLabel,
    normalizeSettings,
    emptyRound,
    createExam,
    derive,
    presenterOptions,
    questionerWeight,
    questionerOptions,
    topicCandidates,
    topicOptions,
    optionsFor,
    questionerProbabilities,
    buildSegments,
    pickIndex,
    landingAngle,
    targetRotation,
    indexAtPointer,
    phase,
    canComplete,
    noteRespin,
    setDraw,
    setLock,
    revalidateRound,
    completeRound,
    undoLastRound,
    discardRound,
    setAttendance,
    endDay,
    resumeDay,
    startNextDay,
    daySummary,
    buildExport,
    validateSession,
    buildCsv,
  };
})();

/* ---------------------------------------------------------------------
 * 3. View – the SVG wheel machine
 * ------------------------------------------------------------------- */
const WHEEL_DEF = Object.freeze({
  presenter: {
    title: 'Presenter',
    angle: -90, // top; pointer points outward from the machine centre
    colors: ['#2F4B63', '#46667F', '#6283A0'],
    text: ['#F4F2ED', '#F4F2ED', '#F4F2ED'],
    ink: '#2F4B63',
    readInward: false,
  },
  topic: {
    title: 'Topic',
    angle: 30, // bottom right
    colors: ['#A5711C', '#C08C33', '#D8AD5C'],
    text: ['#17150F', '#17150F', '#17150F'],
    ink: '#94640F',
    readInward: false,
  },
  questioner: {
    title: 'Questioner',
    angle: 150, // bottom left
    colors: ['#31574D', '#467264', '#64917F'],
    text: ['#F4F2ED', '#F4F2ED', '#F4F2ED'],
    ink: '#31574D',
    readInward: true, // labels read towards the centre so they are upright at the pointer
  },
});

const View = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const G = {
    cx: 520,
    cy: 590,
    d: 300, // machine centre → wheel axle
    r: 235, // wheel radius (outer tyre edge)
    tyre: 22,
    hubR: 80,
    hubBtnR: 62,
    lblIn: 88,
    lblOut: 204,
    centerR: 96,
    armR: 70,
  };
  const wheels = {};
  let center = null;

  const f2 = (n) => Math.round(n * 100) / 100;
  const pt = (cx, cy, r, deg) => {
    const a = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const P = ([x, y]) => `${f2(x)} ${f2(y)}`;

  function el(tag, attrs = {}, parent = null) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, String(v));
    if (parent) parent.appendChild(n);
    return n;
  }

  function init(svg, handlers) {
    svg.textContent = '';
    const layerWheels = el('g', { class: 'layer-wheels' }, svg);
    for (const key of Logic.WHEELS) buildWheel(layerWheels, key);
    buildFrame(svg);
    const layerHubs = el('g', { class: 'layer-hubs' }, svg);
    for (const key of Logic.WHEELS) buildHub(layerHubs, key, handlers.hub);
    buildCenter(svg, handlers.center);
  }

  function buildWheel(parent, key) {
    const def = WHEEL_DEF[key];
    const [cx, cy] = pt(G.cx, G.cy, G.d, def.angle);
    const g = el('g', { class: `wheel wheel-${key}` }, parent);
    const rotor = el('g', { class: 'rotor' }, g);
    const segG = el('g', { class: 'segs' }, rotor);
    const lblG = el('g', { class: 'labels' }, rotor);
    const empty = el('g', { class: 'empty-note', visibility: 'hidden' }, g);
    el('circle', { cx, cy, r: G.r - G.tyre + 1, class: 'empty-disc' }, empty);
    const emptyText = el('text', { x: cx, y: cy - 140, class: 'empty-text' }, empty);
    emptyText.textContent = 'NO OPTIONS';
    // tyre with fine grooves
    el('circle', { cx, cy, r: G.r - G.tyre / 2, class: 'tyre', 'stroke-width': G.tyre }, g);
    for (const off of [5, 10.5, 16]) el('circle', { cx, cy, r: G.r - off, class: 'tyre-groove' }, g);
    // hub disc with ticks (the grey rim of the reference wheel)
    el('circle', { cx, cy, r: G.hubR, class: 'hub-disc' }, g);
    for (let i = 0; i < 12; i++) {
      const [x1, y1] = pt(cx, cy, G.hubR - 13, i * 30 + 15);
      const [x2, y2] = pt(cx, cy, G.hubR - 4, i * 30 + 15);
      el('line', { x1: f2(x1), y1: f2(y1), x2: f2(x2), y2: f2(y2), class: 'hub-tick' }, g);
    }
    // static pointer, outside the tyre, pointing at the wheel centre
    const tip = pt(cx, cy, G.r - 12, def.angle);
    const b1 = pt(cx, cy, G.r + 30, def.angle - 4.4);
    const b2 = pt(cx, cy, G.r + 30, def.angle + 4.4);
    el('polygon', { points: `${P(tip)} ${P(b1)} ${P(b2)}`, class: 'pointer' }, g);
    wheels[key] = { g, rotor, segG, lblG, empty, cx, cy, segs: [], sig: null, hub: null };
  }

  function buildFrame(svg) {
    const { cx, cy, d, armR } = G;
    const K = 72; // control radius of the concave flanks
    const angles = Logic.WHEELS.map((k) => WHEEL_DEF[k].angle).sort((a, b) => a - b); // -90, 30, 150
    let path = '';
    angles.forEach((a, i) => {
      const [hx, hy] = pt(cx, cy, d, a);
      const pm = pt(hx, hy, armR, a - 90);
      const po = pt(hx, hy, armR, a);
      const pp = pt(hx, hy, armR, a + 90);
      path += i === 0 ? `M${P(pm)} ` : `${P(pm)} `;
      path += `A${armR} ${armR} 0 0 1 ${P(po)} A${armR} ${armR} 0 0 1 ${P(pp)} `;
      path += `Q${P(pt(cx, cy, K, a + 60))} `;
    });
    const [hx0, hy0] = pt(cx, cy, d, angles[0]);
    path += `${P(pt(hx0, hy0, armR, angles[0] - 90))} Z`;
    const g = el('g', { class: 'frame-group' }, svg);
    el('path', { d: path, class: 'frame' }, g);
    // stamped ridge along each arm (cf. the bead in the reference bracket)
    for (const a of angles) {
      for (const [cls, off] of [
        ['frame-ridge-lo', 2.2],
        ['frame-ridge-hi', -2.2],
      ]) {
        const s = pt(cx, cy, G.centerR + 24, a);
        const e = pt(cx, cy, d - G.hubBtnR - 14, a);
        const [ox, oy] = pt(0, 0, off, a + 90);
        el('line', { x1: f2(s[0] + ox), y1: f2(s[1] + oy), x2: f2(e[0] + ox), y2: f2(e[1] + oy), class: cls }, g);
      }
    }
  }

  function buildHub(parent, key, onActivate) {
    const def = WHEEL_DEF[key];
    const w = wheels[key];
    const { cx, cy } = w;
    const g = el('g', { class: `hub hub-${key}`, role: 'button', tabindex: 0, 'aria-label': `Spin the ${def.title} wheel` }, parent);
    el('circle', { cx, cy, r: G.hubBtnR, class: 'hub-face' }, g);
    el('circle', { cx, cy, r: G.hubBtnR - 6, class: 'hub-ring', stroke: def.ink }, g);
    const hex = Array.from({ length: 6 }, (_, i) => P(pt(cx, cy, 45, i * 60 + 30))).join(' ');
    el('polygon', { points: hex, class: 'hub-hex' }, g);
    const name = el('text', { x: cx, y: cy - 17, class: 'hub-name', fill: def.ink }, g);
    name.textContent = def.title.toUpperCase();
    const l1 = el('text', { x: cx, y: cy + 4, class: 'hub-cta' }, g);
    const l2 = el('text', { x: cx, y: cy + 21, class: 'hub-cta' }, g);
    l1.textContent = 'SPIN THIS';
    l2.textContent = 'WHEEL';
    activate(g, () => onActivate(key));
    w.hub = { g, l1, l2 };
  }

  function buildCenter(svg, onActivate) {
    const { cx, cy, centerR } = G;
    const g = el('g', { class: 'center', role: 'button', tabindex: 0, 'aria-label': 'Central control' }, svg);
    el('circle', { cx, cy, r: centerR + 15, class: 'bearing-outer' }, g);
    el('circle', { cx, cy, r: centerR + 7, class: 'bearing-inner' }, g);
    const face = el('circle', { cx, cy, r: centerR, class: 'center-face' }, g);
    el('circle', { cx, cy, r: centerR - 7, class: 'center-ring' }, g);
    const sub = el('text', { x: cx, y: cy - 44, class: 'center-sub' }, g);
    const lines = [0, 1, 2].map(() => el('text', { x: cx, y: cy, class: 'center-text' }, g));
    activate(g, onActivate);
    center = { g, face, sub, lines };
  }

  function activate(g, fn) {
    g.addEventListener('click', () => {
      if (g.getAttribute('aria-disabled') !== 'true') fn();
    });
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (g.getAttribute('aria-disabled') !== 'true') fn();
      }
    });
  }

  function labelFont(key, n) {
    if (key === 'topic') return 15;
    if (n <= 12) return 16;
    if (n <= 20) return 15;
    if (n <= 30) return 14;
    return 13;
  }

  function tones(n) {
    const t = Array.from({ length: n }, (_, i) => i % 3);
    if (n > 1 && n % 3 === 1) t[n - 1] = 1; // first and last segment must differ
    return t;
  }

  /** Rebuild segments if the options changed. Returns the rendered segments. */
  function setWheel(key, options) {
    const w = wheels[key];
    const sig = options.map((o) => `${o.id}:${o.weight.toPrecision(12)}`).join('|');
    if (sig === w.sig) return w.segs;
    w.sig = sig;
    w.segs = Logic.buildSegments(options);
    drawSegments(key);
    return w.segs;
  }

  function drawSegments(key) {
    const w = wheels[key];
    const def = WHEEL_DEF[key];
    const { cx, cy, segs } = w;
    const n = segs.length;
    const R = G.r - G.tyre + 1;
    w.segG.textContent = '';
    w.lblG.textContent = '';
    w.empty.setAttribute('visibility', n ? 'hidden' : 'visible');
    if (!n) return;
    const tone = tones(n);
    const fs = labelFont(key, n);
    const maxChars = Math.max(4, Math.floor((G.lblOut - G.lblIn) / (fs * 0.56)));
    const maxLines = key === 'topic' ? 3 : n <= 12 ? 2 : 1;
    const useShort = key !== 'topic' && n > 14;
    const lh = fs * 1.12;
    segs.forEach((s, i) => {
      let node;
      if (n === 1) node = el('circle', { cx, cy, r: R });
      else {
        const a = pt(cx, cy, R, s.start);
        const b = pt(cx, cy, R, s.end);
        const large = s.end - s.start > 180 ? 1 : 0;
        node = el('path', { d: `M${cx} ${cy} L${P(a)} A${R} ${R} 0 ${large} 1 ${P(b)} Z` });
      }
      node.setAttribute('class', 'seg');
      node.setAttribute('fill', def.colors[tone[i]]);
      node.setAttribute('data-id', s.id);
      w.segG.appendChild(node);

      // label – only if the segment is wide enough to be legible
      const arc = (2 * Math.PI * 125 * (s.end - s.start)) / 360;
      const lines = Math.min(maxLines, Math.floor(arc / (fs * 1.18)));
      if (lines < 1) return;
      const wrapped = Logic.wrapLabel(useShort ? s.short || s.label : s.label, maxChars, lines);
      const m = (s.start + s.end) / 2;
      const x = cx + G.lblOut;
      const transform = def.readInward
        ? `rotate(${f2(m)} ${cx} ${cy}) rotate(180 ${f2(x)} ${cy})`
        : `rotate(${f2(m)} ${cx} ${cy})`;
      const t = el(
        'text',
        {
          class: 'seg-label',
          'font-size': fs,
          fill: def.text[tone[i]],
          transform,
          x: f2(x),
          y: cy,
          'text-anchor': def.readInward ? 'start' : 'end',
          'data-id': s.id,
        },
        w.lblG,
      );
      wrapped.forEach((line, li) => {
        const ts = el('tspan', { x: f2(x), dy: f2(li === 0 ? (-(wrapped.length - 1) / 2) * lh : lh) }, t);
        ts.textContent = line;
      });
    });
  }

  function setRotation(key, deg) {
    const w = wheels[key];
    w.rotor.setAttribute('transform', `rotate(${deg.toFixed(4)} ${w.cx} ${w.cy})`);
  }

  function setHighlight(key, id) {
    const w = wheels[key];
    for (const node of w.g.querySelectorAll('[data-id]')) {
      node.classList.toggle('is-dim', Boolean(id) && node.getAttribute('data-id') !== id);
    }
  }

  function setInactive(key, inactive) {
    wheels[key].g.classList.toggle('is-inactive', Boolean(inactive));
  }

  function setHub(key, { enabled, locked }) {
    const h = wheels[key].hub;
    h.g.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    h.g.setAttribute('tabindex', enabled ? '0' : '-1');
    h.g.classList.toggle('is-locked', Boolean(locked));
    h.l1.textContent = locked ? 'LOCKED' : 'SPIN THIS';
    h.l2.textContent = locked ? '' : 'WHEEL';
  }

  function setCenter({ lines, sub, enabled, accent }) {
    const { cy } = G;
    const lh = 21;
    const y0 = cy - ((lines.length - 1) * lh) / 2 + 7;
    center.lines.forEach((t, i) => {
      t.textContent = lines[i] || '';
      t.setAttribute('y', f2(y0 + i * lh));
    });
    center.sub.textContent = sub || '';
    center.g.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    center.g.setAttribute('aria-label', lines.join(' ').trim() || 'Central control');
    center.g.classList.toggle('is-accent', Boolean(accent));
  }

  const segments = (key) => wheels[key].segs;

  return { init, setWheel, setRotation, setHighlight, setInactive, setHub, setCenter, segments, G };
})();

/* ---------------------------------------------------------------------
 * 4. Animator
 * ------------------------------------------------------------------- */
const Animator = (() => {
  function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sx = (t) => ((ax * t + bx) * t + cx) * t;
    const sy = (t) => ((ay * t + by) * t + cy) * t;
    const dsx = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) {
        const e = sx(t) - x;
        const dx = dsx(t);
        if (Math.abs(e) < 1e-7 || Math.abs(dx) < 1e-7) break;
        t -= e / dx;
      }
      if (!(t >= 0 && t <= 1) || Math.abs(sx(t) - x) > 1e-5) {
        let lo = 0;
        let hi = 1;
        t = x;
        for (let i = 0; i < 50; i++) {
          const v = sx(t);
          if (Math.abs(v - x) < 1e-7) break;
          if (v < x) lo = t;
          else hi = t;
          t = (lo + hi) / 2;
        }
      }
      return sy(t);
    };
  }

  // short, gentle acceleration – long, natural deceleration
  const ease = cubicBezier(0.3, 0.0, 0.08, 1);

  function run({ from, to, duration, onFrame }) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (now) => {
        const x = Math.min(1, (now - t0) / duration);
        onFrame(from + (to - from) * ease(x));
        if (x < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  return { run, cubicBezier };
})();

/* ---------------------------------------------------------------------
 * 5. Sound – synthesised clicks, no audio files
 * ------------------------------------------------------------------- */
const Sound = (() => {
  let ctx = null;
  let noise = null;
  let enabled = true;
  let last = 0;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      const len = Math.floor(ctx.sampleRate * 0.006);
      noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = noise.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tick() {
    if (!enabled) return;
    const now = performance.now();
    if (now - last < 38) return;
    last = now;
    const c = ensure();
    if (!c) return;
    const src = c.createBufferSource();
    src.buffer = noise;
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2300 + Math.random() * 400;
    filter.Q.value = 1.4;
    const gain = c.createGain();
    gain.gain.value = 0.32;
    src.connect(filter).connect(gain).connect(c.destination);
    src.start();
  }

  function thunk() {
    if (!enabled) return;
    const c = ensure();
    if (!c) return;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(90, t + 0.12);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(gain).connect(c.destination);
    osc.start(t);
    osc.stop(t + 0.18);
  }

  return {
    tick,
    thunk,
    unlock: () => enabled && ensure(),
    setEnabled: (v) => {
      enabled = Boolean(v);
    },
  };
})();

/* ---------------------------------------------------------------------
 * 6. App – UI controller
 * ------------------------------------------------------------------- */
const App = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const SPIN = {
    presenter: { duration: 5600, turns: 6 },
    topic: { duration: 4600, turns: 5 },
    questioner: { duration: 5200, turns: 6 },
  };
  const DEMO_NAMES = [
    'Anna Keller', 'Luca Meier', 'Sofia Brunner', 'Noah Huber', 'Mia Schmid', 'Elias Frei', 'Lea Baumann',
    'Leon Gerber', 'Emma Steiner', 'Nico Zimmermann', 'Lara Fischer', 'Jan Widmer', 'Nina Moser', 'David Weber',
    'Sara Graf', 'Tim Roth', 'Julia Wyss', 'Marco Bühler', 'Laura Kunz', 'Simon Suter', 'Alina Hofer',
    'Fabian Kaufmann', 'Chiara Lehmann', 'Matteo Bachmann', 'Elena Marti', 'Samuel Arnold', 'Selina Egli',
    'Robin Vogel', 'Jana Schneider', 'Yannick Käser', 'Melanie Ammann', 'Patrick Iseli',
  ];

  let state = null;
  const ui = {
    spinning: new Set(),
    sequence: false,
    dirty: false,
    unsavedRounds: 0,
    rot: { presenter: 0, topic: 0, questioner: 0 },
    highlight: {},
    shown: {},
    overviewOpen: false,
    overviewTab: 'students',
    onlyNoQuestion: false,
    setupAbsent: new Set(),
    toastTimer: null,
  };

  const busy = () => ui.spinning.size > 0 || ui.sequence;
  const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- tiny DOM helper ---------- */
  function h(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => t.classList.remove('is-visible'), 3400);
  }

  function markDirty() {
    ui.dirty = true;
  }

  /* ---------- generic dialog ---------- */
  function openDialog({ title, body, actions, wide = false }) {
    return new Promise((resolve) => {
      const dlg = $('#dlg');
      if (dlg.open) dlg.close();
      $('#dlg-title').textContent = title;
      $('#dlg-body').replaceChildren(...[].concat(body).filter(Boolean));
      const bar = $('#dlg-actions');
      bar.replaceChildren();
      dlg.classList.toggle('is-wide', wide);
      let result = 'cancel';
      let primaryBtn = null;
      for (const a of actions) {
        const b = h('button', { type: 'button', class: `btn${a.primary ? ' primary' : ''}${a.danger ? ' danger' : ''}` }, a.label);
        if (a.disabled) b.disabled = true;
        b.addEventListener('click', async () => {
          if (a.onClick) {
            const r = await a.onClick(b);
            if (r === false) return;
          }
          if (a.keepOpen) return;
          result = a.value;
          dlg.close();
        });
        if (a.primary) primaryBtn = b;
        bar.append(b);
      }
      dlg.addEventListener('close', () => resolve(result), { once: true });
      dlg.showModal();
      (primaryBtn || bar.lastElementChild)?.focus();
    });
  }

  async function confirmBox(title, message, okLabel = 'OK', { danger = false, extra = null } = {}) {
    const actions = [{ label: 'Cancel', value: 'cancel' }];
    if (extra) actions.push({ ...extra, keepOpen: true });
    actions.push({ label: okLabel, value: 'ok', primary: !danger, danger });
    const body = [].concat(message).map((m) => (m instanceof Node ? m : h('p', {}, m)));
    return (await openDialog({ title, body, actions })) === 'ok';
  }

  function alertBox(title, message) {
    const body = [].concat(message).map((m) => (m instanceof Node ? m : h('p', {}, m)));
    return openDialog({ title, body, actions: [{ label: 'OK', value: 'ok', primary: true }] });
  }

  /* ---------- checklist (setup + attendance dialog) ---------- */
  function checklist(items, onChange) {
    return h(
      'ul',
      { class: 'checklist' },
      items.map((it) =>
        h(
          'li',
          { class: it.flag ? 'is-flagged' : '' },
          h(
            'label',
            {},
            h('input', {
              type: 'checkbox',
              checked: it.checked,
              'data-key': it.key,
              onchange: (e) => onChange(it.key, e.target.checked),
            }),
            h('span', { class: 'name' }, it.label),
            it.tag ? h('span', { class: 'tag' }, it.tag) : null,
          ),
        ),
      ),
    );
  }

  /* =================================================================
   * Setup screen
   * =============================================================== */
  function setupInit() {
    const days = $('#days-input');
    for (let i = CONFIG.limits.numberOfDays[0]; i <= CONFIG.limits.numberOfDays[1]; i++) {
      days.append(h('option', { value: i, selected: i === CONFIG.defaults.numberOfDays }, String(i)));
    }
    $('#topics-input').value = CONFIG.defaultTopics.join('\n');
    $('#names-input').addEventListener('input', setupRefresh);
    $('#topics-input').addEventListener('input', setupRefresh);
    $('#btn-demo').addEventListener('click', () => {
      $('#names-input').value = DEMO_NAMES.join('\n');
      setupRefresh();
    });
    $('#btn-dedupe').addEventListener('click', () => {
      $('#names-input').value = Logic.uniqueNames(Logic.parseNames($('#names-input').value).names).join('\n');
      setupRefresh();
    });
    $('#att-all').addEventListener('click', () => {
      ui.setupAbsent.clear();
      setupRefresh();
    });
    $('#att-none').addEventListener('click', () => {
      for (const n of Logic.parseNames($('#names-input').value).names) ui.setupAbsent.add(Logic.nameKey(n));
      setupRefresh();
    });
    $('#btn-start').addEventListener('click', startExam);
    $('#btn-load-setup').addEventListener('click', () => $('#file-input').click());
    setupRefresh();
  }

  function setupTopics() {
    return $('#topics-input').value.split(/\r\n|\r|\n/).map(Logic.cleanName).filter(Boolean);
  }

  function setupRefresh() {
    const { names, duplicates } = Logic.parseNames($('#names-input').value);
    const n = names.length;
    $('#names-count').textContent = `${n} student${n === 1 ? '' : 's'} detected`;
    const dupBox = $('#dup-box');
    dupBox.hidden = duplicates.length === 0;
    $('#dup-text').textContent = duplicates.length
      ? `Duplicate name${duplicates.length > 1 ? 's' : ''}: ${duplicates.join(', ')}. Remove them, or add an initial if two different people share a name.`
      : '';

    const dupKeys = new Set(duplicates.map(Logic.nameKey));
    const seen = new Set();
    const items = [];
    for (const name of names) {
      const key = Logic.nameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ key, label: name, checked: !ui.setupAbsent.has(key), flag: dupKeys.has(key), tag: dupKeys.has(key) ? 'duplicate' : null });
    }
    const list = checklist(items, (key, checked) => {
      if (checked) ui.setupAbsent.delete(key);
      else ui.setupAbsent.add(key);
      setupCounts(items);
    });
    list.id = 'att-list';
    $('#att-list').replaceWith(list);
    setupCounts(items);

    const topics = setupTopics();
    const topicDup = Logic.uniqueNames(topics).length !== topics.length;
    $('#topics-msg').textContent = topicDup
      ? 'Topic names must be unique.'
      : `${topics.length} topic${topics.length === 1 ? '' : 's'} – drawn in balanced cycles.`;
    $('#topics-msg').classList.toggle('is-error', topicDup || topics.length === 0);

    const present = items.filter((it) => !ui.setupAbsent.has(it.key)).length;
    const ok = n >= 2 && !duplicates.length && topics.length >= 1 && !topicDup && present >= 2;
    $('#btn-start').disabled = !ok;
    $('#setup-error').textContent = '';
  }

  function setupCounts(items) {
    const present = items.filter((it) => !ui.setupAbsent.has(it.key)).length;
    $('#att-count').textContent = items.length ? `${present} of ${items.length} present` : 'Paste names first';
    const { names, duplicates } = Logic.parseNames($('#names-input').value);
    const topics = setupTopics();
    $('#btn-start').disabled = !(names.length >= 2 && !duplicates.length && topics.length && present >= 2 && Logic.uniqueNames(topics).length === topics.length);
  }

  function startExam() {
    try {
      const { names } = Logic.parseNames($('#names-input').value);
      state = Logic.createExam({
        names,
        presentFlags: names.map((n) => !ui.setupAbsent.has(Logic.nameKey(n))),
        topics: setupTopics(),
        settings: { numberOfDays: Number($('#days-input').value), mode: $('#mode-input').value },
      });
    } catch (e) {
      $('#setup-error').textContent = e.message;
      return;
    }
    resetUi();
    ui.dirty = true;
    showExam();
  }

  function prefillSetup(prev) {
    $('#names-input').value = prev.students.map((s) => s.name).join('\n');
    $('#topics-input').value = prev.topics.map((t) => t.name).join('\n');
    $('#days-input').value = String(prev.settings.numberOfDays);
    $('#mode-input').value = prev.settings.mode;
    ui.setupAbsent.clear();
    setupRefresh();
  }

  /* =================================================================
   * Exam screen
   * =============================================================== */
  function resetUi() {
    ui.spinning.clear();
    ui.sequence = false;
    ui.unsavedRounds = 0;
    ui.highlight = {};
    ui.shown = {};
    for (const k of Logic.WHEELS) {
      ui.rot[k] = 0;
      View.setRotation(k, 0);
    }
  }

  function showExam() {
    $('#setup').hidden = true;
    $('#exam').hidden = false;
    Sound.setEnabled(state.settings.sound);
    render();
  }

  function showSetup() {
    $('#exam').hidden = true;
    $('#setup').hidden = false;
    setOverview(false);
  }

  function render() {
    if (!state) return;
    const d = Logic.derive(state);
    const ph = Logic.phase(state, d);
    renderMachine(d, ph);
    renderTopbar(d, ph);
    renderResults(d, ph);
    if (ui.overviewOpen) renderOverview(d, ph);
  }

  function hubEnabled(key, d, ph) {
    if (busy() || ph === 'dayEnded' || !state) return false;
    const cr = state.currentRound || Logic.emptyRound();
    if (state.settings.mode === 'free') {
      if (cr.locks[key] && cr[Logic.FIELD[key]]) return false;
      if (key === 'questioner' && !cr.presenterId) return false;
      return Logic.optionsFor(state, key, d).length > 0;
    }
    if (key === 'presenter') return ph === 'ready' && !cr.presenterId;
    if (key === 'topic') return ph === 'ready' && !cr.topicId && Logic.topicOptions(state, d).length > 0;
    return ph === 'presenting' && Logic.questionerOptions(state, d).length > 0;
  }

  function renderMachine(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const free = state.settings.mode === 'free';
    for (const key of Logic.WHEELS) {
      if (!ui.spinning.has(key)) View.setWheel(key, Logic.optionsFor(state, key, d));
      View.setHighlight(key, ui.spinning.has(key) ? null : ui.highlight[key] || null);
      let inactive = ph === 'dayEnded';
      if (key === 'questioner') inactive = inactive || !cr.presenterId || (!free && ph === 'ready');
      View.setInactive(key, inactive);
      const lockedGuided = !free && cr[Logic.FIELD[key]] && (key !== 'questioner' || ph === 'discussion');
      const lockedFree = free && cr.locks[key] && cr[Logic.FIELD[key]];
      View.setHub(key, { enabled: hubEnabled(key, d, ph), locked: Boolean(lockedGuided || lockedFree) });
    }
    View.setCenter(centerModel(d, ph));
  }

  function centerModel(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const enabled = !busy();
    if (ph === 'dayEnded') {
      const more = state.currentDay < state.settings.numberOfDays;
      return { lines: more ? ['START', `DAY ${state.currentDay + 1}`] : ['EXAM', 'COMPLETE'], sub: `DAY ${state.currentDay} ENDED`, enabled };
    }
    if (ph === 'allPresented' && !(state.settings.mode === 'free' && Logic.canComplete(state, d))) {
      return { lines: ['END', `DAY ${state.currentDay}`], sub: 'ALL PRESENTED', enabled };
    }
    if (state.settings.mode === 'free') {
      return { lines: ['SPIN', 'ALL'], sub: busy() ? 'SPINNING' : 'FREE MODE', enabled: enabled && anyFreeSpinnable(d) };
    }
    if (ph === 'ready') {
      const lines = cr.presenterId ? ['SPIN', 'TOPIC'] : cr.topicId ? ['SPIN', 'PRESENTER'] : ['SPIN', 'PRESENTER', '& TOPIC'];
      return { lines, sub: busy() ? 'SPINNING' : 'STEP 1 / 3', enabled };
    }
    if (ph === 'presenting') {
      if (!Logic.questionerOptions(state, d).length) return { lines: ['COMPLETE', 'ROUND'], sub: 'NO QUESTIONER', enabled, accent: true };
      return { lines: ['SPIN', 'QUESTIONER'], sub: busy() ? 'SPINNING' : 'STEP 2 / 3', enabled };
    }
    return { lines: ['COMPLETE', 'ROUND'], sub: busy() ? 'SPINNING' : 'STEP 3 / 3', enabled, accent: true };
  }

  function anyFreeSpinnable(d) {
    const cr = state.currentRound || Logic.emptyRound();
    const open = (k) => !(cr.locks[k] && cr[Logic.FIELD[k]]);
    return (open('presenter') && Logic.presenterOptions(state, d).length > 0) || (open('topic') && Logic.topicOptions(state, d).length > 0) || (open('questioner') && cr.presenterId);
  }

  function renderTopbar(d, ph) {
    const presented = d.presentedRound.size;
    const parts = [`Day ${state.currentDay} of ${Math.max(state.settings.numberOfDays, state.currentDay)}`];
    parts.push(ph === 'dayEnded' ? 'Day ended' : `Round ${state.history.length + 1}`);
    parts.push(`${presented} / ${state.students.length} presented`);
    parts.push(`${d.present.size} present`);
    $('#status-line').replaceChildren(
      ...parts.flatMap((p, i) => (i ? [h('span', { class: 'sep' }, '·'), h('span', {}, p)] : [h('span', {}, p)])),
      ...(state.settings.mode === 'free' ? [h('span', { class: 'mode-tag' }, 'Free mode')] : []),
    );
    const badge = $('#unsaved');
    badge.hidden = !ui.dirty;
    badge.textContent = ui.unsavedRounds ? `Unsaved · ${ui.unsavedRounds} round${ui.unsavedRounds === 1 ? '' : 's'}` : 'Unsaved changes';
    const snd = $('#btn-sound');
    snd.setAttribute('aria-pressed', String(state.settings.sound));
    snd.textContent = state.settings.sound ? 'Sound on' : 'Sound off';
    $('#btn-save').disabled = busy();
    $('#btn-settings').disabled = busy();
  }

  function renderResults(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const free = state.settings.mode === 'free';
    const name = (id) => d.studentById.get(id)?.name;
    const values = { presenter: name(cr.presenterId), topic: d.topicById.get(cr.topicId)?.name, questioner: name(cr.questionerId) };

    for (const key of Logic.WHEELS) {
      const box = $(`.result[data-wheel="${key}"]`);
      const valueEl = $('.result-value', box);
      const spinning = ui.spinning.has(key);
      let text = values[key];
      let placeholder = false;
      if (spinning) text = '…';
      else if (!text) {
        placeholder = true;
        if (key === 'questioner' && !free && (ph === 'ready' || ph === 'allPresented')) text = 'After the presentation';
        else if (key === 'questioner' && ph === 'presenting' && !Logic.questionerOptions(state, d).length) text = 'No eligible questioner';
        else if (key === 'questioner' && free && !cr.presenterId) text = 'Draw a presenter first';
        else text = '—';
      }
      valueEl.textContent = text;
      valueEl.classList.toggle('is-placeholder', placeholder);
      valueEl.classList.toggle('is-spinning', spinning);
      const shownKey = spinning ? '' : values[key] || '';
      if (shownKey && ui.shown[key] !== shownKey) {
        valueEl.classList.remove('reveal');
        void valueEl.offsetWidth; // restart CSS animation
        valueEl.classList.add('reveal');
      }
      ui.shown[key] = shownKey;
      $('.result-meta', box).textContent = resultMeta(key, d, cr);

      const lock = $('.lock', box);
      lock.hidden = !free;
      const locked = Boolean(cr.locks[key] && cr[Logic.FIELD[key]]);
      lock.setAttribute('aria-pressed', String(locked));
      lock.textContent = locked ? 'Locked' : 'Lock';
      lock.disabled = busy() || !cr[Logic.FIELD[key]];
    }

    // phase steps & hint
    const steps = $$('#steps li');
    const stepIndex = { ready: 0, presenting: 1, discussion: 2 }[ph] ?? -1;
    $('#steps').hidden = free;
    steps.forEach((li, i) => {
      li.classList.toggle('is-current', i === stepIndex);
      li.classList.toggle('is-done', stepIndex > i);
    });
    $('#hint').textContent = hintText(d, ph, values);
    $('#free-controls').hidden = !free || ph === 'dayEnded';
    $('#btn-complete').disabled = busy() || !Logic.canComplete(state, d);
    $('#btn-discard').disabled = busy() || !(cr.presenterId || cr.topicId || cr.questionerId);
  }

  function resultMeta(key, d, cr) {
    if (key === 'presenter') {
      const notYet = state.students.filter((s) => !d.presentedRound.has(s.id)).length;
      const eligible = Logic.presenterOptions(state, d).length;
      return `${notYet} not yet presented · ${eligible} eligible today`;
    }
    if (key === 'topic') {
      const cands = Logic.topicCandidates(state, d);
      if (state.topics.length === 1) return 'Single topic';
      if (cands.length === 1) return 'Last open topic of this cycle';
      return `${cands.length} of ${state.topics.length} topics open in this cycle`;
    }
    const n = Logic.questionerOptions(state, d).length;
    return `${n} eligible${cr.presenterId ? ' · presenter excluded' : ''}`;
  }

  function hintText(d, ph, v) {
    if (ph === 'dayEnded') return `Day ${state.currentDay} has ended. Save the session, then start the next day.`;
    if (state.settings.mode === 'free') {
      if (ph === 'allPresented' && !Logic.canComplete(state, d)) return 'All present students have presented. End the day when you are ready.';
      return 'Free mode: spin wheels independently, lock results to keep them, then complete the round.';
    }
    if (ph === 'allPresented') return 'All present students have presented. End the day when you are ready.';
    if (ph === 'ready') return 'Spin to select the presenter and the topic.';
    if (ph === 'presenting') return `${v.presenter} presents their implementation of “${v.topic}”. Everyone else: listen carefully and prepare a question.`;
    return `${v.questioner || 'The questioner'} asks a question about the presentation. After the discussion, complete the round.`;
  }

  /* ---------- spinning ---------- */
  async function spinWheel(key) {
    if (!state || ui.spinning.has(key) || state.dayStatus === 'ended') return null;
    const d = Logic.derive(state);
    const segs = View.setWheel(key, Logic.optionsFor(state, key, d));
    if (!segs.length) {
      toast(`No eligible options on the ${WHEEL_DEF[key].title} wheel.`);
      return null;
    }
    const idx = Logic.pickIndex(segs, Logic.rng());
    const seg = segs[idx];
    const pointer = WHEEL_DEF[key].angle;
    const landing = Logic.landingAngle(seg, Logic.rng());
    const from = ui.rot[key];
    const to = Logic.targetRotation(from, pointer, landing, SPIN[key].turns);
    const duration = reducedMotion() ? 1200 : SPIN[key].duration;

    Logic.noteRespin(state, key);
    ui.spinning.add(key);
    ui.highlight[key] = null;
    Sound.unlock();
    render();

    let lastIdx = Logic.indexAtPointer(segs, from, pointer);
    await Animator.run({
      from,
      to,
      duration,
      onFrame: (a) => {
        View.setRotation(key, a);
        const i = Logic.indexAtPointer(segs, a, pointer);
        if (i !== lastIdx) {
          lastIdx = i;
          Sound.tick();
        }
      },
    });
    ui.rot[key] = Logic.mod(to, 360);
    View.setRotation(key, ui.rot[key]);
    ui.spinning.delete(key);

    // Safety net: the visual result must equal the drawn result.
    if (Logic.indexAtPointer(segs, ui.rot[key], pointer) !== idx) {
      render();
      alertBox('Draw rejected', 'The wheel position did not match the drawn result. Nothing was recorded – please spin again.');
      return null;
    }
    Logic.setDraw(state, key, seg.id);
    ui.highlight[key] = seg.id;
    if (key === 'presenter' && !state.currentRound.questionerId) ui.highlight.questioner = null;
    markDirty();
    Sound.thunk();
    render();
    return seg.id;
  }

  async function centralAction() {
    if (!state || busy()) return;
    const d = Logic.derive(state);
    const ph = Logic.phase(state, d);
    if (ph === 'dayEnded') return openDayEnded();
    if (state.settings.mode === 'free') {
      if (ph === 'allPresented' && !Logic.canComplete(state, d) && !anyFreeSpinnable(d)) return openEndDay();
      if (ph === 'allPresented' && !anyFreeSpinnable(d)) return;
      return spinAll();
    }
    if (ph === 'allPresented') return openEndDay();
    const cr = state.currentRound || Logic.emptyRound();
    if (ph === 'ready') {
      ui.sequence = true;
      try {
        const jobs = [];
        if (!cr.presenterId) jobs.push(spinWheel('presenter'));
        if (!cr.topicId) jobs.push(spinWheel('topic'));
        await Promise.all(jobs);
      } finally {
        ui.sequence = false;
        render();
      }
    } else if (ph === 'presenting') {
      if (Logic.questionerOptions(state, d).length) await spinWheel('questioner');
      else completeRound();
    } else if (ph === 'discussion') {
      completeRound();
    }
  }

  /** Free mode: presenter and topic first; the questioner wheel follows once the presenter is known. */
  async function spinAll() {
    const cr = state.currentRound || Logic.emptyRound();
    const open = (k) => !(cr.locks[k] && cr[Logic.FIELD[k]]);
    ui.sequence = true;
    try {
      const d = Logic.derive(state);
      const pJob = open('presenter') && Logic.presenterOptions(state, d).length ? spinWheel('presenter') : Promise.resolve(null);
      const tJob = open('topic') ? spinWheel('topic') : Promise.resolve(null);
      await pJob;
      const cr2 = state.currentRound || Logic.emptyRound();
      const qJob = open('questioner') && cr2.presenterId ? spinWheel('questioner') : Promise.resolve(null);
      await Promise.all([tJob, qJob]);
    } finally {
      ui.sequence = false;
      render();
    }
  }

  function hubAction(key) {
    if (!state || busy()) return;
    const d = Logic.derive(state);
    if (!hubEnabled(key, d, Logic.phase(state, d))) return;
    spinWheel(key);
  }

  function completeRound() {
    if (busy()) return;
    let round;
    try {
      round = Logic.completeRound(state);
    } catch (e) {
      toast(e.message);
      return;
    }
    ui.unsavedRounds += 1;
    ui.highlight = {};
    markDirty();
    render();
    const d = Logic.derive(state);
    toast(`Round ${round.round} completed${Logic.phase(state, d) === 'allPresented' ? ' – all present students have presented.' : '.'}`);
  }

  async function discardRound() {
    if (busy() || !state.currentRound) return;
    if (!(await confirmBox('Discard open round?', 'The current selections are discarded. Nothing is recorded.', 'Discard', { danger: true }))) return;
    Logic.discardRound(state);
    ui.highlight = {};
    markDirty();
    render();
  }

  function toggleLock(key) {
    if (busy() || !state.currentRound) return;
    const cr = state.currentRound;
    Logic.setLock(state, key, !cr.locks[key]);
    markDirty();
    render();
  }

  async function respin(key) {
    if (busy() || !state.currentRound?.[Logic.FIELD[key]]) return;
    const d = Logic.derive(state);
    const cr = state.currentRound;
    const current = key === 'topic' ? d.topicById.get(cr.topicId)?.name : d.studentById.get(cr[Logic.FIELD[key]])?.name;
    const msgs = [`The current ${WHEEL_DEF[key].title.toLowerCase()} (${current}) is drawn again. The re-spin is recorded in the round history.`];
    if (key === 'presenter' && cr.questionerId && state.settings.mode === 'guided') msgs.push('The questioner selection is cleared as well.');
    if (!(await confirmBox(`Re-spin ${WHEEL_DEF[key].title.toLowerCase()}?`, msgs, 'Re-spin'))) return;
    if (state.settings.mode === 'free') Logic.setLock(state, key, false);
    await spinWheel(key);
  }

  async function markAbsentRespin(key) {
    const cr = state.currentRound;
    const id = cr?.[Logic.FIELD[key]];
    if (busy() || !id || key === 'topic') return;
    const name = Logic.derive(state).studentById.get(id)?.name;
    if (!(await confirmBox(`Mark ${name} absent?`, `${name} is marked absent for today and excluded from both wheels. A new ${WHEEL_DEF[key].title.toLowerCase()} is drawn.`, 'Mark absent & re-spin'))) return;
    Logic.setAttendance(state, id, false);
    ui.highlight[key] = null;
    if (key === 'presenter') ui.highlight.questioner = null;
    markDirty();
    render();
    if (Logic.optionsFor(state, key).length) await spinWheel(key);
  }

  async function undoLast() {
    if (busy() || !state.history.length) return;
    const d = Logic.derive(state);
    const r = state.history[state.history.length - 1];
    const msgs = [
      `Round ${r.round} (Day ${r.day}): ${d.studentById.get(r.presenterId)?.name} – ${d.topicById.get(r.topicId)?.name}${r.questionerId ? ` – question by ${d.studentById.get(r.questionerId)?.name}` : ''}.`,
      'The round is removed and all statistics are recalculated.',
    ];
    const cr = state.currentRound;
    if (cr && (cr.presenterId || cr.topicId || cr.questionerId)) msgs.push('The currently open round is discarded as well.');
    if (!(await confirmBox('Undo last round?', msgs, 'Undo round', { danger: true }))) return;
    Logic.undoLastRound(state);
    ui.highlight = {};
    ui.unsavedRounds = Math.max(0, ui.unsavedRounds - 1);
    markDirty();
    render();
    toast(`Round ${r.round} undone.`);
  }

  /* ---------- days ---------- */
  function summaryNode(sum) {
    const row = (label, value, detail) =>
      h('div', { class: 'sum-row' }, h('dt', {}, label), h('dd', {}, String(value)), detail ? h('dd', { class: 'sum-detail' }, detail) : null);
    return h(
      'dl',
      { class: 'summary' },
      row('Rounds today', sum.rounds),
      row('Presented today', sum.presentedToday.length, sum.presentedToday.join(', ')),
      row('Presented overall', `${sum.presentedTotal} / ${sum.total}`),
      row('Not yet presented', sum.notPresented.length, sum.notPresented.join(', ')),
      row('Present today', `${sum.presentToday} / ${sum.total}`),
      row('Questions asked today', sum.questionsToday),
      row('No question yet (overall)', sum.noQuestionYet.length, sum.noQuestionYet.join(', ')),
    );
  }

  async function openEndDay() {
    if (busy()) return;
    if (state.currentRound?.presenterId) {
      toast('Complete or discard the open round first.');
      return;
    }
    const res = await openDialog({
      title: `End day ${state.currentDay}?`,
      body: [summaryNode(Logic.daySummary(state)), h('p', { class: 'muted' }, 'After ending the day, save the session to continue on the next day.')],
      actions: [
        { label: 'Cancel', value: 'cancel' },
        { label: `End day ${state.currentDay}`, value: 'end', primary: true },
      ],
      wide: true,
    });
    if (res !== 'end') return;
    Logic.endDay(state);
    ui.highlight = {};
    markDirty();
    render();
    openDayEnded();
  }

  async function openDayEnded() {
    const more = state.currentDay < state.settings.numberOfDays;
    const saveBtn = {
      label: 'Save session',
      value: 'save',
      keepOpen: true,
      onClick: (btn) => {
        saveSession();
        btn.textContent = 'Saved ✓';
        warn.hidden = true;
      },
    };
    const warn = h('p', { class: 'notice warn' }, 'This session has unsaved changes. Save it now – nothing is stored automatically.');
    warn.hidden = !ui.dirty;
    const res = await openDialog({
      title: `Day ${state.currentDay} ended`,
      body: [
        summaryNode(Logic.daySummary(state)),
        warn,
        more ? null : h('p', { class: 'muted' }, 'All planned presentation days are completed. You can still add another day if needed.'),
      ],
      actions: [
        saveBtn,
        { label: 'Export CSV', value: 'csv', keepOpen: true, onClick: () => exportCsv() },
        { label: `Resume day ${state.currentDay}`, value: 'resume' },
        { label: more ? `Start day ${state.currentDay + 1}` : `Add day ${state.currentDay + 1}`, value: 'next', primary: true },
      ],
      wide: true,
    });
    if (res === 'resume') {
      Logic.resumeDay(state);
      markDirty();
      render();
    } else if (res === 'next') {
      openAttendanceForNextDay();
    }
  }

  async function openAttendanceForNextDay() {
    const d = Logic.derive(state);
    const day = state.currentDay + 1;
    const present = new Set(state.students.map((s) => s.id));
    const count = h('p', { class: 'stat' });
    const updateCount = () => {
      count.textContent = `${present.size} of ${state.students.length} present`;
    };
    const items = state.students.map((s) => ({
      key: s.id,
      label: s.name,
      checked: true,
      tag: d.presentedRound.has(s.id) ? null : 'not presented yet',
      flag: !d.presentedRound.has(s.id),
    }));
    let list = checklist(items, (id, on) => {
      if (on) present.add(id);
      else present.delete(id);
      updateCount();
    });
    const setAll = (on) => {
      present.clear();
      if (on) for (const s of state.students) present.add(s.id);
      for (const cb of $$('input[type=checkbox]', list)) cb.checked = on;
      updateCount();
    };
    updateCount();
    const res = await openDialog({
      title: `Attendance · Day ${day}`,
      body: [
        h('p', {}, 'Confirm who is present today. Absent students are excluded from the presenter and the questioner wheel. Presentation status and question counts carry over.'),
        h(
          'div',
          { class: 'row between' },
          count,
          h(
            'span',
            { class: 'row gap' },
            h('button', { type: 'button', class: 'link', onclick: () => setAll(true) }, 'Select all'),
            h('button', { type: 'button', class: 'link', onclick: () => setAll(false) }, 'Deselect all'),
          ),
        ),
        list,
      ],
      actions: [
        { label: 'Cancel', value: 'cancel' },
        {
          label: `Start day ${day}`,
          value: 'ok',
          primary: true,
          onClick: () => {
            if (present.size < 2) {
              toast('At least two students must be present.');
              return false;
            }
            return true;
          },
        },
      ],
      wide: true,
    });
    if (res !== 'ok') return;
    Logic.startNextDay(state, [...present]);
    ui.highlight = {};
    markDirty();
    render();
    toast(`Day ${day} started.`);
  }

  /* ---------- settings ---------- */
  async function openSettings() {
    if (busy() || !state) return;
    const s = state.settings;
    const field = (label, input, help) => h('label', { class: 'field' }, h('span', {}, label), input, help ? h('small', { class: 'muted' }, help) : null);
    const modeGuided = h('input', { type: 'radio', name: 'set-mode', value: 'guided', checked: s.mode === 'guided' });
    const modeFree = h('input', { type: 'radio', name: 'set-mode', value: 'free', checked: s.mode === 'free' });
    const qwf = h('input', { type: 'number', min: 1, max: 4, step: 0.1, value: s.questionWeightFactor });
    const bonus = h('input', { type: 'number', min: 1, max: 3, step: 0.1, value: s.presentationBonus });
    const days = h('input', { type: 'number', min: state.currentDay, max: CONFIG.limits.numberOfDays[1], step: 1, value: s.numberOfDays });
    const sound = h('input', { type: 'checkbox', checked: s.sound });
    const err = h('p', { class: 'error' });
    const body = h(
      'div',
      { class: 'settings' },
      h(
        'fieldset',
        { class: 'field' },
        h('legend', {}, 'Mode'),
        h('label', { class: 'radio' }, modeGuided, ' Guided – the central button leads through the three phases'),
        h('label', { class: 'radio' }, modeFree, ' Free – spin wheels independently, lock and re-spin results'),
      ),
      h(
        'div',
        { class: 'field-row' },
        field('Question weight factor', qwf, '1.0 – 4.0 · default 2.0'),
        field('Presentation bonus', bonus, '1.0 – 3.0 · default 1.5'),
      ),
      h('p', { class: 'formula' }, 'Questioner weight = 1 ÷ factor', h('sup', {}, 'questions asked'), ' × bonus (if already presented)'),
      h('div', { class: 'field-row' }, field('Presentation days', days), h('label', { class: 'field check' }, sound, h('span', {}, 'Mechanical click sounds'))),
      h('div', { class: 'field' }, h('span', {}, 'Topics (fixed after start)'), h('p', { class: 'muted' }, state.topics.map((t) => t.name).join(' · '))),
      h('p', { class: 'muted' }, 'Changes apply from the next draw. Change the weights before the exam starts if possible.'),
      err,
    );
    const res = await openDialog({
      title: 'Settings',
      body,
      actions: [
        { label: 'Cancel', value: 'cancel' },
        {
          label: 'Apply',
          value: 'ok',
          primary: true,
          onClick: () => {
            const q = Number(qwf.value);
            const b = Number(bonus.value);
            const n = Number(days.value);
            if (!(q >= 1 && q <= 4)) return (err.textContent = 'Question weight factor must be between 1.0 and 4.0.'), false;
            if (!(b >= 1 && b <= 3)) return (err.textContent = 'Presentation bonus must be between 1.0 and 3.0.'), false;
            if (!(Number.isInteger(n) && n >= state.currentDay && n <= CONFIG.limits.numberOfDays[1])) {
              return (err.textContent = `Presentation days must be between ${state.currentDay} and ${CONFIG.limits.numberOfDays[1]}.`), false;
            }
            return true;
          },
        },
      ],
    });
    if (res !== 'ok') return;
    state.settings = Logic.normalizeSettings({
      mode: modeFree.checked ? 'free' : 'guided',
      questionWeightFactor: Number(qwf.value),
      presentationBonus: Number(bonus.value),
      numberOfDays: Number(days.value),
      sound: sound.checked,
    });
    const cleared = Logic.revalidateRound(state);
    for (const k of cleared) ui.highlight[k] = null;
    Sound.setEnabled(state.settings.sound);
    markDirty();
    render();
  }

  function toggleSound() {
    if (!state) return;
    state.settings.sound = !state.settings.sound;
    Sound.setEnabled(state.settings.sound);
    if (state.settings.sound) Sound.unlock();
    markDirty();
    render();
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => toast('Fullscreen is not available.'));
    else document.exitFullscreen?.();
  }

  /* ---------- files ---------- */
  function stamp() {
    const n = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}_${p(n.getHours())}${p(n.getMinutes())}`;
  }

  function download(filename, content, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function saveSession() {
    if (!state) return;
    if (busy()) return toast('Wait until the wheels have stopped.');
    const json = JSON.stringify(Logic.buildExport(state), null, 2);
    download(`aiops-exam_${stamp()}_day${state.currentDay}_r${state.history.length}.json`, json, 'application/json');
    ui.dirty = false;
    ui.unsavedRounds = 0;
    render();
    toast('Session saved as JSON file.');
  }

  function exportCsv() {
    if (!state) return;
    download(`aiops-exam-statistics_${stamp()}.csv`, Logic.buildCsv(state), 'text/csv;charset=utf-8');
    toast('Statistics exported as CSV.');
  }

  async function requestLoad() {
    if (busy()) return;
    if (state && ui.dirty && !(await confirmBox('Load another session?', 'The current exam has unsaved changes. They are lost if you load another session.', 'Continue', { danger: true }))) return;
    $('#file-input').click();
  }

  async function loadFile(file) {
    if (!file) return;
    if (file.size > CONFIG.maxFileBytes) return alertBox('Cannot load session', 'The file is too large to be a session file.');
    let raw;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      return alertBox('Cannot load session', 'The file is not valid JSON.');
    }
    const res = Logic.validateSession(raw);
    if (!res.ok) {
      return alertBox('Cannot load session', [
        'The file was rejected. The current state is unchanged.',
        h('ul', { class: 'errors' }, res.errors.slice(0, 8).map((e) => h('li', {}, e))),
      ]);
    }
    state = res.state;
    resetUi();
    ui.dirty = false;
    showExam();
    toast(`Session loaded – Day ${state.currentDay}, ${state.history.length} completed round${state.history.length === 1 ? '' : 's'}.`);
    if (state.dayStatus === 'ended') openDayEnded();
  }

  async function resetExam() {
    if (busy()) return;
    const ok = await confirmBox(
      'Reset exam?',
      ['All rounds, attendance and statistics are deleted. This cannot be undone.', ui.dirty ? 'There are unsaved changes – save the session first if you still need it.' : null].filter(Boolean),
      'Reset exam',
      { danger: true, extra: { label: 'Save session first', onClick: () => saveSession() } },
    );
    if (!ok) return;
    const prev = state;
    state = null;
    ui.dirty = false;
    resetUi();
    prefillSetup(prev);
    showSetup();
  }

  /* ---------- overview drawer ---------- */
  function setOverview(open) {
    ui.overviewOpen = open;
    const drawer = $('#overview');
    drawer.classList.toggle('is-open', open);
    drawer.inert = !open;
    $('#btn-overview').setAttribute('aria-expanded', String(open));
    if (open) render();
  }

  function renderOverview(d, ph) {
    for (const b of $$('#overview .tab')) b.setAttribute('aria-selected', String(b.dataset.tab === ui.overviewTab));
    const body = $('#overview-body');
    const tab = ui.overviewTab;
    const node =
      tab === 'students' ? overviewStudents(d) : tab === 'topics' ? overviewTopics(d) : tab === 'history' ? overviewHistory(d) : overviewControls(d, ph);
    const scroll = body.scrollTop;
    body.replaceChildren(node);
    body.scrollTop = scroll;
  }

  function overviewStudents(d) {
    const cr = state.currentRound || Logic.emptyRound();
    const days = Array.from({ length: Math.max(state.settings.numberOfDays, state.currentDay) }, (_, i) => i + 1);
    const probs = Logic.questionerProbabilities(state, d);
    const noQ = state.students.filter((s) => d.q.get(s.id).total === 0);
    const presented = d.presentedRound.size;
    const remainingPresent = Logic.presenterOptions(state, d).length;
    const editable = !busy() && state.dayStatus !== 'ended';

    const stats = h(
      'div',
      { class: 'kpis' },
      kpi('Presented', `${presented} / ${state.students.length}`),
      kpi('Remaining', `${state.students.length - presented}`, `${remainingPresent} present today`),
      kpi('Present today', `${d.present.size} / ${state.students.length}`),
      kpi('No question yet', `${noQ.length}`),
    );
    const filter = h(
      'label',
      { class: 'check small' },
      h('input', {
        type: 'checkbox',
        checked: ui.onlyNoQuestion,
        onchange: (e) => {
          ui.onlyNoQuestion = e.target.checked;
          render();
        },
      }),
      ' Only students without a question',
    );
    const rows = state.students
      .filter((s) => !ui.onlyNoQuestion || d.q.get(s.id).total === 0)
      .map((s) => {
        const r = d.presentedRound.get(s.id);
        const q = d.q.get(s.id);
        let pres = '—';
        if (r) pres = `Day ${r.day} · ${d.topicById.get(r.topicId)?.name}`;
        else if (cr.presenterId === s.id) pres = 'presenting now';
        const p = probs.get(s.id);
        return h(
          'tr',
          { class: d.present.has(s.id) ? '' : 'is-absent' },
          h('td', { class: 'name' }, s.name),
          h(
            'td',
            { class: 'c' },
            h('input', {
              type: 'checkbox',
              checked: d.present.has(s.id),
              disabled: !editable,
              'aria-label': `${s.name} present today`,
              onchange: (e) => changeAttendance(s.id, e.target.checked),
            }),
          ),
          h('td', { class: r ? '' : 'muted' }, pres),
          days.map((n) => h('td', { class: 'n' }, n <= state.currentDay ? String(q.byDay[n] || 0) : '')),
          h('td', { class: 'n strong' }, String(q.total)),
          h('td', { class: 'n' }, p ? `${(p * 100).toFixed(1)} %` : '–'),
        );
      });
    const table = h(
      'table',
      { class: 'table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Name'),
          h('th', { class: 'c' }, 'Present'),
          h('th', {}, 'Presentation'),
          days.map((n) => h('th', { class: 'n' }, `Q D${n}`)),
          h('th', { class: 'n' }, 'Q Σ'),
          h('th', { class: 'n', title: 'Probability on the next questioner spin' }, 'P(Q)'),
        ),
      ),
      h('tbody', {}, rows),
    );
    const note = h(
      'p',
      { class: 'muted small' },
      cr.presenterId
        ? `P(Q): probability on the next questioner spin (presenter ${d.studentById.get(cr.presenterId)?.name} excluded).`
        : 'P(Q): probability if the questioner were drawn now (no presenter excluded yet).',
    );
    return h('div', {}, stats, h('div', { class: 'row between' }, h('h3', {}, 'Students'), filter), table, note);
  }

  function kpi(label, value, sub) {
    return h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('span', { class: 'kpi-value' }, value), sub ? h('span', { class: 'kpi-sub' }, sub) : null);
  }

  function changeAttendance(id, present) {
    if (busy()) return;
    const cleared = Logic.setAttendance(state, id, present);
    for (const k of cleared) ui.highlight[k] = null;
    if (cleared.includes('presenter')) ui.highlight.questioner = null;
    markDirty();
    render();
    if (cleared.length) toast(`Open round updated: ${cleared.join(' and ')} cleared – please spin again.`);
  }

  function overviewTopics(d) {
    const max = Math.max(1, ...state.topics.map((t) => d.topicCounts.get(t.id) || 0));
    const cands = new Set(Logic.topicCandidates(state, d).map((t) => t.id));
    return h(
      'div',
      {},
      h('h3', {}, 'Topic distribution'),
      h(
        'ul',
        { class: 'bars' },
        state.topics.map((t) => {
          const n = d.topicCounts.get(t.id) || 0;
          const fill = h('span', { class: 'bar-fill' });
          fill.style.width = `${(n / max) * 100}%`; // CSSOM – allowed by the strict CSP
          return h(
            'li',
            {},
            h('span', { class: 'bar-label' }, t.name, cands.has(t.id) ? h('span', { class: 'tag' }, 'open') : null),
            h('span', { class: 'bar-track' }, fill),
            h('span', { class: 'bar-n' }, String(n)),
          );
        }),
      ),
      h(
        'p',
        { class: 'muted small' },
        'Topics are drawn in cycles: every topic once before any topic repeats. At the start of a new cycle the previous topic is skipped, so a topic never appears twice in a row.',
      ),
    );
  }

  function overviewHistory(d) {
    const name = (id) => d.studentById.get(id)?.name ?? '—';
    const items = [...state.history].reverse().map((r) => {
      const respins = Object.entries(r.respins).filter(([, v]) => v > 0).map(([k, v]) => `${k} ×${v}`);
      return h(
        'li',
        {},
        h('span', { class: 'hist-no' }, String(r.round).padStart(2, '0')),
        h(
          'div',
          {},
          h('div', { class: 'hist-main' }, h('strong', {}, name(r.presenterId)), ' · ', d.topicById.get(r.topicId)?.name ?? '—'),
          h(
            'div',
            { class: 'hist-sub' },
            `Day ${r.day} · Question: ${r.questionerId ? name(r.questionerId) : '—'}`,
            r.mode === 'free' ? ' · free mode' : '',
            respins.length ? ` · re-spun: ${respins.join(', ')}` : '',
          ),
        ),
      );
    });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'row between' },
        h('h3', {}, `Completed rounds (${state.history.length})`),
        h('button', { type: 'button', class: 'btn small', disabled: busy() || !state.history.length, onclick: undoLast }, 'Undo last round'),
      ),
      items.length ? h('ol', { class: 'history' }, items) : h('p', { class: 'muted' }, 'No completed rounds yet.'),
    );
  }

  function overviewControls(d, ph) {
    const cr = state.currentRound || Logic.emptyRound();
    const b = busy();
    const ended = ph === 'dayEnded';
    const btn = (label, onclick, disabled, extra = '') => h('button', { type: 'button', class: `btn ${extra}`, disabled: disabled || b, onclick }, label);
    return h(
      'div',
      { class: 'controls' },
      h('h3', {}, 'Current round'),
      h(
        'div',
        { class: 'btn-grid' },
        btn('Re-spin presenter', () => respin('presenter'), ended || !cr.presenterId),
        btn('Re-spin topic', () => respin('topic'), ended || !cr.topicId),
        btn('Re-spin questioner', () => respin('questioner'), ended || !cr.questionerId),
        btn('Presenter absent → re-spin', () => markAbsentRespin('presenter'), ended || !cr.presenterId),
        btn('Questioner absent → re-spin', () => markAbsentRespin('questioner'), ended || !cr.questionerId),
        btn('Discard open round', discardRound, ended || !(cr.presenterId || cr.topicId || cr.questionerId)),
      ),
      h('h3', {}, 'Day'),
      h(
        'div',
        { class: 'btn-grid' },
        ended ? btn('Day summary / next day', openDayEnded, false) : btn(`End day ${state.currentDay}`, openEndDay, Boolean(cr.presenterId)),
        btn('Undo last round', undoLast, !state.history.length),
      ),
      h('h3', {}, 'Files'),
      h(
        'div',
        { class: 'btn-grid' },
        btn('Save session (JSON)', saveSession, false, 'primary'),
        btn('Load session (JSON)', requestLoad, false),
        btn('Export statistics (CSV)', exportCsv, false),
      ),
      h('h3', {}, 'Exam'),
      h('div', { class: 'btn-grid' }, btn('Reset exam …', resetExam, false, 'danger')),
      h('p', { class: 'muted small' }, 'Shortcuts: Space – central button · O – overview · F – fullscreen · M – sound · Ctrl/Cmd + S – save session'),
    );
  }

  /* ---------- wiring ---------- */
  function init() {
    View.init($('#machine'), { hub: hubAction, center: centralAction });
    setupInit();

    $('#btn-save').addEventListener('click', saveSession);
    $('#btn-overview').addEventListener('click', () => setOverview(!ui.overviewOpen));
    $('#btn-close-overview').addEventListener('click', () => setOverview(false));
    $('#btn-settings').addEventListener('click', openSettings);
    $('#btn-sound').addEventListener('click', toggleSound);
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
    $('#btn-complete').addEventListener('click', completeRound);
    $('#btn-discard').addEventListener('click', discardRound);
    for (const box of $$('.result')) $('.lock', box).addEventListener('click', () => toggleLock(box.dataset.wheel));
    for (const tab of $$('#overview .tab')) {
      tab.addEventListener('click', () => {
        ui.overviewTab = tab.dataset.tab;
        render();
      });
    }
    $('#overview').inert = true;

    $('#file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      loadFile(file);
    });

    document.addEventListener('fullscreenchange', () => {
      $('#btn-fullscreen').textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
    });

    document.addEventListener('pointerdown', () => state && state.settings.sound && Sound.unlock(), { once: true });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (state && !$('#exam').hidden) {
          e.preventDefault();
          saveSession();
        }
        return;
      }
      if (!state || $('#exam').hidden || $('#dlg').open || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(tag)) return;
      if (e.target.closest && e.target.closest('[role="button"]')) return;
      const k = e.key.toLowerCase();
      if (e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) centralAction();
      } else if (k === 'o') setOverview(!ui.overviewOpen);
      else if (k === 'f') toggleFullscreen();
      else if (k === 'm') toggleSound();
      else if (e.key === 'Escape' && ui.overviewOpen) setOverview(false);
    });

    window.addEventListener('beforeunload', (e) => {
      if (state && ui.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  return { init };
})();

/* ---------------------------------------------------------------------
 * Boot (browser only) / export (Node tests)
 * ------------------------------------------------------------------- */
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', App.init);
  else App.init();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CONFIG, Logic, Animator };
}
